import type { ScheduledReminderEvent } from '@kedado/shared';
import type { DbAdapter } from '../db/adapter.js';
import type { KedaDoRepository } from '../db/repository.js';
import type { NotificationChannelServiceLike } from './channels.js';
import type { NodeWebPushService } from './node-web-push.js';

export interface ReminderSchedulerOptions {
  /** 扫描间隔（毫秒），默认 30 秒 */
  intervalMs?: number;
  /** 服务重启补发窗口（毫秒），默认 15 分钟 */
  catchUpWindowMs?: number;
  /** 提前扫描窗口（毫秒），默认 30 秒 */
  lookaheadMs?: number;
  /** pending/failed 回收重试冷却时间（毫秒），默认 60 秒 */
  retryCooldownMs?: number;
}

export interface SchedulerTickSummary {
  nowMs: number;
  matchedEvents: number;
  webPushSent: number;
  channelSent: number;
  skippedDuplicates: number;
}

const DELIVERY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export function buildReminderEventKey(evt: ScheduledReminderEvent): string {
  return JSON.stringify([evt.sourceType, evt.sourceId, evt.eventDate, evt.triggerAtMs]);
}

function formatReminderNotification(evt: ScheduledReminderEvent): {
  title: string;
  body: string;
  tag: string;
  url: string;
} {
  const typeLabel =
    evt.sourceType === 'daily_task'
      ? '每日清单'
      : evt.sourceType === 'todo'
        ? '待办提醒'
        : evt.sourceType === 'special_day_cumulative'
          ? '累计里程碑'
          : '纪念日提醒';

  let detail = `日期：${evt.eventDate}`;
  if (evt.rule.triggerType === 'before_minutes') {
    detail = `将在 ${evt.rule.offsetValue} 分钟后开始`;
  } else if (evt.rule.triggerType === 'before_hours') {
    detail = `将在 ${evt.rule.offsetValue} 小时后开始`;
  } else if (evt.rule.triggerType === 'before_days') {
    detail =
      evt.rule.offsetValue === 0
        ? `就在今天（${evt.eventDate}）`
        : `还有 ${evt.rule.offsetValue} 天（${evt.eventDate}）`;
  }

  const focusTab =
    evt.sourceType === 'daily_task'
      ? 'daily'
      : evt.sourceType === 'todo'
        ? 'todos'
        : 'special';

  return {
    title: `${typeLabel} · ${evt.title}`,
    body: detail,
    tag: buildReminderEventKey(evt),
    url: `/?tab=${focusTab}&focus=${encodeURIComponent(evt.sourceId)}`,
  };
}

export class ReminderScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private activeTickPromise: Promise<SchedulerTickSummary> | null = null;
  private lastPruneAt = 0;
  private readonly intervalMs: number;
  private readonly catchUpWindowMs: number;
  private readonly lookaheadMs: number;
  private readonly retryCooldownMs: number;

  constructor(
    private readonly db: DbAdapter,
    private readonly repo: KedaDoRepository,
    private readonly webPushService: Pick<
      NodeWebPushService,
      'listSubscriptions' | 'deliverToSubscriptionId'
    >,
    private readonly channelService: Pick<
      NotificationChannelServiceLike,
      'listEnabledRecords' | 'deliver'
    >,
    options: ReminderSchedulerOptions = {},
  ) {
    this.intervalMs = options.intervalMs ?? 30_000;
    this.catchUpWindowMs = options.catchUpWindowMs ?? 15 * 60_000;
    this.lookaheadMs = options.lookaheadMs ?? 30_000;
    this.retryCooldownMs = options.retryCooldownMs ?? 60_000;
  }

  start(): void {
    if (this.timer) return;
    void this.tick().catch((err) => {
      console.error('[KedaDo] Reminder scheduler initial tick error:', err);
    });
    this.timer = setInterval(() => {
      void this.tick().catch((err) => {
        console.error('[KedaDo] Reminder scheduler tick error:', err);
      });
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async stopAndWait(timeoutMs = 3000): Promise<void> {
    this.stop();
    if (!this.activeTickPromise) return;
    await Promise.race([
      this.activeTickPromise.catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }

  async tick(nowMs = Date.now()): Promise<SchedulerTickSummary> {
    if (this.activeTickPromise) {
      return { nowMs, matchedEvents: 0, webPushSent: 0, channelSent: 0, skippedDuplicates: 0 };
    }
    const run = this.executeTick(nowMs);
    this.activeTickPromise = run;
    try {
      return await run;
    } finally {
      this.activeTickPromise = null;
    }
  }

  private async executeTick(nowMs: number): Promise<SchedulerTickSummary> {
    const windowStartMs = nowMs - this.catchUpWindowMs;
    const windowEndMs = nowMs + this.lookaheadMs;
    // 以补偿窗口起点计算逻辑日期，防止刚过零点/换日时刻时漏掉前一天末尾的待补发提醒
    const windowStartToday = this.repo.getToday(undefined, windowStartMs);

    const [events, subscriptions, channels] = await Promise.all([
      this.repo.listUpcomingReminders({
        today: windowStartToday,
        nowMs,
        windowStartMs,
        windowEndMs,
        horizonDays: 2,
      }),
      this.webPushService.listSubscriptions(),
      this.channelService.listEnabledRecords(),
    ]);

    const activeSubs = subscriptions.filter((s) => s.enabled);
    let webPushSent = 0;
    let channelSent = 0;
    let skippedDuplicates = 0;

    for (const evt of events) {
      // 每日任务发推前二次确认目标日期尚未打卡完成
      if (evt.sourceType === 'daily_task') {
        const doneLog = await this.db.get<{ id: string }>(
          `SELECT id FROM daily_task_logs
           WHERE task_id = ? AND target_date = ? AND deleted_at IS NULL`,
          [evt.sourceId, evt.eventDate],
        );
        if (doneLog) continue;
      }

      const eventKey = buildReminderEventKey(evt);
      const notification = formatReminderNotification(evt);

      for (const sub of activeSubs) {
        const channelKey = `webpush:${sub.id}`;
        const claimed = await this.tryClaimDelivery(eventKey, channelKey, evt.triggerAtMs, nowMs);
        if (!claimed) {
          skippedDuplicates++;
          continue;
        }
        try {
          const result = await this.webPushService.deliverToSubscriptionId(sub.id, notification);
          if (result?.ok) {
            webPushSent++;
            await this.markDeliveryResult(eventKey, channelKey, 'sent', null, nowMs);
          } else {
            await this.markDeliveryResult(
              eventKey,
              channelKey,
              'failed',
              result?.error ?? 'Subscription unavailable',
              nowMs,
            );
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await this.markDeliveryResult(eventKey, channelKey, 'failed', msg, nowMs);
        }
      }

      for (const ch of channels) {
        const channelKey = `channel:${ch.id}`;
        const claimed = await this.tryClaimDelivery(eventKey, channelKey, evt.triggerAtMs, nowMs);
        if (!claimed) {
          skippedDuplicates++;
          continue;
        }
        try {
          const result = await this.channelService.deliver(ch, {
            title: notification.title,
            body: notification.body,
            sourceType: evt.sourceType,
            sourceId: evt.sourceId,
            eventDate: evt.eventDate,
            triggerAtMs: evt.triggerAtMs,
          });
          if (result.ok) {
            channelSent++;
            await this.markDeliveryResult(eventKey, channelKey, 'sent', null, nowMs);
          } else {
            await this.markDeliveryResult(
              eventKey,
              channelKey,
              'failed',
              result.error ?? 'Channel delivery failed',
              nowMs,
            );
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await this.markDeliveryResult(eventKey, channelKey, 'failed', msg, nowMs);
        }
      }
    }

    if (nowMs - this.lastPruneAt > 6 * 3600_000) {
      this.lastPruneAt = nowMs;
      await this.db.run(`DELETE FROM push_deliveries WHERE sent_at < ?`, [
        nowMs - DELIVERY_RETENTION_MS,
      ]);
    }

    return {
      nowMs,
      matchedEvents: events.length,
      webPushSent,
      channelSent,
      skippedDuplicates,
    };
  }

  private async tryClaimDelivery(
    eventKey: string,
    channelKey: string,
    triggerAt: number,
    nowMs: number,
  ): Promise<boolean> {
    const inserted = await this.db.batch([
      {
        sql: `INSERT OR IGNORE INTO push_deliveries
              (event_key, channel_key, trigger_at, status, sent_at, error_msg)
              VALUES (?, ?, ?, 'pending', ?, NULL)`,
        params: [eventKey, channelKey, triggerAt, nowMs],
      },
    ]);
    if ((inserted[0]?.changes ?? 0) === 1) {
      return true;
    }

    // 回收进程异常退出遗留的 pending 或冷却期后的 failed 记录（仅在补偿窗口内重试）
    const reclaimCutoff = nowMs - this.retryCooldownMs;
    const reclaimed = await this.db.batch([
      {
        sql: `UPDATE push_deliveries
              SET status = 'pending', sent_at = ?, error_msg = NULL
              WHERE event_key = ? AND channel_key = ?
                AND status IN ('pending', 'failed')
                AND sent_at <= ?`,
        params: [nowMs, eventKey, channelKey, reclaimCutoff],
      },
    ]);
    return (reclaimed[0]?.changes ?? 0) === 1;
  }

  private async markDeliveryResult(
    eventKey: string,
    channelKey: string,
    status: 'sent' | 'failed',
    errorMsg: string | null,
    nowMs: number,
  ): Promise<void> {
    await this.db.run(
      `UPDATE push_deliveries SET status = ?, sent_at = ?, error_msg = ?
       WHERE event_key = ? AND channel_key = ?`,
      [status, nowMs, errorMsg ? errorMsg.slice(0, 300) : null, eventKey, channelKey],
    );
  }
}
