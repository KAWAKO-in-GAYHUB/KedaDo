import { localDateTimeToUtcMs } from '@kedado/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKedaDoApp } from '../src/app.js';
import { createNodeSqliteDb, NodeSqliteAdapter } from '../src/db/node-sqlite.js';
import { KedaDoRepository } from '../src/db/repository.js';
import { foldIcsLine, IcsFeedService } from '../src/ics/feed.js';
import { NotificationChannelService } from '../src/push/channels.js';
import { ReminderScheduler } from '../src/push/scheduler.js';

const API_KEY = 'scheduler-ics-channels-test-key-12345';

describe('Reminder Scheduler, Bark/Webhook Channels & ICS Calendar Feed', () => {
  let db: NodeSqliteAdapter;
  let repo: KedaDoRepository;
  let icsService: IcsFeedService;

  beforeEach(async () => {
    db = await createNodeSqliteDb(':memory:');
    repo = new KedaDoRepository(db, {
      defaultTzOffsetMinutes: 480,
      dayRolloverHour: 0,
    });
    icsService = new IcsFeedService(db, repo, 480);
  });

  afterEach(() => {
    db.close();
  });

  it('dispatches due reminders once (idempotent), skips completed daily tasks, and fans out to Web Push + Bark/Webhook', async () => {
    const webPushSent: Array<{ subId: string; title: string; body: string }> = [];
    const webhookCalls: Array<{
      url: string;
      redirect: RequestRedirect | undefined;
      body: Record<string, unknown>;
    }> = [];

    const fakeFetch: typeof fetch = async (input, init) => {
      webhookCalls.push({
        url: String(input),
        redirect: init?.redirect,
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return new Response('{"code":0,"errcode":0}', { status: 200 });
    };

    const channelService = new NotificationChannelService(db, fakeFetch, true);
    await channelService.createChannel({
      type: 'bark',
      name: 'Boss iPhone Bark',
      url: 'https://api.day.app/testKey123',
      group: 'KedaDo',
    });
    await channelService.createChannel({
      type: 'webhook',
      name: 'Feishu Bot',
      url: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-hook',
      format: 'feishu',
    });

    const daily = await repo.createDailyTask(
      {
        title: '喝水打卡',
        dueDate: '2026-12-30',
        repeatType: 'daily',
        reminderTime: '09:00',
        reminders: [{ triggerType: 'on_time', offsetValue: 0 }],
      },
      '2026-12-30',
    );
    await repo.createTodo({
      title: '提交周报',
      dueDate: '2026-12-30',
      dueTime: '09:00',
      isAllDay: false,
      reminders: [{ triggerType: 'on_time', offsetValue: 0 }],
    });

    const fakeWebPush = {
      async listSubscriptions() {
        return [
          {
            id: 'ps_ipad_1',
            sessionId: null,
            endpointHost: 'web.push.apple.com',
            deviceName: 'iPad',
            enabled: true,
            lastSuccessAt: null,
            lastError: null,
            failureCount: 0,
            createdAt: 0,
            updatedAt: 0,
          },
        ];
      },
      async deliverToSubscriptionId(
        subId: string,
        payload: { title: string; body: string; tag: string; url: string },
      ) {
        webPushSent.push({ subId, title: payload.title, body: payload.body });
        return {
          subscriptionId: subId,
          endpointHost: 'web.push.apple.com',
          ok: true,
          statusCode: 201,
        };
      },
    };

    const scheduler = new ReminderScheduler(db, repo, fakeWebPush, channelService);
    const triggerMs = localDateTimeToUtcMs('2026-12-30', '09:00', 480);

    // 第一次 tick：Bark 返回 code=0 会被视为 Bark 错误（Bark 成功是 200），所以仅 Feishu 计为成功，验证业务码拦截
    const first = await scheduler.tick(triggerMs);
    expect(first.matchedEvents).toBe(2);
    expect(first.webPushSent).toBe(2);
    expect(first.channelSent).toBe(2);
    expect(webhookCalls.every((c) => c.redirect === 'error')).toBe(true);
    expect(webhookCalls.some((c) => c.body.msg_type === 'text')).toBe(true);
    expect(webhookCalls.some((c) => c.body.group === 'KedaDo')).toBe(true);

    // 30 秒内再次 tick：全部幂等跳过（冷却期内不重发）
    const second = await scheduler.tick(triggerMs + 30_000);
    expect(second.webPushSent).toBe(0);
    expect(second.channelSent).toBe(0);
    expect(second.skippedDuplicates).toBe(6);

    // 已完成每日任务不会触发提醒
    const daily2 = await repo.createDailyTask(
      {
        title: '提前完成任务',
        dueDate: '2026-12-30',
        repeatType: 'daily',
        reminderTime: '10:00',
        reminders: [{ triggerType: 'on_time', offsetValue: 0 }],
      },
      '2026-12-30',
    );
    await repo.completeDailyTask(daily2.id, '2026-12-30');
    const tenAmMs = localDateTimeToUtcMs('2026-12-30', '10:00', 480);
    const third = await scheduler.tick(tenAmMs);
    expect(third.webPushSent).toBe(0);
    expect(third.channelSent).toBe(0);
    expect(daily.id).toBeTruthy();
  });

  it('catches up across midnight, isolates throwing channels, and recovers stale pending/failed deliveries', async () => {
    await repo.createDailyTask(
      {
        title: '睡前复盘',
        dueDate: '2026-12-30',
        repeatType: 'daily',
        reminderTime: '23:55',
        reminders: [{ triggerType: 'on_time', offsetValue: 0 }],
      },
      '2026-12-30',
    );
    await repo.createSpecialDay({
      title: '跨年纪念',
      type: 'anniversary',
      calendarType: 'solar',
      originMonth: 12,
      originDay: 30,
      defaultReminderTime: '23:55',
      countdownReminders: [{ triggerType: 'on_time', offsetValue: 0 }],
    });

    let failFirst = true;
    const deliveredTo: string[] = [];
    const mockChannels = {
      async listEnabledRecords() {
        return [
          {
            id: 'ch_throw',
            type: 'webhook' as const,
            name: 'Thrower',
            enabled: true,
            config: { url: 'https://example.com/a' },
            lastSuccessAt: null,
            lastError: null,
            createdAt: 0,
            updatedAt: 0,
          },
          {
            id: 'ch_ok',
            type: 'webhook' as const,
            name: 'Healthy',
            enabled: true,
            config: { url: 'https://example.com/b' },
            lastSuccessAt: null,
            lastError: null,
            createdAt: 0,
            updatedAt: 0,
          },
        ];
      },
      async deliver(record: { id: string }) {
        if (record.id === 'ch_throw' && failFirst) {
          throw new Error('transient boom');
        }
        deliveredTo.push(record.id);
        return { channelId: record.id, type: 'webhook' as const, ok: true, statusCode: 200 };
      },
    };

    const scheduler = new ReminderScheduler(
      db,
      repo,
      { listSubscriptions: async () => [], deliverToSubscriptionId: async () => null },
      mockChannels,
      { retryCooldownMs: 60_000 },
    );

    // 次日 00:05 重启，补发前一天 23:55 的每日任务 + 纪念日
    const nextDay0005 = localDateTimeToUtcMs('2026-12-31', '00:05', 480);
    const res1 = await scheduler.tick(nextDay0005);
    expect(res1.matchedEvents).toBe(2);
    // ch_throw 抛异常后不得阻断 ch_ok
    expect(res1.channelSent).toBe(2);
    expect(deliveredTo).toEqual(['ch_ok', 'ch_ok']);

    // 65 秒后故障恢复，仅对 failed 的 ch_throw 重试，ch_ok 不重发
    failFirst = false;
    const res2 = await scheduler.tick(nextDay0005 + 65_000);
    expect(res2.channelSent).toBe(2);
    expect(deliveredTo).toEqual(['ch_ok', 'ch_ok', 'ch_throw', 'ch_throw']);
  });

  it('detects Feishu / WeCom / Bark HTTP 200 business errors and rejects SSRF', async () => {
    const fakeFetch: typeof fetch = async (input) => {
      const u = String(input);
      if (u.includes('feishu')) return Response.json({ code: 19001, msg: 'invalid' });
      if (u.includes('weixin')) return Response.json({ errcode: 40001, errmsg: 'bad key' });
      return Response.json({ code: 400, message: 'bad bark' });
    };
    const channelService = new NotificationChannelService(db, fakeFetch, true);
    const feishu = await channelService.createChannel({
      type: 'webhook',
      name: 'F',
      url: 'https://open.feishu.cn/hook/1',
      format: 'feishu',
    });
    const wecom = await channelService.createChannel({
      type: 'webhook',
      name: 'W',
      url: 'https://qyapi.weixin.qq.com/hook/1',
      format: 'wecom',
    });
    const bark = await channelService.createChannel({
      type: 'bark',
      name: 'B',
      url: 'https://api.day.app/bad',
    });

    expect((await channelService.sendTest(feishu.id))?.ok).toBe(false);
    expect((await channelService.sendTest(wecom.id))?.ok).toBe(false);
    expect((await channelService.sendTest(bark.id))?.ok).toBe(false);
    expect(await channelService.sendTest('nonexistent')).toBeNull();
  });

  it('serves RFC 5545 compliant ICS feed with concurrent-safe token, folding, exact VALARM UTC trigger, and stable SUMMARY', async () => {
    // 并发首次取令牌必须返回同一个令牌
    const [t1, t2] = await Promise.all([
      icsService.getOrCreateToken(),
      icsService.getOrCreateToken(),
    ]);
    expect(t1).toBe(t2);

    await repo.createTodo({
      id: 'bad\r\nid',
      title: '年度体检' + '长文本测试'.repeat(20),
      notes: 'line1\rline2',
      dueDate: '2026-12-31',
      dueTime: '17:30',
      isAllDay: false,
      reminders: [{ triggerType: 'before_days', offsetValue: 1, timeOfDay: '09:00' }],
    });
    await repo.createSpecialDay({
      title: '妈妈生日',
      type: 'birthday',
      calendarType: 'lunar',
      originYear: 1970,
      originMonth: 1,
      originDay: 15,
      defaultReminderTime: '09:00',
      enableCountdown: true,
      enableCumulative: false,
      countdownReminders: [{ triggerType: 'before_days', offsetValue: 3, timeOfDay: '09:00' }],
    });

    const channelService = new NotificationChannelService(db, globalThis.fetch, true);
    const app = createKedaDoApp({
      repo,
      db,
      channelService,
      icsService,
      apiKey: API_KEY,
    });

    // 未鉴权访问配置/通道接口 -> 401
    expect((await app.request('/api/web/ics/config')).status).toBe(401);
    expect((await app.request('/api/web/channels')).status).toBe(401);

    const authHeaders = {
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
    };

    const cfgRes = await app.request('/api/web/ics/config', { headers: authHeaders });
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.headers.get('Cache-Control')).toBe('no-store');
    const cfg = (await cfgRes.json()) as { enabled: boolean; feedPath: string };

    // 无 token 或错误 token 返回 401
    expect((await app.request('/api/web/ics/feed.ics')).status).toBe(401);
    expect((await app.request('/api/web/ics/feed.ics?token=wrong')).status).toBe(401);

    const icsRes = await app.request(cfg.feedPath);
    expect(icsRes.status).toBe(200);
    expect(icsRes.headers.get('Content-Type')).toContain('text/calendar');
    expect(icsRes.headers.get('Cache-Control')).toBe('private, no-store');
    expect(icsRes.headers.get('X-Content-Type-Options')).toBe('nosniff');

    const icsBody = await icsRes.text();
    // 验证 RFC 5545 75-octet 行折叠 & 无孤立 \r
    expect(/\r[^\n]/.test(icsBody)).toBe(false);
    const physicalLines = icsBody.split('\r\n');
    for (const line of physicalLines) {
      expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(75);
    }
    // 绝对 UTC 触发时间：2026-12-30 09:00 UTC+8 = 20261230T010000Z
    expect(icsBody).toContain('TRIGGER;VALUE=DATE-TIME:20261230T010000Z');
    // 纪念日标题稳定，不包含"还有 X 天"
    expect(icsBody).toContain('SUMMARY:妈妈生日');
    expect(icsBody).not.toContain('还有');
    // UID 已清理换行
    expect(icsBody).toContain('UID:kedado-todo-bad__id@kedado');
    // 单独测试 foldIcsLine 中文边界不劈断
    const folded = foldIcsLine('SUMMARY:' + '中'.repeat(40));
    expect(folded.split('\r\n').every((l) => Buffer.byteLength(l, 'utf8') <= 75)).toBe(true);

    // 轮换后旧链接失效
    const rotRes = await app.request('/api/web/ics/rotate', {
      method: 'POST',
      headers: authHeaders,
    });
    expect(rotRes.status).toBe(200);
    const rotated = (await rotRes.json()) as { feedPath: string };
    expect((await app.request(cfg.feedPath)).status).toBe(401);
    expect((await app.request(rotated.feedPath)).status).toBe(200);
  });

  it('validates channel CRUD & 404 on unknown channel test', async () => {
    const channelService = new NotificationChannelService(db, globalThis.fetch, true);
    const app = createKedaDoApp({
      repo,
      db,
      channelService,
      icsService,
      apiKey: API_KEY,
    });
    const authHeaders = {
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
    };

    expect(
      (
        await app.request('/api/web/channels', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ type: 'webhook', name: 'Bad', url: 'https://127.0.0.1/hook' }),
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await app.request('/api/web/channels/does-not-exist/test', {
          method: 'POST',
          headers: authHeaders,
        })
      ).status,
    ).toBe(404);
  });
});
