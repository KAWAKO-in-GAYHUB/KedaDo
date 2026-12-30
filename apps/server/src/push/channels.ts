import crypto from 'node:crypto';
import type { DbAdapter } from '../db/adapter.js';
import { assertResolvedPublicAddresses, validatePushEndpoint } from './node-web-push.js';

export type NotificationChannelType = 'bark' | 'webhook';
export type WebhookFormat = 'generic' | 'feishu' | 'wecom';

export interface BarkChannelConfig {
  /** 完整 Bark 推送地址，例如 https://api.day.app/你的Key */
  url: string;
  group?: string;
  sound?: string;
}

export interface WebhookChannelConfig {
  url: string;
  format?: WebhookFormat;
}

export interface NotificationChannelRecord {
  id: string;
  type: NotificationChannelType;
  name: string;
  enabled: boolean;
  config: BarkChannelConfig | WebhookChannelConfig;
  lastSuccessAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface NotificationChannelSummary {
  id: string;
  type: NotificationChannelType;
  name: string;
  enabled: boolean;
  endpointHost: string;
  format?: WebhookFormat;
  group?: string;
  lastSuccessAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ChannelDispatchPayload {
  title: string;
  body: string;
  sourceType?: string;
  sourceId?: string;
  eventDate?: string;
  triggerAtMs?: number;
  url?: string;
}

export interface ChannelDispatchResult {
  channelId: string;
  type: NotificationChannelType;
  ok: boolean;
  statusCode?: number;
  error?: string;
}

interface ChannelRow {
  id: string;
  type: string;
  name: string;
  enabled: number;
  config_json: string;
  last_success_at: number | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

const CHANNEL_TIMEOUT_MS = 10_000;

function parseConfig(raw: string): BarkChannelConfig | WebhookChannelConfig {
  try {
    return JSON.parse(raw) as BarkChannelConfig | WebhookChannelConfig;
  } catch {
    return { url: '' };
  }
}

function toSummary(row: ChannelRow): NotificationChannelSummary {
  const cfg = parseConfig(row.config_json);
  let endpointHost = 'unknown';
  try {
    endpointHost = new URL(cfg.url).host;
  } catch {
    endpointHost = 'invalid';
  }
  const type: NotificationChannelType = row.type === 'bark' ? 'bark' : 'webhook';
  return {
    id: row.id,
    type,
    name: row.name,
    enabled: Boolean(row.enabled),
    endpointHost,
    format: type === 'webhook' ? (cfg as WebhookChannelConfig).format ?? 'generic' : undefined,
    group: type === 'bark' ? (cfg as BarkChannelConfig).group : undefined,
    lastSuccessAt: row.last_success_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export interface NotificationChannelServiceLike {
  listChannels(): Promise<NotificationChannelSummary[]>;
  createChannel(input: {
    type: NotificationChannelType;
    name: string;
    enabled?: boolean;
    url: string;
    group?: string;
    sound?: string;
    format?: WebhookFormat;
  }): Promise<NotificationChannelSummary>;
  updateChannel(
    id: string,
    input: {
      name?: string;
      enabled?: boolean;
      url?: string;
      group?: string;
      sound?: string;
      format?: WebhookFormat;
    },
  ): Promise<NotificationChannelSummary | null>;
  deleteChannel(id: string): Promise<boolean>;
  sendTest(id: string): Promise<ChannelDispatchResult | null>;
  listEnabledRecords(): Promise<NotificationChannelRecord[]>;
  deliver(
    record: NotificationChannelRecord,
    payload: ChannelDispatchPayload,
  ): Promise<ChannelDispatchResult>;
}

export class NotificationChannelService implements NotificationChannelServiceLike {
  constructor(
    private readonly db: DbAdapter,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
    private readonly skipDnsCheck = false,
  ) {}

  async listChannels(): Promise<NotificationChannelSummary[]> {
    const rows = await this.db.all<ChannelRow>(
      `SELECT * FROM notification_channels ORDER BY created_at DESC`,
    );
    return rows.map(toSummary);
  }

  async listEnabledRecords(): Promise<NotificationChannelRecord[]> {
    const rows = await this.db.all<ChannelRow>(
      `SELECT * FROM notification_channels WHERE enabled = 1 ORDER BY created_at DESC`,
    );
    return rows.map((r) => ({
      id: r.id,
      type: r.type === 'bark' ? 'bark' : 'webhook',
      name: r.name,
      enabled: Boolean(r.enabled),
      config: parseConfig(r.config_json),
      lastSuccessAt: r.last_success_at,
      lastError: r.last_error,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  async createChannel(input: {
    type: NotificationChannelType;
    name: string;
    enabled?: boolean;
    url: string;
    group?: string;
    sound?: string;
    format?: WebhookFormat;
  }): Promise<NotificationChannelSummary> {
    const check = validatePushEndpoint(input.url.trim());
    if (!check.ok) {
      throw new Error(check.error);
    }
    const id = `ch_${crypto.randomBytes(10).toString('hex')}`;
    const now = Date.now();
    const config: BarkChannelConfig | WebhookChannelConfig =
      input.type === 'bark'
        ? {
            url: input.url.trim(),
            group: input.group?.trim() || 'KedaDo',
            sound: input.sound?.trim() || undefined,
          }
        : {
            url: input.url.trim(),
            format: input.format ?? 'generic',
          };

    await this.db.run(
      `INSERT INTO notification_channels
       (id, type, name, enabled, config_json, last_success_at, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
      [
        id,
        input.type,
        input.name.trim().slice(0, 80) || (input.type === 'bark' ? 'Bark 推送' : 'Webhook'),
        input.enabled === false ? 0 : 1,
        JSON.stringify(config),
        now,
        now,
      ],
    );
    const created = await this.db.get<ChannelRow>(
      `SELECT * FROM notification_channels WHERE id = ?`,
      [id],
    );
    return toSummary(created!);
  }

  async updateChannel(
    id: string,
    input: {
      name?: string;
      enabled?: boolean;
      url?: string;
      group?: string;
      sound?: string;
      format?: WebhookFormat;
    },
  ): Promise<NotificationChannelSummary | null> {
    const existing = await this.db.get<ChannelRow>(
      `SELECT * FROM notification_channels WHERE id = ?`,
      [id],
    );
    if (!existing) return null;

    const prevCfg = parseConfig(existing.config_json);
    const nextUrl = input.url !== undefined ? input.url.trim() : prevCfg.url;
    const check = validatePushEndpoint(nextUrl);
    if (!check.ok) {
      throw new Error(check.error);
    }

    const nextCfg: BarkChannelConfig | WebhookChannelConfig =
      existing.type === 'bark'
        ? {
            url: nextUrl,
            group:
              input.group !== undefined
                ? input.group.trim() || 'KedaDo'
                : (prevCfg as BarkChannelConfig).group ?? 'KedaDo',
            sound:
              input.sound !== undefined
                ? input.sound.trim() || undefined
                : (prevCfg as BarkChannelConfig).sound,
          }
        : {
            url: nextUrl,
            format: input.format ?? (prevCfg as WebhookChannelConfig).format ?? 'generic',
          };

    const nextName =
      input.name !== undefined ? input.name.trim().slice(0, 80) || existing.name : existing.name;
    const nextEnabled = input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled;
    const now = Date.now();

    await this.db.run(
      `UPDATE notification_channels
       SET name = ?, enabled = ?, config_json = ?, updated_at = ?
       WHERE id = ?`,
      [nextName, nextEnabled, JSON.stringify(nextCfg), now, id],
    );
    const updated = await this.db.get<ChannelRow>(
      `SELECT * FROM notification_channels WHERE id = ?`,
      [id],
    );
    return toSummary(updated!);
  }

  async deleteChannel(id: string): Promise<boolean> {
    const res = await this.db.batch([
      {
        sql: `DELETE FROM notification_channels WHERE id = ?`,
        params: [id],
      },
    ]);
    return (res[0]?.changes ?? 0) > 0;
  }

  async sendTest(id: string): Promise<ChannelDispatchResult | null> {
    const row = await this.db.get<ChannelRow>(
      `SELECT * FROM notification_channels WHERE id = ?`,
      [id],
    );
    if (!row) {
      return null;
    }
    const record: NotificationChannelRecord = {
      id: row.id,
      type: row.type === 'bark' ? 'bark' : 'webhook',
      name: row.name,
      enabled: Boolean(row.enabled),
      config: parseConfig(row.config_json),
      lastSuccessAt: row.last_success_at,
      lastError: row.last_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
    return this.deliver(record, {
      title: '刻答清单 · 通道测试提醒',
      body: `推送通道「${record.name}」连接正常（${new Date().toLocaleTimeString('zh-CN', { hour12: false })}）`,
      sourceType: 'test',
      triggerAtMs: Date.now(),
    });
  }

  async deliver(
    record: NotificationChannelRecord,
    payload: ChannelDispatchPayload,
  ): Promise<ChannelDispatchResult> {
    const now = Date.now();
    const deadline = now + CHANNEL_TIMEOUT_MS;
    try {
      const check = validatePushEndpoint(record.config.url);
      if (!check.ok) {
        throw new Error(check.error);
      }
      if (!this.skipDnsCheck) {
        const remainingForDns = Math.max(500, deadline - Date.now());
        await withTimeout(
          assertResolvedPublicAddresses(check.hostname),
          remainingForDns,
          'DNS lookup',
        );
      }

      const bodyObj = this.buildRequestBody(record, payload);
      const remainingForFetch = Math.max(500, deadline - Date.now());
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), remainingForFetch);
      try {
        const res = await this.fetchImpl(record.config.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify(bodyObj),
          // 严禁自动跟随 3xx 重定向，防止重定向绕过 HTTPS/内网 IP SSRF 校验
          redirect: 'error',
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        // 校验飞书 / 企业微信 / Bark 在 HTTP 200 下返回的业务错误码
        const respText = await res.text().catch(() => '');
        if (respText.trim().startsWith('{')) {
          try {
            const parsed = JSON.parse(respText) as Record<string, unknown>;
            if (record.type === 'bark') {
              if (typeof parsed.code === 'number' && parsed.code !== 200) {
                throw new Error(`Bark error code ${parsed.code}`);
              }
            } else {
              const format = (record.config as WebhookChannelConfig).format ?? 'generic';
              if (format === 'feishu' && typeof parsed.code === 'number' && parsed.code !== 0) {
                throw new Error(`Feishu error code ${parsed.code}`);
              }
              if (
                format === 'wecom' &&
                typeof parsed.errcode === 'number' &&
                parsed.errcode !== 0
              ) {
                throw new Error(`WeCom errcode ${parsed.errcode}`);
              }
            }
          } catch (innerErr) {
            if (innerErr instanceof Error && /(Bark|Feishu|WeCom)/.test(innerErr.message)) {
              throw innerErr;
            }
          }
        }

        await this.db.run(
          `UPDATE notification_channels
           SET last_success_at = ?, last_error = NULL, updated_at = ?
           WHERE id = ?`,
          [now, now, record.id],
        );
        return { channelId: record.id, type: record.type, ok: true, statusCode: res.status };
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 200);
      await this.db.run(
        `UPDATE notification_channels
         SET last_error = ?, updated_at = ?
         WHERE id = ?`,
        [msg, now, record.id],
      );
      return { channelId: record.id, type: record.type, ok: false, error: msg };
    }
  }

  private buildRequestBody(
    record: NotificationChannelRecord,
    payload: ChannelDispatchPayload,
  ): Record<string, unknown> {
    if (record.type === 'bark') {
      const cfg = record.config as BarkChannelConfig;
      return {
        title: payload.title,
        body: payload.body,
        group: cfg.group || 'KedaDo',
        ...(cfg.sound ? { sound: cfg.sound } : {}),
        ...(payload.url ? { url: payload.url } : {}),
      };
    }

    const cfg = record.config as WebhookChannelConfig;
    const summaryText = `${payload.title}\n${payload.body}`;
    if (cfg.format === 'feishu') {
      return {
        msg_type: 'text',
        content: { text: summaryText },
      };
    }
    if (cfg.format === 'wecom') {
      return {
        msgtype: 'text',
        text: { content: summaryText },
      };
    }
    return {
      event: 'kedado.reminder',
      title: payload.title,
      body: payload.body,
      text: summaryText,
      sourceType: payload.sourceType ?? null,
      sourceId: payload.sourceId ?? null,
      eventDate: payload.eventDate ?? null,
      triggerAtMs: payload.triggerAtMs ?? Date.now(),
    };
  }
}
