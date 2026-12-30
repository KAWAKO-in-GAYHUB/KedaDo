import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import * as webPushNs from 'web-push';
import type { DbAdapter } from '../db/adapter.js';
import type {
  PushSubscriptionInput,
  PushSubscriptionSummary,
  PushTestDeliveryResult,
  PushTestResponse,
  WebPushServiceLike,
} from './types.js';

const webPush = (
  'default' in webPushNs && (webPushNs as unknown as { default?: typeof webPushNs }).default
    ? (webPushNs as unknown as { default: typeof webPushNs }).default
    : webPushNs
) as typeof webPushNs;

interface PushSubscriptionRow {
  id: string;
  session_id: string | null;
  endpoint: string;
  p256dh: string;
  auth: string;
  device_name: string;
  enabled: number;
  last_success_at: number | null;
  last_error: string | null;
  failure_count: number;
  created_at: number;
  updated_at: number;
}

export interface NodeWebPushConfig {
  vapidPublicKey?: string;
  vapidPrivateKey?: string;
  vapidSubject?: string;
}

const DEFAULT_VAPID_SUBJECT = 'mailto:noreply@kedado.app';
const PUSH_REQUEST_TIMEOUT_MS = 10_000;

function isPrivateIpv4(ip: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true; // Multicast / reserved
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (normalized === '::' || normalized === '::1') return true;
  // IPv4-mapped IPv6 (e.g., ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (normalized.startsWith('::ffff:')) {
    const rest = normalized.slice('::ffff:'.length);
    if (net.isIPv4(rest)) return isPrivateIpv4(rest);
    const hexParts = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
    if (hexParts) {
      const hi = parseInt(hexParts[1], 16);
      const lo = parseInt(hexParts[2], 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateIpv4(ipv4);
    }
    return true;
  }
  // ULA fc00::/7 (fc.. / fd..) & Link-local fe80::/10 (fe8.. / fe9.. / fea.. / feb..) & Multicast ff..
  if (
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    normalized.startsWith('fe8') ||
    normalized.startsWith('fe9') ||
    normalized.startsWith('fea') ||
    normalized.startsWith('feb') ||
    normalized.startsWith('ff')
  ) {
    return true;
  }
  return false;
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true;
  }
  if (net.isIPv4(h)) return isPrivateIpv4(h);
  if (net.isIPv6(h)) return isPrivateIpv6(h);
  // 拒绝无点号的单标签内部服务名（例如 Docker 内部服务名 redis / db）
  if (!h.includes('.')) return true;
  return false;
}

export function validatePushEndpoint(
  endpoint: string,
): { ok: true; host: string; hostname: string } | { ok: false; error: string } {
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: 'Push endpoint must use HTTPS' };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, error: 'Push endpoint must not include credentials' };
    }
    if (parsed.port && parsed.port !== '443') {
      return { ok: false, error: 'Push endpoint must use standard HTTPS port 443' };
    }
    if (isPrivateOrLoopbackHost(parsed.hostname)) {
      return { ok: false, error: 'Push endpoint host is not allowed' };
    }
    return { ok: true, host: parsed.host, hostname: parsed.hostname };
  } catch {
    return { ok: false, error: 'Invalid push endpoint URL' };
  }
}

export async function assertResolvedPublicAddresses(hostname: string): Promise<void> {
  if (net.isIP(hostname)) {
    if (isPrivateOrLoopbackHost(hostname)) {
      throw new Error('Push endpoint resolved to private or loopback address');
    }
    return;
  }
  const records = await dns.lookup(hostname, { all: true });
  if (records.length === 0) {
    throw new Error('Push endpoint DNS resolution returned no addresses');
  }
  for (const r of records) {
    if (isPrivateOrLoopbackHost(r.address)) {
      throw new Error('Push endpoint resolved to private or loopback address');
    }
  }
}

function endpointToHost(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return 'unknown';
  }
}

function mapSummary(row: PushSubscriptionRow): PushSubscriptionSummary {
  return {
    id: row.id,
    sessionId: row.session_id,
    endpointHost: endpointToHost(row.endpoint),
    deviceName: row.device_name,
    enabled: Boolean(row.enabled),
    lastSuccessAt: row.last_success_at,
    lastError: row.last_error,
    failureCount: row.failure_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class NodeWebPushService implements WebPushServiceLike {
  private vapidReady: Promise<{ publicKey: string; privateKey: string; subject: string }> | null =
    null;

  constructor(
    private readonly db: DbAdapter,
    private readonly config: NodeWebPushConfig = {},
  ) {}

  private async ensureVapidKeys(): Promise<{
    publicKey: string;
    privateKey: string;
    subject: string;
  }> {
    if (!this.vapidReady) {
      this.vapidReady = this.loadOrGenerateVapidKeys().catch((err) => {
        this.vapidReady = null;
        throw err;
      });
    }
    return this.vapidReady;
  }

  private async loadOrGenerateVapidKeys(): Promise<{
    publicKey: string;
    privateKey: string;
    subject: string;
  }> {
    const subject = (this.config.vapidSubject ?? '').trim() || DEFAULT_VAPID_SUBJECT;
    const envPub = (this.config.vapidPublicKey ?? '').trim();
    const envPriv = (this.config.vapidPrivateKey ?? '').trim();
    if (envPub && envPriv) {
      return { publicKey: envPub, privateKey: envPriv, subject };
    }

    const [pubRow, privRow] = await Promise.all([
      this.db.get<{ value: string }>(`SELECT value FROM server_settings WHERE key = ?`, [
        'vapid_public_key',
      ]),
      this.db.get<{ value: string }>(`SELECT value FROM server_settings WHERE key = ?`, [
        'vapid_private_key',
      ]),
    ]);

    if (pubRow?.value && privRow?.value) {
      return { publicKey: pubRow.value, privateKey: privRow.value, subject };
    }

    const generated = webPush.generateVAPIDKeys();
    const now = Date.now();
    await this.db.batch([
      {
        sql: `INSERT OR REPLACE INTO server_settings (key, value, updated_at) VALUES (?, ?, ?)`,
        params: ['vapid_public_key', generated.publicKey, now],
      },
      {
        sql: `INSERT OR REPLACE INTO server_settings (key, value, updated_at) VALUES (?, ?, ?)`,
        params: ['vapid_private_key', generated.privateKey, now],
      },
    ]);
    return { publicKey: generated.publicKey, privateKey: generated.privateKey, subject };
  }

  async getPublicKey(): Promise<string> {
    const { publicKey } = await this.ensureVapidKeys();
    return publicKey;
  }

  async upsertSubscription(
    input: PushSubscriptionInput,
    sessionId: string | null,
  ): Promise<PushSubscriptionSummary> {
    const check = validatePushEndpoint(input.endpoint);
    if (!check.ok) {
      throw new Error(check.error);
    }
    const now = Date.now();
    const deviceName = (input.deviceName ?? '').trim().slice(0, 80) || 'Web Device';
    const existing = await this.db.get<PushSubscriptionRow>(
      `SELECT * FROM push_subscriptions WHERE endpoint = ?`,
      [input.endpoint],
    );

    if (existing) {
      await this.db.run(
        `UPDATE push_subscriptions
         SET session_id = ?, p256dh = ?, auth = ?, device_name = ?, enabled = 1,
             failure_count = 0, last_error = NULL, updated_at = ?
         WHERE id = ?`,
        [sessionId, input.keys.p256dh, input.keys.auth, deviceName, now, existing.id],
      );
      const updated = await this.db.get<PushSubscriptionRow>(
        `SELECT * FROM push_subscriptions WHERE id = ?`,
        [existing.id],
      );
      return mapSummary(updated!);
    }

    const id = `ps_${crypto.randomBytes(12).toString('hex')}`;
    await this.db.run(
      `INSERT INTO push_subscriptions
       (id, session_id, endpoint, p256dh, auth, device_name, enabled, last_success_at, last_error, failure_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, NULL, NULL, 0, ?, ?)`,
      [id, sessionId, input.endpoint, input.keys.p256dh, input.keys.auth, deviceName, now, now],
    );
    const created = await this.db.get<PushSubscriptionRow>(
      `SELECT * FROM push_subscriptions WHERE id = ?`,
      [id],
    );
    return mapSummary(created!);
  }

  async listSubscriptions(): Promise<PushSubscriptionSummary[]> {
    const rows = await this.db.all<PushSubscriptionRow>(
      `SELECT * FROM push_subscriptions ORDER BY updated_at DESC`,
    );
    return rows.map(mapSummary);
  }

  async deleteSubscription(id: string): Promise<boolean> {
    const res = await this.db.batch([
      {
        sql: `DELETE FROM push_subscriptions WHERE id = ?`,
        params: [id],
      },
    ]);
    return (res[0]?.changes ?? 0) > 0;
  }

  private async queryTargetRows(subscriptionId?: string): Promise<PushSubscriptionRow[]> {
    return subscriptionId
      ? this.db.all<PushSubscriptionRow>(
          `SELECT * FROM push_subscriptions WHERE id = ? AND enabled = 1`,
          [subscriptionId],
        )
      : this.db.all<PushSubscriptionRow>(
          `SELECT * FROM push_subscriptions WHERE enabled = 1 ORDER BY updated_at DESC`,
        );
  }

  private async deliverToRow(
    row: PushSubscriptionRow,
    payload: { title: string; body: string; tag: string; url: string },
    vapidDetails: { subject: string; publicKey: string; privateKey: string },
  ): Promise<PushTestDeliveryResult> {
    const endpointHost = endpointToHost(row.endpoint);
    const now = Date.now();
    try {
      const check = validatePushEndpoint(row.endpoint);
      if (!check.ok) {
        throw new Error(check.error);
      }
      await assertResolvedPublicAddresses(check.hostname);

      const response = await webPush.sendNotification(
        {
          endpoint: row.endpoint,
          keys: {
            p256dh: row.p256dh,
            auth: row.auth,
          },
        },
        JSON.stringify(payload),
        {
          TTL: 300,
          urgency: 'high',
          timeout: PUSH_REQUEST_TIMEOUT_MS,
          vapidDetails,
        },
      );
      await this.db.run(
        `UPDATE push_subscriptions
         SET last_success_at = ?, last_error = NULL, failure_count = 0, updated_at = ?
         WHERE id = ?`,
        [now, now, row.id],
      );
      return {
        subscriptionId: row.id,
        endpointHost,
        ok: true,
        statusCode: response.statusCode,
      };
    } catch (err) {
      const statusCode =
        typeof err === 'object' && err !== null && 'statusCode' in err
          ? Number((err as { statusCode?: number }).statusCode)
          : undefined;
      const message = err instanceof Error ? err.message : String(err);

      if (statusCode === 404 || statusCode === 410) {
        await this.db.run(`DELETE FROM push_subscriptions WHERE id = ?`, [row.id]);
        return {
          subscriptionId: row.id,
          endpointHost,
          ok: false,
          statusCode,
          error: `Subscription expired (${statusCode}), removed`,
          removed: true,
        };
      }

      await this.db.run(
        `UPDATE push_subscriptions
         SET failure_count = failure_count + 1, last_error = ?, updated_at = ?
         WHERE id = ?`,
        [message.slice(0, 300), now, row.id],
      );
      return {
        subscriptionId: row.id,
        endpointHost,
        ok: false,
        statusCode,
        error: message.slice(0, 300),
      };
    }
  }

  async deliverToSubscriptionId(
    subscriptionId: string,
    payload: { title: string; body: string; tag: string; url: string },
  ): Promise<PushTestDeliveryResult | null> {
    const vapidDetails = await this.ensureVapidKeys();
    const row = await this.db.get<PushSubscriptionRow>(
      `SELECT * FROM push_subscriptions WHERE id = ? AND enabled = 1`,
      [subscriptionId],
    );
    if (!row) return null;
    return this.deliverToRow(row, payload, vapidDetails);
  }

  async sendTestNotification(options: {
    subscriptionId?: string;
    title?: string;
    body?: string;
    delaySeconds?: number;
  }): Promise<PushTestResponse> {
    const vapidDetails = await this.ensureVapidKeys();
    const rows = await this.queryTargetRows(options.subscriptionId);

    const delaySeconds = Math.max(0, Math.min(30, Math.floor(options.delaySeconds ?? 0)));
    const now = Date.now();
    const payload = {
      title: options.title?.trim() || '刻答清单 · 测试提醒',
      body:
        options.body?.trim() ||
        `推送通路验证成功（${new Date(now + delaySeconds * 1000).toLocaleTimeString('zh-CN', { hour12: false })}）`,
      tag: `kedado-test-${now}`,
      url: '/?from=push-test',
    };

    if (delaySeconds > 0) {
      const targetSubId = options.subscriptionId;
      const timer = setTimeout(() => {
        // 触发时重新查库，确保延迟期间已吊销/删除的订阅不会收到推送
        void this.queryTargetRows(targetSubId)
          .then((freshRows) =>
            Promise.all(freshRows.map((r) => this.deliverToRow(r, payload, vapidDetails))),
          )
          .catch((err) => {
            console.error('[KedaDo] Delayed test push failed:', err);
          });
      }, delaySeconds * 1000);
      timer.unref?.();

      return {
        scheduled: true,
        delaySeconds,
        sentAt: now + delaySeconds * 1000,
        totalSubscriptions: rows.length,
      };
    }

    const results = await Promise.all(rows.map((r) => this.deliverToRow(r, payload, vapidDetails)));
    return {
      scheduled: false,
      delaySeconds: 0,
      sentAt: now,
      totalSubscriptions: rows.length,
      results,
    };
  }
}
