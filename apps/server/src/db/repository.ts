import type { HolidayYearSchedule } from '@kedado/holiday-data';
import { getBuiltinHolidayYear } from '@kedado/holiday-data';
import {
  SYNC_SCHEMA_VERSION,
  addDays,
  buildMonthCalendarSnapshot,
  computeCompleteDailyTask,
  computeUncompleteDailyTask,
  evaluateDailyTaskState,
  evaluateSpecialDay,
  expandReminderEvents,
  getLogicalToday,
  nextDailyRepeatDate,
  resolveInitialDailyDueDate,
  type CalendarMonthSnapshot,
  type CreateDailyTaskInput,
  type CreateSpecialDayInput,
  type CreateTodoInput,
  type DailyRepeatType,
  type DailyTask,
  type DailyTaskLog,
  type DailyTaskPresentation,
  type ReminderRule,
  type ScheduledReminderEvent,
  type SpecialDay,
  type SpecialDayEvaluation,
  type SyncPushPayload,
  type SyncResponse,
  type TodoItem,
  type UpdateDailyTaskInput,
  type UpdateSpecialDayInput,
  type UpdateTodoInput,
} from '@kedado/shared';
import type { DbAdapter, SqlParam, SqlStatement } from './adapter.js';

export interface ServerRuntimeConfig {
  defaultTzOffsetMinutes: number;
  dayRolloverHour: number;
}

interface DailyTaskRow {
  id: string;
  title: string;
  notes: string;
  due_date: string;
  repeat_type: DailyRepeatType;
  repeat_weekdays_json: string;
  repeat_month_day: number | null;
  reminder_time: string | null;
  reminders_json: string;
  is_archived: number;
  sort_order: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

interface DailyTaskLogRow {
  id: string;
  task_id: string;
  target_date: string;
  completed_at: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

interface TodoRow {
  id: string;
  title: string;
  notes: string;
  due_date: string | null;
  due_time: string | null;
  is_all_day: number;
  status: 'pending' | 'completed';
  completed_at: number | null;
  priority: 'none' | 'low' | 'medium' | 'high';
  tags_json: string;
  reminders_json: string;
  show_on_widget: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

interface SpecialDayRow {
  id: string;
  title: string;
  notes: string;
  type: 'birthday' | 'anniversary';
  calendar_type: 'solar' | 'lunar';
  origin_year: number | null;
  origin_month: number;
  origin_day: number;
  is_leap_month: number;
  leap_month_policy: 'leap_then_normal' | 'normal_only';
  enable_countdown: number;
  enable_cumulative: number;
  cumulative_include_start_day: number;
  cumulative_interval_days: number | null;
  cumulative_milestones_json: string;
  countdown_reminders_json: string;
  cumulative_reminders_json: string;
  default_reminder_time: string;
  show_on_widget: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapDailyTask(row: DailyTaskRow): DailyTask {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    dueDate: row.due_date,
    repeatType: row.repeat_type ?? 'daily',
    repeatWeekdays: parseJson<number[]>(row.repeat_weekdays_json ?? '[]', []),
    repeatMonthDay: row.repeat_month_day ?? null,
    reminderTime: row.reminder_time,
    reminders: parseJson<ReminderRule[]>(row.reminders_json, []),
    isArchived: Boolean(row.is_archived),
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

function mapDailyTaskLog(row: DailyTaskLogRow): DailyTaskLog {
  return {
    id: row.id,
    taskId: row.task_id,
    targetDate: row.target_date,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

function mapTodo(row: TodoRow): TodoItem {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    dueDate: row.due_date,
    dueTime: row.due_time,
    isAllDay: Boolean(row.is_all_day),
    status: row.status,
    completedAt: row.completed_at,
    priority: row.priority,
    tags: parseJson<string[]>(row.tags_json, []),
    reminders: parseJson<ReminderRule[]>(row.reminders_json, []),
    showOnWidget: Boolean(row.show_on_widget),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

function mapSpecialDay(row: SpecialDayRow): SpecialDay {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    type: row.type,
    calendarType: row.calendar_type,
    originYear: row.origin_year,
    originMonth: row.origin_month,
    originDay: row.origin_day,
    isLeapMonth: Boolean(row.is_leap_month),
    leapMonthPolicy: row.leap_month_policy,
    enableCountdown: Boolean(row.enable_countdown),
    enableCumulative: Boolean(row.enable_cumulative),
    cumulativeIncludeStartDay: Boolean(row.cumulative_include_start_day),
    cumulativeIntervalDays: row.cumulative_interval_days,
    cumulativeMilestones: parseJson<number[]>(row.cumulative_milestones_json, []),
    countdownReminders: parseJson<ReminderRule[]>(row.countdown_reminders_json, []),
    cumulativeReminders: parseJson<ReminderRule[]>(row.cumulative_reminders_json, []),
    defaultReminderTime: row.default_reminder_time,
    showOnWidget: Boolean(row.show_on_widget),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

function deterministicLogId(taskId: string, targetDate: string): string {
  return `${taskId}:${targetDate}`;
}

const INC_SYNC_SEQ_STMT: SqlStatement = {
  sql: `UPDATE sync_meta SET value = value + 1 WHERE key = 'seq'`,
};
const CUR_SYNC_SEQ_EXPR = `(SELECT value FROM sync_meta WHERE key = 'seq')`;

function normalizeAndValidateDailyRepeatRule(input: {
  repeatType?: DailyRepeatType;
  repeatWeekdays?: number[];
  repeatMonthDay?: number | null;
}): {
  repeatType: DailyRepeatType;
  repeatWeekdays: number[];
  repeatMonthDay: number | null;
} {
  const repeatType: DailyRepeatType = input.repeatType ?? 'daily';
  if (repeatType === 'weekly') {
    const weekdays = Array.from(
      new Set((input.repeatWeekdays ?? []).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7)),
    ).sort((a, b) => a - b);
    if (weekdays.length === 0) {
      throw new Error('Validation failed: 每周重复必须至少选择一天');
    }
    return { repeatType, repeatWeekdays: weekdays, repeatMonthDay: null };
  }
  if (repeatType === 'monthly') {
    const day = input.repeatMonthDay ?? null;
    if (day === null || !Number.isInteger(day) || day < 1 || day > 31) {
      throw new Error('Validation failed: 每月重复必须指定 1-31 日');
    }
    return { repeatType, repeatWeekdays: [], repeatMonthDay: day };
  }
  return { repeatType, repeatWeekdays: [], repeatMonthDay: null };
}

function assertValidSpecialDayCalendarDate(item: {
  calendarType: 'solar' | 'lunar';
  originYear: number | null;
  originMonth: number;
  originDay: number;
  isLeapMonth: boolean;
}): void {
  if (item.calendarType === 'lunar') {
    if (item.originDay > 30) {
      throw new Error('Lunar calendar day cannot exceed 30');
    }
    return;
  }
  if (item.isLeapMonth) {
    throw new Error('Solar calendar cannot have a leap month');
  }
  const checkYear = item.originYear ?? 2024;
  const maxDays = new Date(Date.UTC(checkYear, item.originMonth, 0)).getUTCDate();
  if (item.originDay > maxDays) {
    throw new Error(
      `Invalid solar calendar date: ${item.originYear ?? 'YYYY'}-${String(item.originMonth).padStart(2, '0')}-${String(item.originDay).padStart(2, '0')}`,
    );
  }
}

export class KedaDoRepository {
  private lastVersionTs = 0;

  constructor(
    private readonly db: DbAdapter,
    private readonly config: ServerRuntimeConfig,
  ) {}

  /** 分配单调递增版本戳（仅用于 LWW updated_at 与乐观锁，同毫秒并发绝不碰撞；不用于计算业务日期） */
  private allocVersionTs(minExclusive: number = 0): number {
    const next = Math.max(Date.now(), this.lastVersionTs + 1, minExclusive + 1);
    this.lastVersionTs = next;
    return next;
  }

  getToday(overrideToday?: string, nowMs: number = Date.now()): string {
    return (
      overrideToday ??
      getLogicalToday(nowMs, this.config.defaultTzOffsetMinutes, this.config.dayRolloverHour)
    );
  }

  private async currentSyncSeq(): Promise<number> {
    const row = await this.db.get<{ value: number }>(
      `SELECT value FROM sync_meta WHERE key = 'seq'`,
    );
    return row?.value ?? 0;
  }

  // ==================== Daily Tasks ====================

  async listDailyTasks(options?: {
    includeArchived?: boolean;
    today?: string;
  }): Promise<DailyTaskPresentation[]> {
    const today = this.getToday(options?.today);
    const whereClause = options?.includeArchived
      ? 'deleted_at IS NULL'
      : 'deleted_at IS NULL AND is_archived = 0';
    const [rows, todayLogs, holidayOverrides] = await Promise.all([
      this.db.all<DailyTaskRow>(
        `SELECT * FROM daily_tasks WHERE ${whereClause} ORDER BY sort_order ASC, created_at ASC`,
      ),
      this.db.all<{ task_id: string }>(
        `SELECT task_id FROM daily_task_logs WHERE target_date = ? AND deleted_at IS NULL`,
        [today],
      ),
      this.getHolidayOverrides(),
    ]);
    const completedTodaySet = new Set(todayLogs.map((l) => l.task_id));
    return rows.map((r) =>
      evaluateDailyTaskState(mapDailyTask(r), today, {
        completedTodayLog: completedTodaySet.has(r.id),
        holidayOverrides,
      }),
    );
  }

  async getDailyTask(id: string): Promise<DailyTask | null> {
    const row = await this.db.get<DailyTaskRow>(
      `SELECT * FROM daily_tasks WHERE id = ? AND deleted_at IS NULL`,
      [id],
    );
    return row ? mapDailyTask(row) : null;
  }

  async createDailyTask(input: CreateDailyTaskInput, todayOverride?: string): Promise<DailyTask> {
    const now = Date.now();
    const id = input.id ?? globalThis.crypto.randomUUID();
    const normalizedRule = normalizeAndValidateDailyRepeatRule({
      repeatType: input.repeatType,
      repeatWeekdays: input.repeatWeekdays,
      repeatMonthDay: input.repeatMonthDay,
    });
    const holidayOverrides = await this.getHolidayOverrides();
    const dueDate =
      input.dueDate ??
      resolveInitialDailyDueDate(
        this.getToday(todayOverride, now),
        normalizedRule,
        holidayOverrides,
      );

    await this.db.batch([
      INC_SYNC_SEQ_STMT,
      {
        sql: `INSERT INTO daily_tasks (
          id, title, notes, due_date, repeat_type, repeat_weekdays_json, repeat_month_day,
          reminder_time, reminders_json,
          is_archived, sort_order, created_at, updated_at, deleted_at, sync_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, ${CUR_SYNC_SEQ_EXPR})`,
        params: [
          id,
          input.title,
          input.notes ?? '',
          dueDate,
          normalizedRule.repeatType,
          JSON.stringify(normalizedRule.repeatWeekdays),
          normalizedRule.repeatMonthDay,
          input.reminderTime ?? null,
          JSON.stringify(input.reminders ?? []),
          input.sortOrder ?? 0,
          now,
          now,
        ],
      },
    ]);

    const created = await this.getDailyTask(id);
    if (!created) throw new Error('Failed to create daily task');
    return created;
  }

  async updateDailyTask(id: string, patch: UpdateDailyTaskInput): Promise<DailyTask | null> {
    const touchesRepeat =
      patch.repeatType !== undefined ||
      patch.repeatWeekdays !== undefined ||
      patch.repeatMonthDay !== undefined;

    if (touchesRepeat) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const existing = await this.getDailyTask(id);
        if (!existing) return null;

        const mergedRule = normalizeAndValidateDailyRepeatRule({
          repeatType: patch.repeatType ?? existing.repeatType,
          repeatWeekdays:
            patch.repeatWeekdays !== undefined ? patch.repeatWeekdays : existing.repeatWeekdays,
          repeatMonthDay:
            patch.repeatMonthDay !== undefined ? patch.repeatMonthDay : existing.repeatMonthDay,
        });

        const setClauses: string[] = [];
        const params: SqlParam[] = [];
        if (patch.title !== undefined) {
          setClauses.push('title = ?');
          params.push(patch.title);
        }
        if (patch.notes !== undefined) {
          setClauses.push('notes = ?');
          params.push(patch.notes);
        }

        const ruleChanged =
          existing.repeatType !== mergedRule.repeatType ||
          JSON.stringify(existing.repeatWeekdays) !== JSON.stringify(mergedRule.repeatWeekdays) ||
          existing.repeatMonthDay !== mergedRule.repeatMonthDay;

        if (patch.dueDate !== undefined) {
          setClauses.push('due_date = ?');
          params.push(patch.dueDate);
        } else if (ruleChanged) {
          const today = this.getToday();
          if (existing.dueDate >= today) {
            const [holidayOverrides, todayLog] = await Promise.all([
              this.getHolidayOverrides(),
              this.db.get<{ id: string }>(
                `SELECT id FROM daily_task_logs
                 WHERE task_id = ? AND target_date = ? AND deleted_at IS NULL
                 LIMIT 1`,
                [id, today],
              ),
            ]);
            const recomputedDue = todayLog
              ? nextDailyRepeatDate(today, mergedRule, holidayOverrides)
              : resolveInitialDailyDueDate(today, mergedRule, holidayOverrides);
            setClauses.push('due_date = ?');
            params.push(recomputedDue);
          }
        }

        setClauses.push('repeat_type = ?');
        params.push(mergedRule.repeatType);
        setClauses.push('repeat_weekdays_json = ?');
        params.push(JSON.stringify(mergedRule.repeatWeekdays));
        setClauses.push('repeat_month_day = ?');
        params.push(mergedRule.repeatMonthDay);

        if (patch.reminderTime !== undefined) {
          setClauses.push('reminder_time = ?');
          params.push(patch.reminderTime);
        }
        if (patch.reminders !== undefined) {
          setClauses.push('reminders_json = ?');
          params.push(JSON.stringify(patch.reminders));
        }
        if (patch.isArchived !== undefined) {
          setClauses.push('is_archived = ?');
          params.push(patch.isArchived ? 1 : 0);
        }
        if (patch.sortOrder !== undefined) {
          setClauses.push('sort_order = ?');
          params.push(patch.sortOrder);
        }

        const versionNow = this.allocVersionTs(existing.updatedAt);
        setClauses.push('updated_at = ?');
        params.push(versionNow);
        setClauses.push(`sync_seq = ${CUR_SYNC_SEQ_EXPR}`);
        params.push(id, existing.updatedAt);

        const res = await this.db.batch([
          INC_SYNC_SEQ_STMT,
          {
            sql: `UPDATE daily_tasks SET ${setClauses.join(', ')}
                  WHERE id = ? AND deleted_at IS NULL AND updated_at = ?`,
            params,
          },
        ]);
        if ((res[1]?.changes ?? 0) > 0) {
          return this.getDailyTask(id);
        }
      }
      throw new Error(`Conflict: daily task ${id} was modified concurrently`);
    }

    const setClauses: string[] = [];
    const params: (string | number | null)[] = [];

    if (patch.title !== undefined) {
      setClauses.push('title = ?');
      params.push(patch.title);
    }
    if (patch.notes !== undefined) {
      setClauses.push('notes = ?');
      params.push(patch.notes);
    }
    if (patch.dueDate !== undefined) {
      setClauses.push('due_date = ?');
      params.push(patch.dueDate);
    }
    if (patch.reminderTime !== undefined) {
      setClauses.push('reminder_time = ?');
      params.push(patch.reminderTime);
    }
    if (patch.reminders !== undefined) {
      setClauses.push('reminders_json = ?');
      params.push(JSON.stringify(patch.reminders));
    }
    if (patch.isArchived !== undefined) {
      setClauses.push('is_archived = ?');
      params.push(patch.isArchived ? 1 : 0);
    }
    if (patch.sortOrder !== undefined) {
      setClauses.push('sort_order = ?');
      params.push(patch.sortOrder);
    }

    if (setClauses.length === 0) {
      return this.getDailyTask(id);
    }

    const now = Date.now();
    setClauses.push('updated_at = MAX(?, updated_at + 1)');
    params.push(now);
    setClauses.push(`sync_seq = ${CUR_SYNC_SEQ_EXPR}`);
    params.push(id);

    await this.db.batch([
      INC_SYNC_SEQ_STMT,
      {
        sql: `UPDATE daily_tasks SET ${setClauses.join(', ')} WHERE id = ? AND deleted_at IS NULL`,
        params,
      },
    ]);
    return this.getDailyTask(id);
  }

  async deleteDailyTask(id: string): Promise<boolean> {
    const existing = await this.getDailyTask(id);
    if (!existing) return false;
    const now = Date.now();
    await this.db.batch([
      INC_SYNC_SEQ_STMT,
      {
        sql: `UPDATE daily_tasks
              SET deleted_at = MAX(?, updated_at + 1),
                  updated_at = MAX(?, updated_at + 1),
                  sync_seq = ${CUR_SYNC_SEQ_EXPR}
              WHERE id = ? AND deleted_at IS NULL`,
        params: [now, now, id],
      },
    ]);
    return true;
  }

  async completeDailyTask(
    id: string,
    todayOverride?: string,
  ): Promise<{
    task: DailyTaskPresentation;
    log: DailyTaskLog;
    wasOverdue: boolean;
    refreshedToToday: boolean;
  }> {
    // 基于数据库实际受影响行数（batchResults[1].changes）+ 事务内 SQLite changes() 门控：
    // 1. 若事务前并发修改导致条件 UPDATE 影响 0 行，changes() = 0，日志不写入并自动重试；
    // 2. 若条件 UPDATE 影响 1 行，说明本次流转已原子提交，直接返回结果绝不回读重试，杜绝一次勾选重复完成。
    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = await this.getDailyTask(id);
      if (!existing) throw new Error(`Daily task not found: ${id}`);

      const realNow = Date.now();
      const today = this.getToday(todayOverride, realNow);
      const holidayOverrides = await this.getHolidayOverrides();
      const transition = computeCompleteDailyTask(existing, today, { holidayOverrides });
      const logId = deterministicLogId(id, transition.completedTargetDate);

      // 同时读取目标日期已有日志（含墓碑），确保新版本严格高于父任务与旧墓碑，杜绝日志版本倒退
      const existingLog = await this.db.get<{ id: string; updated_at: number }>(
        `SELECT id, updated_at FROM daily_task_logs
         WHERE task_id = ? AND target_date = ?
         LIMIT 1`,
        [id, transition.completedTargetDate],
      );
      const versionNow = this.allocVersionTs(
        Math.max(existing.updatedAt, existingLog?.updated_at ?? 0),
      );

      const taskUpdateSql = existingLog
        ? `UPDATE daily_tasks
           SET due_date = ?, updated_at = ?, sync_seq = ${CUR_SYNC_SEQ_EXPR}
           WHERE id = ? AND deleted_at IS NULL AND updated_at = ?
             AND EXISTS (
               SELECT 1 FROM daily_task_logs
               WHERE id = ? AND updated_at = ?
             )`
        : `UPDATE daily_tasks
           SET due_date = ?, updated_at = ?, sync_seq = ${CUR_SYNC_SEQ_EXPR}
           WHERE id = ? AND deleted_at IS NULL AND updated_at = ?
             AND NOT EXISTS (
               SELECT 1 FROM daily_task_logs
               WHERE task_id = ? AND target_date = ?
             )`;

      const taskUpdateParams: SqlParam[] = existingLog
        ? [
            transition.nextDueDate,
            versionNow,
            id,
            existing.updatedAt,
            existingLog.id,
            existingLog.updated_at,
          ]
        : [
            transition.nextDueDate,
            versionNow,
            id,
            existing.updatedAt,
            id,
            transition.completedTargetDate,
          ];

      const batchResults = await this.db.batch([
        INC_SYNC_SEQ_STMT,
        {
          sql: taskUpdateSql,
          params: taskUpdateParams,
        },
        {
          sql: `INSERT INTO daily_task_logs (
            id, task_id, target_date, completed_at, created_at, updated_at, deleted_at, sync_seq
          )
          SELECT ?, ?, ?, ?, ?, ?, NULL, ${CUR_SYNC_SEQ_EXPR}
          FROM (SELECT 1)
          WHERE changes() > 0
          ON CONFLICT(task_id, target_date) DO UPDATE SET
            completed_at = excluded.completed_at,
            updated_at = excluded.updated_at,
            deleted_at = NULL,
            sync_seq = excluded.sync_seq`,
          params: [
            logId,
            id,
            transition.completedTargetDate,
            realNow,
            realNow,
            versionNow,
          ],
        },
      ]);

      if ((batchResults[1]?.changes ?? 0) > 0) {
        const committedTask: DailyTask = {
          ...existing,
          dueDate: transition.nextDueDate,
          updatedAt: versionNow,
        };
        const log: DailyTaskLog = {
          id: logId,
          taskId: id,
          targetDate: transition.completedTargetDate,
          completedAt: realNow,
          createdAt: realNow,
          updatedAt: versionNow,
          deletedAt: null,
        };
        return {
          task: evaluateDailyTaskState(committedTask, today, {
            completedTodayLog: transition.completedTargetDate === today,
            holidayOverrides,
          }),
          log,
          wasOverdue: transition.wasOverdue,
          refreshedToToday: transition.refreshedToToday,
        };
      }
    }
    throw new Error(`Conflict: daily task ${id} was modified concurrently`);
  }

  async uncompleteDailyTask(
    id: string,
    todayOverride?: string,
  ): Promise<{ task: DailyTaskPresentation; revertedTargetDate: string }> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = await this.getDailyTask(id);
      if (!existing) throw new Error(`Daily task not found: ${id}`);

      const realNow = Date.now();
      const today = this.getToday(todayOverride, realNow);

      const latestLog = await this.db.get<DailyTaskLogRow>(
        `SELECT * FROM daily_task_logs
         WHERE task_id = ? AND deleted_at IS NULL
         ORDER BY completed_at DESC, updated_at DESC, target_date DESC LIMIT 1`,
        [id],
      );

      const versionNow = this.allocVersionTs(
        Math.max(existing.updatedAt, latestLog?.updated_at ?? 0),
      );
      const completedBusinessDay = latestLog
        ? getLogicalToday(
            latestLog.completed_at,
            this.config.defaultTzOffsetMinutes,
            this.config.dayRolloverHour,
          )
        : null;

      const holidayOverrides = await this.getHolidayOverrides();
      const revert = computeUncompleteDailyTask(
        existing,
        today,
        latestLog?.target_date ?? null,
        completedBusinessDay,
        { holidayOverrides },
      );

      const taskUpdateSql = latestLog
        ? `UPDATE daily_tasks
           SET due_date = ?, updated_at = ?, sync_seq = ${CUR_SYNC_SEQ_EXPR}
           WHERE id = ? AND deleted_at IS NULL AND updated_at = ?
             AND EXISTS (
               SELECT 1 FROM daily_task_logs
               WHERE id = ? AND deleted_at IS NULL AND updated_at = ?
             )`
        : `UPDATE daily_tasks
           SET due_date = ?, updated_at = ?, sync_seq = ${CUR_SYNC_SEQ_EXPR}
           WHERE id = ? AND deleted_at IS NULL AND updated_at = ?`;

      const taskUpdateParams: SqlParam[] = latestLog
        ? [
            revert.restoredDueDate,
            versionNow,
            id,
            existing.updatedAt,
            latestLog.id,
            latestLog.updated_at,
          ]
        : [revert.restoredDueDate, versionNow, id, existing.updatedAt];

      const batchResults = await this.db.batch([
        INC_SYNC_SEQ_STMT,
        {
          sql: taskUpdateSql,
          params: taskUpdateParams,
        },
        {
          sql: `UPDATE daily_task_logs
                SET deleted_at = ?, updated_at = ?, sync_seq = ${CUR_SYNC_SEQ_EXPR}
                WHERE task_id = ? AND target_date = ? AND deleted_at IS NULL
                  AND changes() > 0`,
          params: [versionNow, versionNow, id, revert.revertedTargetDate],
        },
      ]);

      if ((batchResults[1]?.changes ?? 0) > 0) {
        const committedTask: DailyTask = {
          ...existing,
          dueDate: revert.restoredDueDate,
          updatedAt: versionNow,
        };
        return {
          task: evaluateDailyTaskState(committedTask, today, {
            completedTodayLog: false,
            holidayOverrides,
          }),
          revertedTargetDate: revert.revertedTargetDate,
        };
      }
    }
    throw new Error(`Conflict: daily task ${id} was modified concurrently`);
  }

  async listDailyTaskLogs(taskId: string, limit: number = 30): Promise<DailyTaskLog[]> {
    const rows = await this.db.all<DailyTaskLogRow>(
      `SELECT * FROM daily_task_logs
       WHERE task_id = ? AND deleted_at IS NULL
       ORDER BY target_date DESC LIMIT ?`,
      [taskId, limit],
    );
    return rows.map(mapDailyTaskLog);
  }

  // ==================== Todos ====================

  async listTodos(filters?: {
    status?: 'pending' | 'completed' | 'all';
    fromDate?: string;
    toDate?: string;
  }): Promise<TodoItem[]> {
    const clauses: string[] = ['deleted_at IS NULL'];
    const params: (string | number | null)[] = [];

    if (filters?.status && filters.status !== 'all') {
      clauses.push('status = ?');
      params.push(filters.status);
    }
    if (filters?.fromDate) {
      clauses.push('due_date >= ?');
      params.push(filters.fromDate);
    }
    if (filters?.toDate) {
      clauses.push('due_date <= ?');
      params.push(filters.toDate);
    }

    const rows = await this.db.all<TodoRow>(
      `SELECT * FROM todos WHERE ${clauses.join(' AND ')}
       ORDER BY CASE WHEN due_date IS NULL THEN 1 ELSE 0 END ASC, due_date ASC, due_time ASC, created_at ASC`,
      params,
    );
    return rows.map(mapTodo);
  }

  async getTodo(id: string): Promise<TodoItem | null> {
    const row = await this.db.get<TodoRow>(
      `SELECT * FROM todos WHERE id = ? AND deleted_at IS NULL`,
      [id],
    );
    return row ? mapTodo(row) : null;
  }

  async createTodo(input: CreateTodoInput): Promise<TodoItem> {
    const now = Date.now();
    const id = input.id ?? globalThis.crypto.randomUUID();
    const isAllDay = input.isAllDay ?? !input.dueTime;

    await this.db.batch([
      INC_SYNC_SEQ_STMT,
      {
        sql: `INSERT INTO todos (
          id, title, notes, due_date, due_time, is_all_day, status, completed_at,
          priority, tags_json, reminders_json, show_on_widget, created_at, updated_at, deleted_at, sync_seq
        ) VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, ?, ?, ?, ?, NULL, ${CUR_SYNC_SEQ_EXPR})`,
        params: [
          id,
          input.title,
          input.notes ?? '',
          input.dueDate ?? null,
          input.dueTime ?? null,
          isAllDay ? 1 : 0,
          input.priority ?? 'none',
          JSON.stringify(input.tags ?? []),
          JSON.stringify(input.reminders ?? []),
          input.showOnWidget === false ? 0 : 1,
          now,
          now,
        ],
      },
    ]);

    const created = await this.getTodo(id);
    if (!created) throw new Error('Failed to create todo');
    return created;
  }

  async updateTodo(id: string, patch: UpdateTodoInput): Promise<TodoItem | null> {
    const setClauses: string[] = [];
    const params: (string | number | null)[] = [];
    const now = Date.now();

    if (patch.title !== undefined) {
      setClauses.push('title = ?');
      params.push(patch.title);
    }
    if (patch.notes !== undefined) {
      setClauses.push('notes = ?');
      params.push(patch.notes);
    }
    if (patch.dueDate !== undefined) {
      setClauses.push('due_date = ?');
      params.push(patch.dueDate);
    }
    if (patch.dueTime !== undefined) {
      setClauses.push('due_time = ?');
      params.push(patch.dueTime);
      if (patch.isAllDay === undefined) {
        setClauses.push('is_all_day = ?');
        params.push(patch.dueTime ? 0 : 1);
      }
    }
    if (patch.isAllDay !== undefined) {
      setClauses.push('is_all_day = ?');
      params.push(patch.isAllDay ? 1 : 0);
    }
    if (patch.status !== undefined) {
      setClauses.push('status = ?');
      params.push(patch.status);
      if (patch.status === 'completed') {
        setClauses.push(
          `completed_at = CASE WHEN status != 'completed' THEN MAX(?, updated_at + 1) ELSE completed_at END`,
        );
        params.push(now);
      } else {
        setClauses.push('completed_at = NULL');
      }
    }
    if (patch.priority !== undefined) {
      setClauses.push('priority = ?');
      params.push(patch.priority);
    }
    if (patch.tags !== undefined) {
      setClauses.push('tags_json = ?');
      params.push(JSON.stringify(patch.tags));
    }
    if (patch.reminders !== undefined) {
      setClauses.push('reminders_json = ?');
      params.push(JSON.stringify(patch.reminders));
    }
    if (patch.showOnWidget !== undefined) {
      setClauses.push('show_on_widget = ?');
      params.push(patch.showOnWidget ? 1 : 0);
    }

    if (setClauses.length === 0) {
      return this.getTodo(id);
    }

    setClauses.push('updated_at = MAX(?, updated_at + 1)');
    params.push(now);
    setClauses.push(`sync_seq = ${CUR_SYNC_SEQ_EXPR}`);
    params.push(id);

    await this.db.batch([
      INC_SYNC_SEQ_STMT,
      {
        sql: `UPDATE todos SET ${setClauses.join(', ')} WHERE id = ? AND deleted_at IS NULL`,
        params,
      },
    ]);
    return this.getTodo(id);
  }

  async toggleTodo(id: string): Promise<TodoItem | null> {
    const now = Date.now();
    await this.db.batch([
      INC_SYNC_SEQ_STMT,
      {
        sql: `UPDATE todos
              SET status = CASE WHEN status = 'completed' THEN 'pending' ELSE 'completed' END,
                  completed_at = CASE WHEN status = 'completed' THEN NULL ELSE MAX(?, updated_at + 1) END,
                  updated_at = MAX(?, updated_at + 1),
                  sync_seq = ${CUR_SYNC_SEQ_EXPR}
              WHERE id = ? AND deleted_at IS NULL`,
        params: [now, now, id],
      },
    ]);
    return this.getTodo(id);
  }

  async deleteTodo(id: string): Promise<boolean> {
    const existing = await this.getTodo(id);
    if (!existing) return false;
    const now = Date.now();
    await this.db.batch([
      INC_SYNC_SEQ_STMT,
      {
        sql: `UPDATE todos
              SET deleted_at = MAX(?, updated_at + 1),
                  updated_at = MAX(?, updated_at + 1),
                  sync_seq = ${CUR_SYNC_SEQ_EXPR}
              WHERE id = ? AND deleted_at IS NULL`,
        params: [now, now, id],
      },
    ]);
    return true;
  }

  // ==================== Special Days (Birthdays & Anniversaries) ====================

  async listSpecialDays(options?: {
    type?: 'birthday' | 'anniversary' | 'all';
    today?: string;
  }): Promise<SpecialDayEvaluation[]> {
    const today = this.getToday(options?.today);
    const clauses: string[] = ['deleted_at IS NULL'];
    const params: (string | number | null)[] = [];
    if (options?.type && options.type !== 'all') {
      clauses.push('type = ?');
      params.push(options.type);
    }

    const rows = await this.db.all<SpecialDayRow>(
      `SELECT * FROM special_days WHERE ${clauses.join(' AND ')} ORDER BY created_at ASC`,
      params,
    );
    return rows.map((r) => evaluateSpecialDay(mapSpecialDay(r), today));
  }

  async getSpecialDay(id: string): Promise<SpecialDay | null> {
    const row = await this.db.get<SpecialDayRow>(
      `SELECT * FROM special_days WHERE id = ? AND deleted_at IS NULL`,
      [id],
    );
    return row ? mapSpecialDay(row) : null;
  }

  async createSpecialDay(input: CreateSpecialDayInput): Promise<SpecialDay> {
    const now = Date.now();
    const id = input.id ?? globalThis.crypto.randomUUID();

    await this.db.batch([
      INC_SYNC_SEQ_STMT,
      {
        sql: `INSERT INTO special_days (
          id, title, notes, type, calendar_type, origin_year, origin_month, origin_day,
          is_leap_month, leap_month_policy, enable_countdown, enable_cumulative,
          cumulative_include_start_day, cumulative_interval_days, cumulative_milestones_json,
          countdown_reminders_json, cumulative_reminders_json, default_reminder_time,
          show_on_widget, created_at, updated_at, deleted_at, sync_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ${CUR_SYNC_SEQ_EXPR})`,
        params: [
          id,
          input.title,
          input.notes ?? '',
          input.type,
          input.calendarType,
          input.originYear ?? null,
          input.originMonth,
          input.originDay,
          input.isLeapMonth ? 1 : 0,
          input.leapMonthPolicy ?? 'leap_then_normal',
          input.enableCountdown === false ? 0 : 1,
          input.enableCumulative ? 1 : 0,
          input.cumulativeIncludeStartDay ? 1 : 0,
          input.cumulativeIntervalDays ?? null,
          JSON.stringify(input.cumulativeMilestones ?? []),
          JSON.stringify(input.countdownReminders ?? []),
          JSON.stringify(input.cumulativeReminders ?? []),
          input.defaultReminderTime ?? '09:00',
          input.showOnWidget === false ? 0 : 1,
          now,
          now,
        ],
      },
    ]);

    const created = await this.getSpecialDay(id);
    if (!created) throw new Error('Failed to create special day');
    return created;
  }

  async updateSpecialDay(id: string, patch: UpdateSpecialDayInput): Promise<SpecialDay | null> {
    const touchesDate =
      patch.calendarType !== undefined ||
      patch.originYear !== undefined ||
      patch.originMonth !== undefined ||
      patch.originDay !== undefined ||
      patch.isLeapMonth !== undefined;

    const buildSetClauses = () => {
      const setClauses: string[] = [];
      const params: (string | number | null)[] = [];

      if (patch.title !== undefined) {
        setClauses.push('title = ?');
        params.push(patch.title);
      }
      if (patch.notes !== undefined) {
        setClauses.push('notes = ?');
        params.push(patch.notes);
      }
      if (patch.type !== undefined) {
        setClauses.push('type = ?');
        params.push(patch.type);
      }
      if (patch.calendarType !== undefined) {
        setClauses.push('calendar_type = ?');
        params.push(patch.calendarType);
      }
      if (patch.originYear !== undefined) {
        setClauses.push('origin_year = ?');
        params.push(patch.originYear);
      }
      if (patch.originMonth !== undefined) {
        setClauses.push('origin_month = ?');
        params.push(patch.originMonth);
      }
      if (patch.originDay !== undefined) {
        setClauses.push('origin_day = ?');
        params.push(patch.originDay);
      }
      if (patch.isLeapMonth !== undefined) {
        setClauses.push('is_leap_month = ?');
        params.push(patch.isLeapMonth ? 1 : 0);
      }
      if (patch.leapMonthPolicy !== undefined) {
        setClauses.push('leap_month_policy = ?');
        params.push(patch.leapMonthPolicy);
      }
      if (patch.enableCountdown !== undefined) {
        setClauses.push('enable_countdown = ?');
        params.push(patch.enableCountdown ? 1 : 0);
      }
      if (patch.enableCumulative !== undefined) {
        setClauses.push('enable_cumulative = ?');
        params.push(patch.enableCumulative ? 1 : 0);
      }
      if (patch.cumulativeIncludeStartDay !== undefined) {
        setClauses.push('cumulative_include_start_day = ?');
        params.push(patch.cumulativeIncludeStartDay ? 1 : 0);
      }
      if (patch.cumulativeIntervalDays !== undefined) {
        setClauses.push('cumulative_interval_days = ?');
        params.push(patch.cumulativeIntervalDays);
      }
      if (patch.cumulativeMilestones !== undefined) {
        setClauses.push('cumulative_milestones_json = ?');
        params.push(JSON.stringify(patch.cumulativeMilestones));
      }
      if (patch.countdownReminders !== undefined) {
        setClauses.push('countdown_reminders_json = ?');
        params.push(JSON.stringify(patch.countdownReminders));
      }
      if (patch.cumulativeReminders !== undefined) {
        setClauses.push('cumulative_reminders_json = ?');
        params.push(JSON.stringify(patch.cumulativeReminders));
      }
      if (patch.defaultReminderTime !== undefined) {
        setClauses.push('default_reminder_time = ?');
        params.push(patch.defaultReminderTime);
      }
      if (patch.showOnWidget !== undefined) {
        setClauses.push('show_on_widget = ?');
        params.push(patch.showOnWidget ? 1 : 0);
      }
      return { setClauses, params };
    };

    if (!touchesDate) {
      const { setClauses, params } = buildSetClauses();
      if (setClauses.length === 0) return this.getSpecialDay(id);
      const now = Date.now();
      setClauses.push('updated_at = MAX(?, updated_at + 1)');
      params.push(now);
      setClauses.push(`sync_seq = ${CUR_SYNC_SEQ_EXPR}`);
      params.push(id);
      await this.db.batch([
        INC_SYNC_SEQ_STMT,
        {
          sql: `UPDATE special_days SET ${setClauses.join(', ')} WHERE id = ? AND deleted_at IS NULL`,
          params,
        },
      ]);
      return this.getSpecialDay(id);
    }

    // 关联日期字段修改使用数据库 CAS 受影响行数确认（跨 Workers 多实例 / 多进程同样严格成立）
    for (let attempt = 0; attempt < 4; attempt++) {
      const existing = await this.getSpecialDay(id);
      if (!existing) return null;
      assertValidSpecialDayCalendarDate({
        calendarType: patch.calendarType ?? existing.calendarType,
        originYear: patch.originYear !== undefined ? patch.originYear : existing.originYear,
        originMonth: patch.originMonth ?? existing.originMonth,
        originDay: patch.originDay ?? existing.originDay,
        isLeapMonth: patch.isLeapMonth ?? existing.isLeapMonth,
      });

      const { setClauses, params } = buildSetClauses();
      if (setClauses.length === 0) return existing;

      const versionNow = this.allocVersionTs(existing.updatedAt);
      setClauses.push('updated_at = ?');
      params.push(versionNow);
      setClauses.push(`sync_seq = ${CUR_SYNC_SEQ_EXPR}`);
      params.push(id, existing.updatedAt);

      const batchResults = await this.db.batch([
        INC_SYNC_SEQ_STMT,
        {
          sql: `UPDATE special_days SET ${setClauses.join(', ')} WHERE id = ? AND deleted_at IS NULL AND updated_at = ?`,
          params,
        },
      ]);

      if ((batchResults[1]?.changes ?? 0) > 0) {
        return {
          ...existing,
          title: patch.title ?? existing.title,
          notes: patch.notes ?? existing.notes,
          type: patch.type ?? existing.type,
          calendarType: patch.calendarType ?? existing.calendarType,
          originYear: patch.originYear !== undefined ? patch.originYear : existing.originYear,
          originMonth: patch.originMonth ?? existing.originMonth,
          originDay: patch.originDay ?? existing.originDay,
          isLeapMonth: patch.isLeapMonth ?? existing.isLeapMonth,
          leapMonthPolicy: patch.leapMonthPolicy ?? existing.leapMonthPolicy,
          enableCountdown: patch.enableCountdown ?? existing.enableCountdown,
          enableCumulative: patch.enableCumulative ?? existing.enableCumulative,
          cumulativeIncludeStartDay:
            patch.cumulativeIncludeStartDay ?? existing.cumulativeIncludeStartDay,
          cumulativeIntervalDays:
            patch.cumulativeIntervalDays !== undefined
              ? patch.cumulativeIntervalDays
              : existing.cumulativeIntervalDays,
          cumulativeMilestones: patch.cumulativeMilestones ?? existing.cumulativeMilestones,
          countdownReminders: patch.countdownReminders ?? existing.countdownReminders,
          cumulativeReminders: patch.cumulativeReminders ?? existing.cumulativeReminders,
          defaultReminderTime: patch.defaultReminderTime ?? existing.defaultReminderTime,
          showOnWidget: patch.showOnWidget ?? existing.showOnWidget,
          updatedAt: versionNow,
        };
      }
    }
    throw new Error('Conflict: special day date fields were modified concurrently');
  }

  async deleteSpecialDay(id: string): Promise<boolean> {
    const existing = await this.getSpecialDay(id);
    if (!existing) return false;
    const now = Date.now();
    await this.db.batch([
      INC_SYNC_SEQ_STMT,
      {
        sql: `UPDATE special_days
              SET deleted_at = MAX(?, updated_at + 1),
                  updated_at = MAX(?, updated_at + 1),
                  sync_seq = ${CUR_SYNC_SEQ_EXPR}
              WHERE id = ? AND deleted_at IS NULL`,
        params: [now, now, id],
      },
    ]);
    return true;
  }

  // ==================== Holidays, Calendar & Dashboard ====================

  async getHolidayOverrides(): Promise<Record<number, HolidayYearSchedule>> {
    const rows = await this.db.all<{ year: number; payload_json: string }>(
      `SELECT year, payload_json FROM holiday_overrides`,
    );
    const map: Record<number, HolidayYearSchedule> = {};
    for (const row of rows) {
      const parsed = parseJson<HolidayYearSchedule | null>(row.payload_json, null);
      if (parsed) map[row.year] = parsed;
    }
    return map;
  }

  async getHolidaySchedule(year: number): Promise<HolidayYearSchedule | null> {
    const row = await this.db.get<{ payload_json: string }>(
      `SELECT payload_json FROM holiday_overrides WHERE year = ?`,
      [year],
    );
    if (row) {
      const parsed = parseJson<HolidayYearSchedule | null>(row.payload_json, null);
      if (parsed) return parsed;
    }
    return getBuiltinHolidayYear(year);
  }

  async upsertHolidaySchedule(schedule: HolidayYearSchedule): Promise<HolidayYearSchedule> {
    const now = Date.now();
    await this.db.run(
      `INSERT INTO holiday_overrides (year, payload_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(year) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
      [schedule.year, JSON.stringify(schedule), now],
    );
    return schedule;
  }

  async getMonthCalendar(
    year: number,
    month: number,
    options?: { today?: string; weekStartsOn?: 'monday' | 'sunday' },
  ): Promise<CalendarMonthSnapshot> {
    const today = this.getToday(options?.today);
    const [todos, specialDayRows, holidayOverrides] = await Promise.all([
      this.listTodos({ status: 'all' }),
      this.db.all<SpecialDayRow>(`SELECT * FROM special_days WHERE deleted_at IS NULL`),
      this.getHolidayOverrides(),
    ]);

    return buildMonthCalendarSnapshot({
      year,
      month,
      today,
      todos,
      specialDays: specialDayRows.map(mapSpecialDay),
      weekStartsOn: options?.weekStartsOn ?? 'monday',
      holidayOverrides,
    });
  }

  async getTodayDashboard(todayOverride?: string): Promise<{
    today: string;
    dailyTasks: {
      overdue: DailyTaskPresentation[];
      dueToday: DailyTaskPresentation[];
      completedToday: DailyTaskPresentation[];
    };
    todos: {
      overdue: TodoItem[];
      dueToday: TodoItem[];
      upcoming7Days: TodoItem[];
      inbox: TodoItem[];
    };
    upcomingSpecialDays: SpecialDayEvaluation[];
  }> {
    const today = this.getToday(todayOverride);
    const [dailyAll, pendingTodos, specialAll] = await Promise.all([
      this.listDailyTasks({ today }),
      this.listTodos({ status: 'pending' }),
      this.listSpecialDays({ today }),
    ]);

    const overdueTodos: TodoItem[] = [];
    const dueTodayTodos: TodoItem[] = [];
    const upcoming7DaysTodos: TodoItem[] = [];
    const inboxTodos: TodoItem[] = [];
    const sevenDaysLater = addDays(today, 7);

    for (const todo of pendingTodos) {
      if (!todo.dueDate) {
        inboxTodos.push(todo);
      } else if (todo.dueDate < today) {
        overdueTodos.push(todo);
      } else if (todo.dueDate === today) {
        dueTodayTodos.push(todo);
      } else if (todo.dueDate <= sevenDaysLater) {
        upcoming7DaysTodos.push(todo);
      }
    }

    const upcomingSpecialDays = specialAll
      .filter((s) => {
        const countdownNear = s.countdown !== null && s.countdown.daysRemaining <= 30;
        const milestoneNear =
          s.cumulative?.nextMilestone !== null &&
          s.cumulative?.nextMilestone !== undefined &&
          s.cumulative.nextMilestone.daysRemaining <= 30;
        return countdownNear || milestoneNear;
      })
      .sort((a, b) => {
        const aDays = Math.min(
          a.countdown?.daysRemaining ?? 99999,
          a.cumulative?.nextMilestone?.daysRemaining ?? 99999,
        );
        const bDays = Math.min(
          b.countdown?.daysRemaining ?? 99999,
          b.cumulative?.nextMilestone?.daysRemaining ?? 99999,
        );
        return aDays - bDays;
      });

    return {
      today,
      dailyTasks: {
        overdue: dailyAll.filter((d) => d.state === 'overdue'),
        dueToday: dailyAll.filter((d) => d.state === 'due_today'),
        completedToday: dailyAll.filter((d) => d.state === 'completed_today'),
      },
      todos: {
        overdue: overdueTodos,
        dueToday: dueTodayTodos,
        upcoming7Days: upcoming7DaysTodos,
        inbox: inboxTodos,
      },
      upcomingSpecialDays,
    };
  }

  async listUpcomingReminders(options?: {
    today?: string;
    horizonDays?: number;
    nowMs?: number;
    windowStartMs?: number;
    windowEndMs?: number;
  }): Promise<ScheduledReminderEvent[]> {
    const nowMs = options?.nowMs ?? Date.now();
    const horizonDays = options?.horizonDays ?? 30;
    const today = this.getToday(options?.today, nowMs);

    const [dailyRows, todoRows, specialRows, holidayOverrides] = await Promise.all([
      this.db.all<DailyTaskRow>(`SELECT * FROM daily_tasks WHERE deleted_at IS NULL`),
      this.db.all<TodoRow>(`SELECT * FROM todos WHERE deleted_at IS NULL`),
      this.db.all<SpecialDayRow>(`SELECT * FROM special_days WHERE deleted_at IS NULL`),
      this.getHolidayOverrides(),
    ]);

    return expandReminderEvents({
      dailyTasks: dailyRows.map(mapDailyTask),
      todos: todoRows.map(mapTodo),
      specialDays: specialRows.map(mapSpecialDay),
      today,
      windowStartMs: options?.windowStartMs ?? nowMs,
      windowEndMs: options?.windowEndMs ?? nowMs + horizonDays * 86_400_000,
      tzOffsetMinutes: this.config.defaultTzOffsetMinutes,
      horizonDays,
      holidayOverrides,
    });
  }

  // ==================== Atomic Incremental Sync (Monotonic sync_seq + Conditional LWW) ====================

  async sync(payload: SyncPushPayload): Promise<SyncResponse> {
    const serverTime = Date.now();
    const totalIncoming =
      payload.changes.dailyTasks.length +
      payload.changes.dailyTaskLogs.length +
      payload.changes.todos.length +
      payload.changes.specialDays.length;

    // 推送 dailyTaskLogs 时同时将关联 taskId 加入回显列表，确保跨页推送被拒日志时客户端必然拿到权威父任务并清理矛盾日志
    const pushedDailyIds = Array.from(
      new Set([
        ...payload.changes.dailyTasks.map((x) => x.id),
        ...payload.changes.dailyTaskLogs.map((x) => x.taskId),
      ]),
    );
    const pushedLogIds = Array.from(
      new Set(payload.changes.dailyTaskLogs.map((x) => deterministicLogId(x.taskId, x.targetDate))),
    );
    const pushedTodoIds = Array.from(new Set(payload.changes.todos.map((x) => x.id)));
    const pushedSpecialIds = Array.from(new Set(payload.changes.specialDays.map((x) => x.id)));

    if (totalIncoming > 0) {
      const statements: SqlStatement[] = [];

      // 1. daily_tasks：原子条件 LWW（sync_seq 在同一 batch 事务内原子自增并赋值，杜绝游标空洞）
      for (const item of payload.changes.dailyTasks) {
        statements.push({
          sql: `INSERT INTO daily_tasks (
            id, title, notes, due_date, repeat_type, repeat_weekdays_json, repeat_month_day,
            reminder_time, reminders_json,
            is_archived, sort_order, created_at, updated_at, deleted_at, sync_seq
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${CUR_SYNC_SEQ_EXPR})
          ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            notes = excluded.notes,
            due_date = excluded.due_date,
            repeat_type = excluded.repeat_type,
            repeat_weekdays_json = excluded.repeat_weekdays_json,
            repeat_month_day = excluded.repeat_month_day,
            reminder_time = excluded.reminder_time,
            reminders_json = excluded.reminders_json,
            is_archived = excluded.is_archived,
            sort_order = excluded.sort_order,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at,
            sync_seq = excluded.sync_seq
          WHERE excluded.updated_at > daily_tasks.updated_at
             OR (excluded.updated_at = daily_tasks.updated_at AND excluded.deleted_at IS NOT NULL AND daily_tasks.deleted_at IS NULL)`,
          params: [
            item.id,
            item.title,
            item.notes,
            item.dueDate,
            item.repeatType ?? 'daily',
            JSON.stringify(item.repeatWeekdays ?? []),
            item.repeatMonthDay ?? null,
            item.reminderTime,
            JSON.stringify(item.reminders),
            item.isArchived ? 1 : 0,
            item.sortOrder,
            item.createdAt,
            item.updatedAt,
            item.deletedAt,
          ],
        });
      }

      // 2. daily_task_logs：确定性合并 + 防止旧/同版本任务被拒时接受分裂的完成日志（使用 >= 拦截同时间戳冲突）
      for (const log of payload.changes.dailyTaskLogs) {
        const canonicalId = deterministicLogId(log.taskId, log.targetDate);
        statements.push({
          sql: `INSERT INTO daily_task_logs (
            id, task_id, target_date, completed_at, created_at, updated_at, deleted_at, sync_seq
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ${CUR_SYNC_SEQ_EXPR}
          FROM (SELECT 1)
          WHERE NOT EXISTS (
            SELECT 1 FROM daily_tasks dt
            WHERE dt.id = ? AND dt.updated_at >= ? AND dt.due_date <= ? AND ? IS NULL
          )
          ON CONFLICT(task_id, target_date) DO UPDATE SET
            completed_at = excluded.completed_at,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at,
            sync_seq = excluded.sync_seq
          WHERE excluded.updated_at > daily_task_logs.updated_at
             OR (excluded.updated_at = daily_task_logs.updated_at AND excluded.deleted_at IS NOT NULL AND daily_task_logs.deleted_at IS NULL)`,
          params: [
            canonicalId,
            log.taskId,
            log.targetDate,
            log.completedAt,
            log.createdAt,
            log.updatedAt,
            log.deletedAt,
            log.taskId,
            log.updatedAt,
            log.targetDate,
            log.deletedAt,
          ],
        });
      }

      // 3. todos：原子条件 LWW
      for (const todo of payload.changes.todos) {
        statements.push({
          sql: `INSERT INTO todos (
            id, title, notes, due_date, due_time, is_all_day, status, completed_at,
            priority, tags_json, reminders_json, show_on_widget, created_at, updated_at, deleted_at, sync_seq
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${CUR_SYNC_SEQ_EXPR})
          ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            notes = excluded.notes,
            due_date = excluded.due_date,
            due_time = excluded.due_time,
            is_all_day = excluded.is_all_day,
            status = excluded.status,
            completed_at = excluded.completed_at,
            priority = excluded.priority,
            tags_json = excluded.tags_json,
            reminders_json = excluded.reminders_json,
            show_on_widget = excluded.show_on_widget,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at,
            sync_seq = excluded.sync_seq
          WHERE excluded.updated_at > todos.updated_at
             OR (excluded.updated_at = todos.updated_at AND excluded.deleted_at IS NOT NULL AND todos.deleted_at IS NULL)`,
          params: [
            todo.id,
            todo.title,
            todo.notes,
            todo.dueDate,
            todo.dueTime,
            todo.isAllDay ? 1 : 0,
            todo.status,
            todo.completedAt,
            todo.priority,
            JSON.stringify(todo.tags),
            JSON.stringify(todo.reminders),
            todo.showOnWidget ? 1 : 0,
            todo.createdAt,
            todo.updatedAt,
            todo.deletedAt,
          ],
        });
      }

      // 4. special_days：原子条件 LWW
      for (const item of payload.changes.specialDays) {
        statements.push({
          sql: `INSERT INTO special_days (
            id, title, notes, type, calendar_type, origin_year, origin_month, origin_day,
            is_leap_month, leap_month_policy, enable_countdown, enable_cumulative,
            cumulative_include_start_day, cumulative_interval_days, cumulative_milestones_json,
            countdown_reminders_json, cumulative_reminders_json, default_reminder_time,
            show_on_widget, created_at, updated_at, deleted_at, sync_seq
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${CUR_SYNC_SEQ_EXPR})
          ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            notes = excluded.notes,
            type = excluded.type,
            calendar_type = excluded.calendar_type,
            origin_year = excluded.origin_year,
            origin_month = excluded.origin_month,
            origin_day = excluded.origin_day,
            is_leap_month = excluded.is_leap_month,
            leap_month_policy = excluded.leap_month_policy,
            enable_countdown = excluded.enable_countdown,
            enable_cumulative = excluded.enable_cumulative,
            cumulative_include_start_day = excluded.cumulative_include_start_day,
            cumulative_interval_days = excluded.cumulative_interval_days,
            cumulative_milestones_json = excluded.cumulative_milestones_json,
            countdown_reminders_json = excluded.countdown_reminders_json,
            cumulative_reminders_json = excluded.cumulative_reminders_json,
            default_reminder_time = excluded.default_reminder_time,
            show_on_widget = excluded.show_on_widget,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at,
            sync_seq = excluded.sync_seq
          WHERE excluded.updated_at > special_days.updated_at
             OR (excluded.updated_at = special_days.updated_at AND excluded.deleted_at IS NOT NULL AND special_days.deleted_at IS NULL)`,
          params: [
            item.id,
            item.title,
            item.notes,
            item.type,
            item.calendarType,
            item.originYear,
            item.originMonth,
            item.originDay,
            item.isLeapMonth ? 1 : 0,
            item.leapMonthPolicy,
            item.enableCountdown ? 1 : 0,
            item.enableCumulative ? 1 : 0,
            item.cumulativeIncludeStartDay ? 1 : 0,
            item.cumulativeIntervalDays,
            JSON.stringify(item.cumulativeMilestones),
            JSON.stringify(item.countdownReminders),
            JSON.stringify(item.cumulativeReminders),
            item.defaultReminderTime,
            item.showOnWidget ? 1 : 0,
            item.createdAt,
            item.updatedAt,
            item.deletedAt,
          ],
        });
      }

      // 每个分片各自在同一个原子 batch 事务内自增 sync_meta.seq 并写入数据，
      // 并发读取方绝不可能提前拿到未提交分片的游标。
      const CHUNK_SIZE = 39;
      for (let i = 0; i < statements.length; i += CHUNK_SIZE) {
        await this.db.batch([INC_SYNC_SEQ_STMT, ...statements.slice(i, i + CHUNK_SIZE)]);
      }
    }

    // 若收到旧版毫秒级游标（如 > 1e12），视为不兼容旧游标自动重置为 0 拉全量一次以平滑升级
    const effectiveSince = payload.since > 1_000_000_000_000 ? 0 : payload.since;
    const cursor = await this.currentSyncSeq();

    // 查询增量 + 强制回显本次推送涉及的所有权威记录
    // 严格遵守 Cloudflare D1 单条 SQL 最多 100 个绑定参数限制（组合查询最多 95 个 ID = 97 参数，补查每批最多 95 个 ID）
    const MAX_D1_IN_IDS = 95;
    const queryChangesWithEcho = async <T>(table: string, pushedIds: string[]): Promise<T[]> => {
      if (pushedIds.length === 0) {
        return this.db.all<T>(
          `SELECT * FROM ${table} WHERE sync_seq > ? AND sync_seq <= ? ORDER BY sync_seq ASC`,
          [effectiveSince, cursor],
        );
      }
      if (pushedIds.length <= MAX_D1_IN_IDS) {
        const placeholders = pushedIds.map(() => '?').join(', ');
        return this.db.all<T>(
          `SELECT * FROM ${table} WHERE (sync_seq > ? AND sync_seq <= ?) OR id IN (${placeholders}) ORDER BY sync_seq ASC`,
          [effectiveSince, cursor, ...pushedIds],
        );
      }
      // 超过 95 条推送时分批补查被拒权威记录，确保单条 SQL 参数永不超过 100
      const rows = await this.db.all<T & { id: string }>(
        `SELECT * FROM ${table} WHERE sync_seq > ? AND sync_seq <= ? ORDER BY sync_seq ASC`,
        [effectiveSince, cursor],
      );
      const seen = new Set(rows.map((r) => r.id));
      for (let i = 0; i < pushedIds.length; i += MAX_D1_IN_IDS) {
        const slice = pushedIds.slice(i, i + MAX_D1_IN_IDS).filter((id) => !seen.has(id));
        if (slice.length === 0) continue;
        const placeholders = slice.map(() => '?').join(', ');
        const extra = await this.db.all<T & { id: string }>(
          `SELECT * FROM ${table} WHERE id IN (${placeholders})`,
          slice,
        );
        for (const r of extra) {
          if (!seen.has(r.id)) {
            seen.add(r.id);
            rows.push(r);
          }
        }
      }
      return rows;
    };

    const [dailyRows, logRows, todoRows, specialRows] = await Promise.all([
      queryChangesWithEcho<DailyTaskRow>('daily_tasks', pushedDailyIds),
      queryChangesWithEcho<DailyTaskLogRow>('daily_task_logs', pushedLogIds),
      queryChangesWithEcho<TodoRow>('todos', pushedTodoIds),
      queryChangesWithEcho<SpecialDayRow>('special_days', pushedSpecialIds),
    ]);

    return {
      cursor,
      serverTime,
      schemaVersion: SYNC_SCHEMA_VERSION,
      changes: {
        dailyTasks: dailyRows.map(mapDailyTask),
        dailyTaskLogs: logRows.map(mapDailyTaskLog),
        todos: todoRows.map(mapTodo),
        specialDays: specialRows.map(mapSpecialDay),
      },
    };
  }
}
