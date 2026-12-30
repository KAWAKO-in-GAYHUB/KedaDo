import type { DbAdapter } from '../db/adapter.js';

export const WEB_SESSION_COOKIE_NAME = 'kedado_session';
/** 浏览器允许的单个 Cookie 上限（400 天），配合滑动续期实现长期免重新登录 */
export const WEB_SESSION_COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;
const SLIDING_RENEWAL_INTERVAL_MS = 24 * 60 * 60 * 1000;
const MAX_RATE_LIMIT_BUCKETS = 2048;

export interface WebSessionRecord {
  id: string;
  deviceName: string;
  userAgent: string;
  createdAt: number;
  lastSeenAt: number;
}

interface WebSessionRow {
  id: string;
  token_hash: string;
  key_fingerprint: string;
  device_name: string;
  user_agent: string;
  created_at: number;
  last_seen_at: number;
  revoked_at: number | null;
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function generateRandomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function parseCookieHeader(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      const raw = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function buildSessionCookie(token: string, isSecure: boolean): string {
  const attrs = [
    `${WEB_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${WEB_SESSION_COOKIE_MAX_AGE_SECONDS}`,
  ];
  if (isSecure) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

export function buildClearSessionCookie(isSecure: boolean): string {
  const attrs = [
    `${WEB_SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isSecure) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

export function isRequestSecure(req: {
  url: string;
  header: (name: string) => string | undefined;
}): boolean {
  const forwardedProto = req.header('X-Forwarded-Proto')?.split(',')[0]?.trim().toLowerCase();
  if (forwardedProto === 'https') return true;
  if (forwardedProto === 'http') return false;
  try {
    return new URL(req.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export class LoginRateLimiter {
  private readonly attempts = new Map<string, number[]>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private lastGlobalSweep = 0;

  constructor(maxAttempts = 10, windowMs = 15 * 60 * 1000) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
  }

  isLimited(ip: string, now = Date.now()): boolean {
    this.maybeSweep(now);
    const recent = this.prune(ip, now);
    return recent.length >= this.maxAttempts;
  }

  recordFailure(ip: string, now = Date.now()): void {
    this.maybeSweep(now);
    const recent = this.prune(ip, now);
    recent.push(now);
    // 防止无限分配内存导致 OOM
    if (!this.attempts.has(ip) && this.attempts.size >= MAX_RATE_LIMIT_BUCKETS) {
      const oldestKey = this.attempts.keys().next().value;
      if (oldestKey !== undefined) {
        this.attempts.delete(oldestKey);
      }
    }
    this.attempts.set(ip, recent);
  }

  clear(ip: string): void {
    this.attempts.delete(ip);
  }

  private maybeSweep(now: number): void {
    if (now - this.lastGlobalSweep < 60_000 && this.attempts.size < MAX_RATE_LIMIT_BUCKETS) {
      return;
    }
    this.lastGlobalSweep = now;
    const cutoff = now - this.windowMs;
    for (const [k, list] of this.attempts.entries()) {
      const kept = list.filter((t) => t > cutoff);
      if (kept.length === 0) {
        this.attempts.delete(k);
      } else {
        this.attempts.set(k, kept);
      }
    }
  }

  private prune(ip: string, now: number): number[] {
    const cutoff = now - this.windowMs;
    const list = (this.attempts.get(ip) ?? []).filter((t) => t > cutoff);
    if (list.length === 0) {
      this.attempts.delete(ip);
    } else {
      this.attempts.set(ip, list);
    }
    return list;
  }
}

export class WebSessionManager {
  constructor(
    private readonly db: DbAdapter,
    private readonly apiKey: string,
  ) {}

  async createSession(input: {
    deviceName: string;
    userAgent: string;
  }): Promise<{ token: string; session: WebSessionRecord }> {
    const now = Date.now();
    const id = `ws_${generateRandomHex(12)}`;
    const token = generateRandomHex(32);
    const [tokenHash, keyFingerprint] = await Promise.all([
      sha256Hex(token),
      sha256Hex(this.apiKey),
    ]);
    const deviceName = input.deviceName.trim().slice(0, 80) || 'Web Browser';
    const userAgent = input.userAgent.trim().slice(0, 240);

    await this.db.run(
      `INSERT INTO web_sessions
       (id, token_hash, key_fingerprint, device_name, user_agent, created_at, last_seen_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      [id, tokenHash, keyFingerprint, deviceName, userAgent, now, now],
    );

    return {
      token,
      session: {
        id,
        deviceName,
        userAgent,
        createdAt: now,
        lastSeenAt: now,
      },
    };
  }

  /** 纯只读校验（不写库），避免被 CSRF 拦截或即将吊销的请求提前改写 last_seen_at */
  async verifyToken(
    token: string,
    now = Date.now(),
  ): Promise<{ session: WebSessionRecord; shouldRenewCookie: boolean } | null> {
    if (!token || token.length < 32) return null;
    const [tokenHash, expectedFingerprint] = await Promise.all([
      sha256Hex(token),
      sha256Hex(this.apiKey),
    ]);
    const row = await this.db.get<WebSessionRow>(
      `SELECT * FROM web_sessions WHERE token_hash = ? AND revoked_at IS NULL`,
      [tokenHash],
    );
    if (!row) return null;
    // 主 API Key 更换后，旧会话自动失效
    if (row.key_fingerprint !== expectedFingerprint) {
      return null;
    }

    const shouldRenewCookie = now - row.last_seen_at >= SLIDING_RENEWAL_INTERVAL_MS;
    return {
      session: {
        id: row.id,
        deviceName: row.device_name,
        userAgent: row.user_agent,
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
      },
      shouldRenewCookie,
    };
  }

  async touchSession(sessionId: string, now = Date.now()): Promise<boolean> {
    const res = await this.db.batch([
      {
        sql: `UPDATE web_sessions SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL`,
        params: [now, sessionId],
      },
    ]);
    return (res[0]?.changes ?? 0) > 0;
  }

  async listActiveSessions(): Promise<WebSessionRecord[]> {
    const expectedFingerprint = await sha256Hex(this.apiKey);
    const rows = await this.db.all<WebSessionRow>(
      `SELECT * FROM web_sessions
       WHERE revoked_at IS NULL AND key_fingerprint = ?
       ORDER BY last_seen_at DESC, created_at DESC`,
      [expectedFingerprint],
    );
    return rows.map((row) => ({
      id: row.id,
      deviceName: row.device_name,
      userAgent: row.user_agent,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
    }));
  }

  async revokeSession(sessionId: string): Promise<boolean> {
    const now = Date.now();
    const res = await this.db.batch([
      {
        sql: `UPDATE web_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`,
        params: [now, sessionId],
      },
      {
        sql: `DELETE FROM push_subscriptions WHERE session_id = ?`,
        params: [sessionId],
      },
    ]);
    return (res[0]?.changes ?? 0) > 0;
  }
}
