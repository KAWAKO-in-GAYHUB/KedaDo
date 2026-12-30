import {
  CreateDailyTaskInputSchema,
  CreateSpecialDayInputSchema,
  CreateTodoInputSchema,
  DateStringSchema,
  SyncPushPayloadSchema,
  UpdateDailyTaskInputSchema,
  UpdateSpecialDayInputSchema,
  UpdateTodoInputSchema,
} from '@kedado/shared';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import type { DbAdapter } from './db/adapter.js';
import type { KedaDoRepository } from './db/repository.js';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  isRequestSecure,
  LoginRateLimiter,
  parseCookieHeader,
  WEB_SESSION_COOKIE_NAME,
  WebSessionManager,
  type WebSessionRecord,
} from './auth/web-sessions.js';
import { handleMcpWebRequest } from './mcp/server.js';
import { buildOpenApiSpec } from './openapi.js';
import type { IcsFeedService } from './ics/feed.js';
import type { NotificationChannelServiceLike } from './push/channels.js';
import type { WebPushServiceLike } from './push/types.js';

export const PLACEHOLDER_API_KEY = 'change-me-to-a-strong-random-secret';

export function isInvalidApiKey(key: string | undefined): boolean {
  const trimmed = (key ?? '').trim();
  return !trimmed || trimmed === PLACEHOLDER_API_KEY;
}

export interface AppOptions {
  repo: KedaDoRepository;
  apiKey: string;
  /** 可选数据库适配器（启用浏览器 Cookie 会话与设备管理） */
  db?: DbAdapter;
  /** 可选 Web Push 服务（Node/Docker 运行时注入） */
  pushService?: WebPushServiceLike;
  /** 可选 Bark / Webhook 推送通道服务 */
  channelService?: NotificationChannelServiceLike;
  /** 可选 ICS 日历订阅服务 */
  icsService?: IcsFeedService;
  /** 允许的跨站浏览器 Origin 白名单（逗号分隔解析后传入）；默认允许 localhost/127.0.0.1 */
  allowedOrigins?: string[];
  /** 仅开发/测试显式放行占位密钥 */
  allowInsecureKey?: boolean;
}

const ChannelCreateInputSchema = z.object({
  type: z.enum(['bark', 'webhook']),
  name: z.string().min(1).max(80),
  enabled: z.boolean().optional(),
  url: z.string().url().max(2048),
  group: z.string().max(64).optional(),
  sound: z.string().max(64).optional(),
  format: z.enum(['generic', 'feishu', 'wecom']).optional(),
});

const ChannelUpdateInputSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  enabled: z.boolean().optional(),
  url: z.string().url().max(2048).optional(),
  group: z.string().max(64).optional(),
  sound: z.string().max(64).optional(),
  format: z.enum(['generic', 'feishu', 'wecom']).optional(),
});

const WebLoginInputSchema = z.object({
  apiKey: z.string().min(1),
  deviceName: z.string().max(80).optional(),
});

const PushSubscriptionInputSchema = z.object({
  endpoint: z.string().url().max(2048),
  keys: z.object({
    p256dh: z.string().min(16).max(512),
    auth: z.string().min(8).max(256),
  }),
  deviceName: z.string().max(80).optional(),
});

const PushTestInputSchema = z.object({
  subscriptionId: z.string().min(1).max(128).optional(),
  title: z.string().max(120).optional(),
  body: z.string().max(400).optional(),
  delaySeconds: z.number().int().min(0).max(30).optional(),
});

const HolidayScheduleInputSchema = z.object({
  year: z.number().int().min(1900).max(2100),
  region: z.literal('CN').default('CN'),
  source: z.string().min(1).default('custom'),
  updatedAt: z.string().min(1),
  days: z.record(
    DateStringSchema,
    z.object({
      date: DateStringSchema,
      name: z.string().min(1),
      type: z.enum(['off', 'work']),
    }),
  ),
});

function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match ? match[1].trim() : null;
}

/** 恒定时间密钥比对（使用 Web Crypto SHA-256 + 逐字节 XOR，同时兼容 Node 24 与 Cloudflare Workers） */
async function timingSafeEquals(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    globalThis.crypto.subtle.digest('SHA-256', enc.encode(a)),
    globalThis.crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const ba = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i] ^ bb[i];
  }
  return diff === 0 && a.length === b.length;
}

function isAllowedOrigin(origin: string, allowedOrigins: string[]): boolean {
  if (allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
    return true;
  }
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function parseOptionalDateQuery(value: string | undefined, name: string): { ok: true; value?: string } | { ok: false; error: string } {
  if (value === undefined || value === '') return { ok: true, value: undefined };
  const parsed = DateStringSchema.safeParse(value);
  if (!parsed.success) {
    return { ok: false, error: `Invalid ${name} query parameter: must be a real YYYY-MM-DD date` };
  }
  return { ok: true, value: parsed.data };
}

function parseOptionalIntQuery(
  value: string | undefined,
  name: string,
  min: number,
  max: number,
  fallback: number,
): { ok: true; value: number } | { ok: false; error: string } {
  if (value === undefined || value === '') return { ok: true, value: fallback };
  if (!/^\d+$/.test(value)) {
    return { ok: false, error: `Invalid ${name} query parameter: must be an integer` };
  }
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    return { ok: false, error: `Invalid ${name} query parameter: must be between ${min} and ${max}` };
  }
  return { ok: true, value: num };
}

async function readJsonBody(c: { req: { json: () => Promise<unknown> } }): Promise<{ ok: true; body: unknown } | { ok: false }> {
  try {
    const body = await c.req.json();
    return { ok: true, body };
  } catch {
    return { ok: false };
  }
}

function isSameOriginRequest(
  req: { url: string; header: (name: string) => string | undefined },
  origin: string,
  allowedOrigins: string[],
): boolean {
  if (allowedOrigins.includes(origin)) return true;
  try {
    const parsedOrigin = new URL(origin);
    // 优先使用标准 Host（Nginx 反代通常显式设置 proxy_set_header Host $host），避免被外部伪造的 X-Forwarded-Host 覆盖
    let hostHeader = req.header('Host')?.trim() || new URL(req.url).host;
    const expectedProto = isRequestSecure(req) ? 'https:' : 'http:';
    // 1Panel / Nginx 默认 `proxy_set_header Host $host` 会丢弃非标准端口，但会通过 `X-Forwarded-Port $server_port` 传入真实端口
    const hasExplicitPort = hostHeader.startsWith('[')
      ? /\]:\d+$/.test(hostHeader)
      : /:\d+$/.test(hostHeader);
    if (!hasExplicitPort) {
      const forwardedPort = req.header('X-Forwarded-Port')?.split(',')[0]?.trim();
      if (forwardedPort && /^\d{1,5}$/.test(forwardedPort)) {
        const portNum = Number(forwardedPort);
        if (portNum >= 1 && portNum <= 65535) {
          hostHeader = `${hostHeader}:${portNum}`;
        }
      }
    }
    const expectedOrigin = new URL(`${expectedProto}//${hostHeader}`);
    return parsedOrigin.origin === expectedOrigin.origin;
  } catch {
    return false;
  }
}

function getClientIp(req: { header: (name: string) => string | undefined }): string {
  // Nginx 标准配置下 X-Real-IP 为反代写入的真实客户端地址；X-Forwarded-For 末尾为最近一跳追加的真实 IP
  const realIp = req.header('X-Real-IP')?.trim();
  if (realIp) return realIp;
  const xff = req.header('X-Forwarded-For');
  if (xff) {
    const parts = xff
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const rightmost = parts[parts.length - 1];
    if (rightmost) return rightmost;
  }
  return 'local';
}

export function createKedaDoApp(options: AppOptions): Hono {
  const {
    repo,
    db,
    pushService,
    channelService,
    icsService,
    apiKey,
    allowedOrigins = [],
    allowInsecureKey = false,
  } = options;
  const trimmedApiKey = (apiKey ?? '').trim();
  const app = new Hono();
  const sessionManager = db && trimmedApiKey ? new WebSessionManager(db, trimmedApiKey) : null;
  const loginRateLimiter = new LoginRateLimiter(10, 15 * 60 * 1000);
  const requestSessionMap = new WeakMap<Request, WebSessionRecord>();
  const revokedCurrentSessionRequests = new WeakSet<Request>();

  app.use(
    '*',
    cors({
      origin: (origin) => {
        if (!origin) return '*';
        return isAllowedOrigin(origin, allowedOrigins) ? origin : '';
      },
      allowHeaders: [
        'Authorization',
        'Content-Type',
        'X-API-Key',
        'X-KedaDo-Client',
        'MCP-Protocol-Version',
        'Mcp-Session-Id',
        'Accept',
      ],
      allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    }),
  );

  app.onError((err, c) => {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof SyntaxError) {
      return c.json({ error: 'Invalid JSON request body' }, 400);
    }
    if (/UNIQUE constraint failed/i.test(message)) {
      return c.json({ error: 'Conflict: resource already exists' }, 409);
    }
    return c.json({ error: 'Internal server error' }, 500);
  });

  app.get('/health', (c) =>
    c.json({
      ok: true,
      service: 'kedado-server',
      version: '0.1.2',
      timestamp: Date.now(),
    }),
  );

  app.get('/api/v1/openapi.json', (c) => c.json(buildOpenApiSpec()));

  const checkServerKeyConfig = (c: Parameters<Parameters<typeof app.use>[1]>[0]) => {
    if (!allowInsecureKey && isInvalidApiKey(trimmedApiKey)) {
      return c.json(
        {
          error:
            'Server misconfigured: KEDADO_API_KEY is missing or uses the .env.example placeholder',
        },
        500,
      );
    }
    return null;
  };

  // /mcp 仅接受 Bearer API Key / X-API-Key，严禁浏览器 Cookie 访问
  const mcpAuthGuard = async (
    c: Parameters<Parameters<typeof app.use>[1]>[0],
    next: () => Promise<void>,
  ) => {
    const cfgErr = checkServerKeyConfig(c);
    if (cfgErr) return cfgErr;
    const token =
      extractBearerToken(c.req.header('Authorization')) ?? c.req.header('X-API-Key') ?? null;
    if (!trimmedApiKey || !token || !(await timingSafeEquals(token, trimmedApiKey))) {
      return c.json({ error: 'Unauthorized: invalid or missing Bearer API key' }, 401);
    }
    await next();
  };

  // /api/v1/* 与 /api/web/* 优先放行 Bearer/X-API-Key，其次校验同源 HttpOnly Session Cookie
  const apiAuthGuard = async (
    c: Parameters<Parameters<typeof app.use>[1]>[0],
    next: () => Promise<void>,
  ) => {
    const cfgErr = checkServerKeyConfig(c);
    if (cfgErr) return cfgErr;

    const bearerOrKey =
      extractBearerToken(c.req.header('Authorization')) ?? c.req.header('X-API-Key') ?? null;
    if (bearerOrKey) {
      if (trimmedApiKey && (await timingSafeEquals(bearerOrKey, trimmedApiKey))) {
        await next();
        return;
      }
      return c.json({ error: 'Unauthorized: invalid or missing Bearer API key' }, 401);
    }

    if (sessionManager) {
      const cookieToken = parseCookieHeader(c.req.header('Cookie'), WEB_SESSION_COOKIE_NAME);
      if (cookieToken) {
        const verified = await sessionManager.verifyToken(cookieToken);
        if (verified) {
          const method = c.req.method.toUpperCase();
          if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
            if (c.req.header('X-KedaDo-Client') !== 'web') {
              return c.json({ error: 'Forbidden: missing X-KedaDo-Client header' }, 403);
            }
            const origin = c.req.header('Origin');
            if (origin && !isSameOriginRequest(c.req, origin, allowedOrigins)) {
              return c.json({ error: 'Forbidden: cross-origin write rejected' }, 403);
            }
          }
          requestSessionMap.set(c.req.raw, verified.session);
          await next();
          if (verified.shouldRenewCookie && !revokedCurrentSessionRequests.has(c.req.raw)) {
            const touched = await sessionManager.touchSession(verified.session.id);
            if (touched) {
              c.header('Set-Cookie', buildSessionCookie(cookieToken, isRequestSecure(c.req)), {
                append: true,
              });
            }
          }
          return;
        }
      }
    }

    return c.json({ error: 'Unauthorized: invalid or missing Bearer API key' }, 401);
  };

  app.use('/api/v1/*', apiAuthGuard);
  app.use('/api/web/push/*', apiAuthGuard);
  app.use('/api/web/channels', apiAuthGuard);
  app.use('/api/web/channels/*', apiAuthGuard);
  app.use('/api/web/ics/config', apiAuthGuard);
  app.use('/api/web/ics/rotate', apiAuthGuard);
  app.use('/api/web/auth/sessions', apiAuthGuard);
  app.use('/api/web/auth/sessions/*', apiAuthGuard);
  app.use('/mcp', mcpAuthGuard);

  // ==================== Web Auth (长期 HttpOnly Cookie 会话) ====================
  app.post('/api/web/auth/login', async (c) => {
    const cfgErr = checkServerKeyConfig(c);
    if (cfgErr) return cfgErr;
    if (!sessionManager) {
      return c.json({ error: 'Web session auth is not enabled on this server' }, 503);
    }

    const origin = c.req.header('Origin');
    if (origin && !isSameOriginRequest(c.req, origin, allowedOrigins)) {
      return c.json({ error: 'Forbidden: untrusted Origin header' }, 403);
    }
    if (c.req.header('X-KedaDo-Client') !== 'web') {
      return c.json({ error: 'Forbidden: missing X-KedaDo-Client header' }, 403);
    }

    const clientIp = getClientIp(c.req);
    if (loginRateLimiter.isLimited(clientIp)) {
      return c.json({ error: 'Too many failed login attempts, please try again later' }, 429);
    }

    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const parsed = WebLoginInputSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }

    const matched = await timingSafeEquals(parsed.data.apiKey.trim(), trimmedApiKey);
    if (!matched) {
      loginRateLimiter.recordFailure(clientIp);
      return c.json({ error: 'Invalid API key' }, 401);
    }

    loginRateLimiter.clear(clientIp);
    const created = await sessionManager.createSession({
      deviceName: parsed.data.deviceName ?? '',
      userAgent: c.req.header('User-Agent') ?? '',
    });

    c.header('Set-Cookie', buildSessionCookie(created.token, isRequestSecure(c.req)));
    return c.json({ authenticated: true, session: created.session });
  });

  app.get('/api/web/auth/session', async (c) => {
    if (!sessionManager) {
      return c.json({ authenticated: false, pushEnabled: Boolean(pushService) });
    }
    const cookieToken = parseCookieHeader(c.req.header('Cookie'), WEB_SESSION_COOKIE_NAME);
    if (!cookieToken) {
      return c.json({ authenticated: false, pushEnabled: Boolean(pushService) });
    }
    const verified = await sessionManager.verifyToken(cookieToken);
    if (!verified) {
      c.header('Set-Cookie', buildClearSessionCookie(isRequestSecure(c.req)));
      return c.json({ authenticated: false, pushEnabled: Boolean(pushService) });
    }
    if (verified.shouldRenewCookie) {
      const touched = await sessionManager.touchSession(verified.session.id);
      if (touched) {
        c.header('Set-Cookie', buildSessionCookie(cookieToken, isRequestSecure(c.req)));
      }
    }
    return c.json({
      authenticated: true,
      session: verified.session,
      pushEnabled: Boolean(pushService),
    });
  });

  app.post('/api/web/auth/logout', async (c) => {
    const origin = c.req.header('Origin');
    if (origin && !isSameOriginRequest(c.req, origin, allowedOrigins)) {
      return c.json({ error: 'Forbidden: untrusted Origin header' }, 403);
    }
    if (c.req.header('X-KedaDo-Client') !== 'web') {
      return c.json({ error: 'Forbidden: missing X-KedaDo-Client header' }, 403);
    }
    if (sessionManager) {
      const cookieToken = parseCookieHeader(c.req.header('Cookie'), WEB_SESSION_COOKIE_NAME);
      if (cookieToken) {
        const verified = await sessionManager.verifyToken(cookieToken);
        if (verified) {
          await sessionManager.revokeSession(verified.session.id);
        }
      }
    }
    c.header('Set-Cookie', buildClearSessionCookie(isRequestSecure(c.req)));
    return c.json({ ok: true });
  });

  app.get('/api/web/auth/sessions', async (c) => {
    if (!sessionManager) {
      return c.json({ sessions: [] });
    }
    const current = requestSessionMap.get(c.req.raw);
    const sessions = await sessionManager.listActiveSessions();
    return c.json({
      sessions: sessions.map((s) => ({
        ...s,
        isCurrent: current ? s.id === current.id : false,
      })),
    });
  });

  app.delete('/api/web/auth/sessions/:id', async (c) => {
    if (!sessionManager) {
      return c.json({ error: 'Web session auth is not enabled' }, 503);
    }
    const id = c.req.param('id');
    const ok = await sessionManager.revokeSession(id);
    if (!ok) return c.json({ error: 'Session not found' }, 404);
    const current = requestSessionMap.get(c.req.raw);
    if (current && current.id === id) {
      revokedCurrentSessionRequests.add(c.req.raw);
      c.header('Set-Cookie', buildClearSessionCookie(isRequestSecure(c.req)));
    }
    return c.json({ revoked: true });
  });

  // ==================== Web Push ====================
  app.get('/api/web/push/public-key', async (c) => {
    if (!pushService) {
      return c.json({ enabled: false, publicKey: null });
    }
    const publicKey = await pushService.getPublicKey();
    return c.json({ enabled: true, publicKey });
  });

  app.post('/api/web/push/subscriptions', async (c) => {
    if (!pushService) {
      return c.json({ error: 'Web Push is not enabled on this server' }, 503);
    }
    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const parsed = PushSubscriptionInputSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    try {
      const current = requestSessionMap.get(c.req.raw);
      const saved = await pushService.upsertSubscription(parsed.data, current?.id ?? null);
      return c.json(saved, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ error: msg }, 400);
    }
  });

  app.get('/api/web/push/subscriptions', async (c) => {
    if (!pushService) {
      return c.json({ enabled: false, subscriptions: [] });
    }
    const subscriptions = await pushService.listSubscriptions();
    return c.json({ enabled: true, subscriptions });
  });

  app.delete('/api/web/push/subscriptions/:id', async (c) => {
    if (!pushService) {
      return c.json({ error: 'Web Push is not enabled on this server' }, 503);
    }
    const ok = await pushService.deleteSubscription(c.req.param('id'));
    if (!ok) return c.json({ error: 'Subscription not found' }, 404);
    return c.json({ deleted: true });
  });

  app.post('/api/web/push/test', async (c) => {
    if (!pushService) {
      return c.json({ error: 'Web Push is not enabled on this server' }, 503);
    }
    const rawText = await c.req.text();
    let body: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        body = JSON.parse(rawText);
      } catch {
        return c.json({ error: 'Invalid JSON request body' }, 400);
      }
    }
    const parsed = PushTestInputSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    const result = await pushService.sendTestNotification(parsed.data);
    return c.json(result);
  });

  // ==================== Bark / Webhook Notification Channels ====================
  app.get('/api/web/channels', async (c) => {
    if (!channelService) {
      return c.json({ enabled: false, channels: [] });
    }
    const channels = await channelService.listChannels();
    return c.json({ enabled: true, channels });
  });

  app.post('/api/web/channels', async (c) => {
    if (!channelService) {
      return c.json({ error: 'Notification channels are not enabled on this server' }, 503);
    }
    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const parsed = ChannelCreateInputSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    try {
      const created = await channelService.createChannel(parsed.data);
      return c.json(created, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.patch('/api/web/channels/:id', async (c) => {
    if (!channelService) {
      return c.json({ error: 'Notification channels are not enabled on this server' }, 503);
    }
    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const parsed = ChannelUpdateInputSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    try {
      const updated = await channelService.updateChannel(c.req.param('id'), parsed.data);
      if (!updated) return c.json({ error: 'Channel not found' }, 404);
      return c.json(updated);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.delete('/api/web/channels/:id', async (c) => {
    if (!channelService) {
      return c.json({ error: 'Notification channels are not enabled on this server' }, 503);
    }
    const ok = await channelService.deleteChannel(c.req.param('id'));
    if (!ok) return c.json({ error: 'Channel not found' }, 404);
    return c.json({ deleted: true });
  });

  app.post('/api/web/channels/:id/test', async (c) => {
    if (!channelService) {
      return c.json({ error: 'Notification channels are not enabled on this server' }, 503);
    }
    const result = await channelService.sendTest(c.req.param('id'));
    if (!result) {
      return c.json({ error: 'Channel not found' }, 404);
    }
    return c.json(result, result.ok ? 200 : 502);
  });

  // ==================== ICS Calendar Feed ====================
  app.get('/api/web/ics/config', async (c) => {
    if (!icsService) {
      return c.json({ enabled: false, feedPath: null });
    }
    const token = await icsService.getOrCreateToken();
    c.header('Cache-Control', 'no-store');
    return c.json({
      enabled: true,
      feedPath: `/api/web/ics/feed.ics?token=${encodeURIComponent(token)}`,
    });
  });

  app.post('/api/web/ics/rotate', async (c) => {
    if (!icsService) {
      return c.json({ error: 'ICS feed is not enabled on this server' }, 503);
    }
    const token = await icsService.rotateToken();
    c.header('Cache-Control', 'no-store');
    return c.json({
      enabled: true,
      feedPath: `/api/web/ics/feed.ics?token=${encodeURIComponent(token)}`,
    });
  });

  app.get('/api/web/ics/feed.ics', async (c) => {
    const cfgErr = checkServerKeyConfig(c);
    if (cfgErr) return cfgErr;
    if (!icsService) {
      return c.text('ICS feed not enabled', 404);
    }
    const token = c.req.query('token');
    const valid = await icsService.verifyToken(token);
    if (!valid) {
      return c.text('Unauthorized', 401);
    }
    const ics = await icsService.generateIcs();
    return new Response(ics, {
      status: 200,
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': 'inline; filename="kedado.ics"',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      },
    });
  });

  // ==================== MCP Streamable HTTP（含 Origin DNS Rebinding 防护） ====================
  app.all('/mcp', async (c) => {
    const origin = c.req.header('Origin');
    if (origin && !isAllowedOrigin(origin, allowedOrigins)) {
      return c.json({ error: 'Forbidden: untrusted Origin header for MCP endpoint' }, 403);
    }
    return handleMcpWebRequest(repo, c.req.raw);
  });

  // ==================== Dashboard & Calendar & Reminders ====================
  app.get('/api/v1/dashboard/today', async (c) => {
    const todayQ = parseOptionalDateQuery(c.req.query('today'), 'today');
    if (!todayQ.ok) return c.json({ error: todayQ.error }, 400);
    const data = await repo.getTodayDashboard(todayQ.value);
    return c.json(data);
  });

  app.get('/api/v1/calendar/month', async (c) => {
    const yearQ = parseOptionalIntQuery(c.req.query('year'), 'year', 1900, 2100, -1);
    const monthQ = parseOptionalIntQuery(c.req.query('month'), 'month', 1, 12, -1);
    if (!yearQ.ok || yearQ.value === -1 || !monthQ.ok || monthQ.value === -1) {
      return c.json({ error: 'Invalid year or month query parameter' }, 400);
    }
    const todayQ = parseOptionalDateQuery(c.req.query('today'), 'today');
    if (!todayQ.ok) return c.json({ error: todayQ.error }, 400);
    const weekStartsOnParam = c.req.query('weekStartsOn');
    if (
      weekStartsOnParam !== undefined &&
      weekStartsOnParam !== '' &&
      weekStartsOnParam !== 'monday' &&
      weekStartsOnParam !== 'sunday'
    ) {
      return c.json({ error: 'Invalid weekStartsOn query parameter: must be monday or sunday' }, 400);
    }
    const weekStartsOn = weekStartsOnParam === 'sunday' ? 'sunday' : 'monday';
    const data = await repo.getMonthCalendar(yearQ.value, monthQ.value, {
      today: todayQ.value,
      weekStartsOn,
    });
    return c.json(data);
  });

  app.get('/api/v1/reminders/upcoming', async (c) => {
    const todayQ = parseOptionalDateQuery(c.req.query('today'), 'today');
    if (!todayQ.ok) return c.json({ error: todayQ.error }, 400);
    const horizonQ = parseOptionalIntQuery(c.req.query('horizonDays'), 'horizonDays', 1, 365, 30);
    if (!horizonQ.ok) return c.json({ error: horizonQ.error }, 400);
    const events = await repo.listUpcomingReminders({
      today: todayQ.value,
      horizonDays: horizonQ.value,
    });
    return c.json({ count: events.length, events });
  });

  app.get('/api/v1/holidays/:year', async (c) => {
    const year = Number(c.req.param('year'));
    if (!Number.isInteger(year) || year < 1900 || year > 2100) {
      return c.json({ error: 'Invalid year' }, 400);
    }
    const schedule = await repo.getHolidaySchedule(year);
    if (!schedule) {
      return c.json({ error: `Holiday schedule not found for year ${year}` }, 404);
    }
    return c.json(schedule);
  });

  app.put('/api/v1/holidays/:year', async (c) => {
    const year = Number(c.req.param('year'));
    if (!Number.isInteger(year) || year < 1900 || year > 2100) {
      return c.json({ error: 'Invalid year' }, 400);
    }
    const raw = await readJsonBody(c);
    if (!raw.ok || typeof raw.body !== 'object' || raw.body === null) {
      return c.json({ error: 'Invalid JSON request body' }, 400);
    }
    const parsed = HolidayScheduleInputSchema.safeParse({
      ...(raw.body as Record<string, unknown>),
      year,
    });
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    const saved = await repo.upsertHolidaySchedule(parsed.data);
    return c.json(saved);
  });

  // ==================== Daily Tasks ====================
  app.get('/api/v1/daily-tasks', async (c) => {
    const includeArchivedParam = c.req.query('includeArchived');
    if (
      includeArchivedParam !== undefined &&
      includeArchivedParam !== '' &&
      includeArchivedParam !== 'true' &&
      includeArchivedParam !== 'false'
    ) {
      return c.json({ error: 'Invalid includeArchived query parameter: must be true or false' }, 400);
    }
    const includeArchived = includeArchivedParam === 'true';
    const todayQ = parseOptionalDateQuery(c.req.query('today'), 'today');
    if (!todayQ.ok) return c.json({ error: todayQ.error }, 400);
    const items = await repo.listDailyTasks({ includeArchived, today: todayQ.value });
    return c.json({ items });
  });

  app.post('/api/v1/daily-tasks', async (c) => {
    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const todayQ = parseOptionalDateQuery(c.req.query('today'), 'today');
    if (!todayQ.ok) return c.json({ error: todayQ.error }, 400);
    const parsed = CreateDailyTaskInputSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    const created = await repo.createDailyTask(parsed.data, todayQ.value);
    return c.json(created, 201);
  });

  app.patch('/api/v1/daily-tasks/:id', async (c) => {
    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const parsed = UpdateDailyTaskInputSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    try {
      const updated = await repo.updateDailyTask(c.req.param('id'), parsed.data);
      if (!updated) return c.json({ error: 'Daily task not found' }, 404);
      return c.json(updated);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = message.startsWith('Conflict:') ? 409 : 400;
      return c.json({ error: message }, status);
    }
  });

  app.delete('/api/v1/daily-tasks/:id', async (c) => {
    const ok = await repo.deleteDailyTask(c.req.param('id'));
    if (!ok) return c.json({ error: 'Daily task not found' }, 404);
    return c.json({ deleted: true });
  });

  app.post('/api/v1/daily-tasks/:id/complete', async (c) => {
    const todayQ = parseOptionalDateQuery(c.req.query('today'), 'today');
    if (!todayQ.ok) return c.json({ error: todayQ.error }, 400);
    try {
      const result = await repo.completeDailyTask(c.req.param('id'), todayQ.value);
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = message.includes('not found')
        ? 404
        : message.startsWith('Conflict:')
          ? 409
          : 400;
      return c.json({ error: message }, status);
    }
  });

  app.post('/api/v1/daily-tasks/:id/uncomplete', async (c) => {
    const todayQ = parseOptionalDateQuery(c.req.query('today'), 'today');
    if (!todayQ.ok) return c.json({ error: todayQ.error }, 400);
    try {
      const result = await repo.uncompleteDailyTask(c.req.param('id'), todayQ.value);
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = message.includes('not found')
        ? 404
        : message.startsWith('Conflict:')
          ? 409
          : 400;
      return c.json({ error: message }, status);
    }
  });

  app.get('/api/v1/daily-tasks/:id/logs', async (c) => {
    const limitQ = parseOptionalIntQuery(c.req.query('limit'), 'limit', 1, 365, 30);
    if (!limitQ.ok) return c.json({ error: limitQ.error }, 400);
    const logs = await repo.listDailyTaskLogs(c.req.param('id'), limitQ.value);
    return c.json({ logs });
  });

  // ==================== Todos ====================
  app.get('/api/v1/todos', async (c) => {
    const statusParam = c.req.query('status');
    if (
      statusParam !== undefined &&
      statusParam !== '' &&
      statusParam !== 'pending' &&
      statusParam !== 'completed' &&
      statusParam !== 'all'
    ) {
      return c.json({ error: 'Invalid status query parameter: must be pending, completed, or all' }, 400);
    }
    const status =
      statusParam === 'completed' || statusParam === 'all' ? statusParam : 'pending';
    const fromQ = parseOptionalDateQuery(c.req.query('fromDate'), 'fromDate');
    const toQ = parseOptionalDateQuery(c.req.query('toDate'), 'toDate');
    if (!fromQ.ok) return c.json({ error: fromQ.error }, 400);
    if (!toQ.ok) return c.json({ error: toQ.error }, 400);
    const items = await repo.listTodos({
      status,
      fromDate: fromQ.value,
      toDate: toQ.value,
    });
    return c.json({ items });
  });

  app.post('/api/v1/todos', async (c) => {
    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const parsed = CreateTodoInputSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    const created = await repo.createTodo(parsed.data);
    return c.json(created, 201);
  });

  app.patch('/api/v1/todos/:id', async (c) => {
    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const parsed = UpdateTodoInputSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    const updated = await repo.updateTodo(c.req.param('id'), parsed.data);
    if (!updated) return c.json({ error: 'Todo not found' }, 404);
    return c.json(updated);
  });

  app.post('/api/v1/todos/:id/toggle', async (c) => {
    const updated = await repo.toggleTodo(c.req.param('id'));
    if (!updated) return c.json({ error: 'Todo not found' }, 404);
    return c.json(updated);
  });

  app.delete('/api/v1/todos/:id', async (c) => {
    const ok = await repo.deleteTodo(c.req.param('id'));
    if (!ok) return c.json({ error: 'Todo not found' }, 404);
    return c.json({ deleted: true });
  });

  // ==================== Special Days ====================
  app.get('/api/v1/special-days', async (c) => {
    const typeParam = c.req.query('type');
    if (
      typeParam !== undefined &&
      typeParam !== '' &&
      typeParam !== 'birthday' &&
      typeParam !== 'anniversary' &&
      typeParam !== 'all'
    ) {
      return c.json({ error: 'Invalid type query parameter: must be birthday, anniversary, or all' }, 400);
    }
    const type =
      typeParam === 'birthday' || typeParam === 'anniversary' ? typeParam : 'all';
    const todayQ = parseOptionalDateQuery(c.req.query('today'), 'today');
    if (!todayQ.ok) return c.json({ error: todayQ.error }, 400);
    const items = await repo.listSpecialDays({ type, today: todayQ.value });
    return c.json({ items });
  });

  app.post('/api/v1/special-days', async (c) => {
    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const parsed = CreateSpecialDayInputSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    const created = await repo.createSpecialDay(parsed.data);
    return c.json(created, 201);
  });

  app.patch('/api/v1/special-days/:id', async (c) => {
    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const parsed = UpdateSpecialDayInputSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    try {
      const updated = await repo.updateSpecialDay(c.req.param('id'), parsed.data);
      if (!updated) return c.json({ error: 'Special day not found' }, 404);
      return c.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('Conflict:')) return c.json({ error: msg }, 409);
      return c.json({ error: msg }, 400);
    }
  });

  app.delete('/api/v1/special-days/:id', async (c) => {
    const ok = await repo.deleteSpecialDay(c.req.param('id'));
    if (!ok) return c.json({ error: 'Special day not found' }, 404);
    return c.json({ deleted: true });
  });

  // ==================== Sync ====================
  app.post('/api/v1/sync', async (c) => {
    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const parsed = SyncPushPayloadSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    const result = await repo.sync(parsed.data);
    return c.json(result);
  });

  return app;
}
