import type { HolidayYearSchedule } from '@kedado/holiday-data';
import { matchesDailyRepeatRule } from './daily-engine.js';
import {
  addDays,
  formatUtcMsToLocalIso,
  localDateTimeToUtcMs,
} from './date-utils.js';
import type {
  DailyTask,
  ReminderRule,
  SpecialDay,
  TodoItem,
} from './schemas.js';
import {
  listCountdownOccurrencesInRange,
  listCumulativeMilestonesInRange,
} from './special-day-engine.js';

function maxLeadDaysForRules(rules: ReminderRule[]): number {
  let maxDays = 0;
  for (const r of rules) {
    if (r.triggerType === 'before_days') {
      maxDays = Math.max(maxDays, r.offsetValue);
    } else if (r.triggerType === 'before_hours') {
      maxDays = Math.max(maxDays, Math.ceil(r.offsetValue / 24));
    } else if (r.triggerType === 'before_minutes') {
      maxDays = Math.max(maxDays, Math.ceil(r.offsetValue / 1440));
    }
  }
  return maxDays;
}

export interface ScheduledReminderEvent {
  sourceType: 'daily_task' | 'todo' | 'special_day_countdown' | 'special_day_cumulative';
  sourceId: string;
  title: string;
  triggerAtMs: number;
  triggerAtLocalIso: string;
  eventDate: string;
  rule: ReminderRule;
}

export function computeRuleTriggerUtcMs(
  eventDate: string,
  eventTime: string,
  rule: ReminderRule,
  tzOffsetMinutes: number = 480,
): number {
  if (rule.triggerType === 'before_days') {
    const targetDate = addDays(eventDate, -rule.offsetValue);
    const timeOfDay = rule.timeOfDay ?? eventTime;
    return localDateTimeToUtcMs(targetDate, timeOfDay, tzOffsetMinutes);
  }

  const baseMs = localDateTimeToUtcMs(eventDate, eventTime, tzOffsetMinutes);
  if (rule.triggerType === 'on_time') {
    return baseMs;
  }
  if (rule.triggerType === 'before_minutes') {
    return baseMs - rule.offsetValue * 60_000;
  }
  if (rule.triggerType === 'before_hours') {
    return baseMs - rule.offsetValue * 3_600_000;
  }
  return baseMs;
}

/**
 * 展开指定窗口期 [windowStartMs, windowEndMs] 内所有实体的本地提醒触发事件，
 * 供客户端 AlarmManager / 通知调度器直接消费。
 */
export function expandReminderEvents(params: {
  dailyTasks: DailyTask[];
  todos: TodoItem[];
  specialDays: SpecialDay[];
  today: string;
  windowStartMs: number;
  windowEndMs: number;
  tzOffsetMinutes?: number;
  horizonDays?: number;
  holidayOverrides?: Record<number, HolidayYearSchedule>;
}): ScheduledReminderEvent[] {
  const tz = params.tzOffsetMinutes ?? 480;
  const horizonDays = params.horizonDays ?? 30;
  const horizonEndDate = addDays(params.today, horizonDays);
  const events: ScheduledReminderEvent[] = [];

  const pushIfInWindow = (evt: ScheduledReminderEvent) => {
    if (evt.triggerAtMs >= params.windowStartMs && evt.triggerAtMs <= params.windowEndMs) {
      events.push(evt);
    }
  };

  // 1. 每日 Todo（按未来 horizonDays + 动态最大提前量展开提醒，覆盖 24h/48h 等任意合法提前量）
  for (const task of params.dailyTasks) {
    if (task.deletedAt !== null || task.isArchived || !task.reminderTime || task.reminders.length === 0) {
      continue;
    }
    const startDay = task.dueDate > params.today ? task.dueDate : params.today;
    const extraDailyDays = Math.max(1, maxLeadDaysForRules(task.reminders) + 1);
    const maxEventDate = addDays(horizonEndDate, extraDailyDays);
    for (let i = 0; i <= horizonDays + extraDailyDays; i++) {
      const eventDate = addDays(startDay, i);
      if (eventDate > maxEventDate) break;
      if (
        eventDate !== task.dueDate &&
        !matchesDailyRepeatRule(task, eventDate, params.holidayOverrides)
      ) {
        continue;
      }
      for (const rule of task.reminders) {
        const triggerAtMs = computeRuleTriggerUtcMs(eventDate, task.reminderTime, rule, tz);
        pushIfInWindow({
          sourceType: 'daily_task',
          sourceId: task.id,
          title: task.title,
          triggerAtMs,
          triggerAtLocalIso: formatUtcMsToLocalIso(triggerAtMs, tz),
          eventDate,
          rule,
        });
      }
    }
  }

  // 2. 非每日待办
  for (const todo of params.todos) {
    if (todo.deletedAt !== null || todo.status === 'completed' || !todo.dueDate || todo.reminders.length === 0) {
      continue;
    }
    const baseTime = todo.dueTime ?? '09:00';
    for (const rule of todo.reminders) {
      const triggerAtMs = computeRuleTriggerUtcMs(todo.dueDate, baseTime, rule, tz);
      pushIfInWindow({
        sourceType: 'todo',
        sourceId: todo.id,
        title: todo.title,
        triggerAtMs,
        triggerAtLocalIso: formatUtcMsToLocalIso(triggerAtMs, tz),
        eventDate: todo.dueDate,
        rule,
      });
    }
  }

  // 3. 纪念日与生日（倒数日 + 累计日里程碑双提醒独立展开）
  for (const item of params.specialDays) {
    if (item.deletedAt !== null) continue;

    if (item.enableCountdown && item.countdownReminders.length > 0) {
      const maxBeforeDays = maxLeadDaysForRules(item.countdownReminders);
      const occurrences = listCountdownOccurrencesInRange(
        item,
        params.today,
        addDays(horizonEndDate, maxBeforeDays + 2),
      );
      for (const occ of occurrences) {
        for (const rule of item.countdownReminders) {
          const triggerAtMs = computeRuleTriggerUtcMs(
            occ.nextOccurrenceDate,
            item.defaultReminderTime,
            rule,
            tz,
          );
          pushIfInWindow({
            sourceType: 'special_day_countdown',
            sourceId: item.id,
            title: occ.label,
            triggerAtMs,
            triggerAtLocalIso: formatUtcMsToLocalIso(triggerAtMs, tz),
            eventDate: occ.nextOccurrenceDate,
            rule,
          });
        }
      }
    }

    if (item.enableCumulative && item.cumulativeReminders.length > 0) {
      const maxBeforeDays = Math.max(60, maxLeadDaysForRules(item.cumulativeReminders));
      const milestones = listCumulativeMilestonesInRange(
        item,
        params.today,
        addDays(horizonEndDate, maxBeforeDays + 2),
      );
      for (const m of milestones) {
        for (const rule of item.cumulativeReminders) {
          const triggerAtMs = computeRuleTriggerUtcMs(
            m.date,
            item.defaultReminderTime,
            rule,
            tz,
          );
          pushIfInWindow({
            sourceType: 'special_day_cumulative',
            sourceId: item.id,
            title: m.label,
            triggerAtMs,
            triggerAtLocalIso: formatUtcMsToLocalIso(triggerAtMs, tz),
            eventDate: m.date,
            rule,
          });
        }
      }
    }
  }

  events.sort((a, b) => a.triggerAtMs - b.triggerAtMs);
  return events;
}
