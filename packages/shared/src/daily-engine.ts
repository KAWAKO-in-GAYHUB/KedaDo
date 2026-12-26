import {
  getStatutoryDayBadge,
  type HolidayYearSchedule,
} from '@kedado/holiday-data';
import {
  addDays,
  diffDays,
  getDaysInSolarMonth,
  getWeekday,
  isValidCalendarDate,
  parseDateStr,
} from './date-utils.js';
import type { DailyRepeatType, DailyTask } from './schemas.js';

export type DailyTaskViewState = 'overdue' | 'due_today' | 'completed_today' | 'upcoming';

export type DailyRepeatRuleFields = {
  repeatType?: DailyRepeatType;
  repeatWeekdays?: number[];
  repeatMonthDay?: number | null;
};

export interface DailyTaskPresentation {
  task: DailyTask;
  state: DailyTaskViewState;
  /** 逾期天数：仅 state === 'overdue' 时大于 0 */
  overdueDays: number;
  /** 当天是否已打卡 */
  completedToday: boolean;
}

export interface CompleteDailyTaskResult {
  nextDueDate: string;
  completedTargetDate: string;
  wasOverdue: boolean;
  /** 本次勾选后是否立刻刷新为今日待办 */
  refreshedToToday: boolean;
}

export interface UncompleteDailyTaskResult {
  restoredDueDate: string;
  revertedTargetDate: string;
}

const WEEKDAY_LABELS = ['', '一', '二', '三', '四', '五', '六', '日'];

/**
 * 判断中国大陆某公历日期是否为工作日（自动适配法定节假日与调休）：
 * - 法定节假日放假（badge.type === 'off'）-> 非工作日（跳过）
 * - 法定调休补班（badge.type === 'work'）-> 工作日（包含）
 * - 其他日期 -> 周一至周五为工作日，周六日为非工作日
 */
export function isChineseWorkday(
  dateStr: string,
  holidayOverrides?: Record<number, HolidayYearSchedule>,
): boolean {
  const badge = getStatutoryDayBadge(dateStr, holidayOverrides);
  if (badge?.type === 'off') return false;
  if (badge?.type === 'work') return true;
  const wd = getWeekday(dateStr); // 0=Sun..6=Sat
  return wd >= 1 && wd <= 5;
}

/**
 * 判断 dateStr 是否命中该每日任务的重复规则
 */
export function matchesDailyRepeatRule(
  rule: DailyRepeatRuleFields,
  dateStr: string,
  holidayOverrides?: Record<number, HolidayYearSchedule>,
): boolean {
  const repeatType = rule.repeatType ?? 'daily';
  if (repeatType === 'daily') return true;
  if (repeatType === 'workday') {
    return isChineseWorkday(dateStr, holidayOverrides);
  }
  if (repeatType === 'weekly') {
    const days = rule.repeatWeekdays ?? [];
    if (days.length === 0) return true;
    const wd = getWeekday(dateStr);
    const isoDay = wd === 0 ? 7 : wd; // 1=Mon..7=Sun
    return days.includes(isoDay);
  }
  if (repeatType === 'monthly') {
    const targetDay = rule.repeatMonthDay;
    if (targetDay === null || targetDay === undefined) return true;
    const { year, month, day } = parseDateStr(dateStr);
    const maxDay = getDaysInSolarMonth(year, month);
    const effectiveDay = Math.min(targetDay, maxDay);
    return day === effectiveDay;
  }
  return true;
}

/**
 * 计算 afterDate 之后的下一个满足重复规则的日期（严格 > afterDate）
 */
export function nextDailyRepeatDate(
  afterDate: string,
  rule: DailyRepeatRuleFields,
  holidayOverrides?: Record<number, HolidayYearSchedule>,
): string {
  const repeatType = rule.repeatType ?? 'daily';
  if (repeatType === 'daily') {
    return addDays(afterDate, 1);
  }
  for (let i = 1; i <= 400; i++) {
    const candidate = addDays(afterDate, i);
    if (matchesDailyRepeatRule(rule, candidate, holidayOverrides)) {
      return candidate;
    }
  }
  return addDays(afterDate, 1);
}

/**
 * 计算从 fromDate 起（含 fromDate）最近的满足重复规则的日期
 */
export function resolveInitialDailyDueDate(
  fromDate: string,
  rule: DailyRepeatRuleFields,
  holidayOverrides?: Record<number, HolidayYearSchedule>,
): string {
  if (matchesDailyRepeatRule(rule, fromDate, holidayOverrides)) {
    return fromDate;
  }
  return nextDailyRepeatDate(fromDate, rule, holidayOverrides);
}

/**
 * 格式化重复规则摘要，用于 UI 展示
 */
export function formatDailyRepeatRule(rule: DailyRepeatRuleFields): string {
  const repeatType = rule.repeatType ?? 'daily';
  switch (repeatType) {
    case 'daily':
      return '每日重复';
    case 'workday':
      return '工作日重复';
    case 'weekly': {
      const days = Array.from(new Set(rule.repeatWeekdays ?? []))
        .filter((d) => d >= 1 && d <= 7)
        .sort((a, b) => a - b);
      if (days.length === 0) return '每周重复';
      if (days.length === 7) return '每日重复';
      return `每周${days.map((d) => WEEKDAY_LABELS[d]).join('、')}`;
    }
    case 'monthly':
      return rule.repeatMonthDay ? `每月 ${rule.repeatMonthDay} 号` : '每月重复';
    default:
      return '每日重复';
  }
}

/**
 * 计算每日任务在 today 视角下的展示状态：
 * - dueDate < today -> overdue（单条逾期展示）
 * - dueDate === today -> due_today（今日待完成）
 * - dueDate > today:
 *   - 若 completedTodayLog === true -> completed_today（今日已完成，等待下个重复日刷新）
 *   - 若未传 completedTodayLog 且 dueDate === nextDailyRepeatDate(today) -> completed_today（兼容旧调用）
 *   - 否则 -> upcoming（未到下次重复日）
 */
export function evaluateDailyTaskState(
  task: DailyTask,
  today: string,
  options?: {
    completedTodayLog?: boolean;
    holidayOverrides?: Record<number, HolidayYearSchedule>;
  },
): DailyTaskPresentation {
  const safeDueDate = isValidCalendarDate(task.dueDate) ? task.dueDate : today;
  const delta = diffDays(today, safeDueDate);
  if (delta > 0) {
    return {
      task,
      state: 'overdue',
      overdueDays: delta,
      completedToday: false,
    };
  }
  if (delta === 0) {
    return {
      task,
      state: 'due_today',
      overdueDays: 0,
      completedToday: false,
    };
  }
  if (options?.completedTodayLog === true) {
    return {
      task,
      state: 'completed_today',
      overdueDays: 0,
      completedToday: true,
    };
  }
  if (
    options?.completedTodayLog === undefined &&
    safeDueDate === nextDailyRepeatDate(today, task, options?.holidayOverrides)
  ) {
    return {
      task,
      state: 'completed_today',
      overdueDays: 0,
      completedToday: true,
    };
  }
  return {
    task,
    state: 'upcoming',
    overdueDays: 0,
    completedToday: false,
  };
}

/**
 * 勾选每日任务核心状态机（支持自定义重复规则）：
 * 1. 若任务处于逾期状态（dueDate < today）：
 *    - 记录 completedTargetDate = 原 dueDate
 *    - 若今日命中重复规则 -> nextDueDate = today（立即可见今日任务）
 *    - 若今日未命中重复规则 -> nextDueDate = nextDailyRepeatDate(today)（跳至下个有效重复日）
 * 2. 若任务是今日任务（dueDate === today）：
 *    - 记录 completedTargetDate = today
 *    - nextDueDate = nextDailyRepeatDate(today)（进入今日已完成区，下个重复日自动刷新）
 * 3. 若任务已超前完成或未到期（dueDate > today）：
 *    - 抛出错误，避免重复超前推进
 */
export function computeCompleteDailyTask(
  task: DailyTask,
  today: string,
  options?: { holidayOverrides?: Record<number, HolidayYearSchedule> },
): CompleteDailyTaskResult {
  const delta = diffDays(today, task.dueDate);

  if (delta > 0) {
    const todayMatches = matchesDailyRepeatRule(task, today, options?.holidayOverrides);
    return {
      completedTargetDate: task.dueDate,
      nextDueDate: todayMatches
        ? today
        : nextDailyRepeatDate(today, task, options?.holidayOverrides),
      wasOverdue: true,
      refreshedToToday: todayMatches,
    };
  }

  if (delta === 0) {
    return {
      completedTargetDate: today,
      nextDueDate: nextDailyRepeatDate(today, task, options?.holidayOverrides),
      wasOverdue: false,
      refreshedToToday: false,
    };
  }

  throw new Error(
    `每日任务「${task.title}」今日已完成或未到期（下次刷新日期 ${task.dueDate}），无需重复勾选`,
  );
}

/**
 * 撤销最近一次勾选：
 * - 仅允许撤销「当前逻辑业务日」内完成的打卡（防止跨天后误撤昨天正常完成的记录）
 * - 若今天刚勾完今日任务（dueDate === nextDailyRepeatDate(today)），撤销回 today
 * - 若今天刚补勾完逾期任务：
 *   - 当今日命中规则时（dueDate === today 且 latestLogTargetDate < today），撤销回该逾期日期
 *   - 当今日未命中规则时（dueDate === nextDailyRepeatDate(today) 且 latestLogTargetDate < today），撤销回该逾期日期
 */
export function computeUncompleteDailyTask(
  task: DailyTask,
  today: string,
  latestLogTargetDate?: string | null,
  latestLogCompletedBusinessDay?: string | null,
  options?: { holidayOverrides?: Record<number, HolidayYearSchedule> },
): UncompleteDailyTaskResult {
  if (
    latestLogCompletedBusinessDay !== undefined &&
    latestLogCompletedBusinessDay !== null &&
    latestLogCompletedBusinessDay !== today
  ) {
    throw new Error(`每日任务「${task.title}」仅支持撤销今日完成的操作`);
  }

  const expectedNext = nextDailyRepeatDate(today, task, options?.holidayOverrides);
  if (task.dueDate === expectedNext) {
    if (
      latestLogTargetDate &&
      diffDays(today, latestLogTargetDate) > 0 &&
      !matchesDailyRepeatRule(task, today, options?.holidayOverrides)
    ) {
      return {
        restoredDueDate: latestLogTargetDate,
        revertedTargetDate: latestLogTargetDate,
      };
    }
    if (latestLogTargetDate !== undefined && latestLogTargetDate !== today) {
      throw new Error(`每日任务「${task.title}」今日尚无打卡记录，无法撤销`);
    }
    return {
      restoredDueDate: today,
      revertedTargetDate: today,
    };
  }
  if (
    task.dueDate === today &&
    latestLogTargetDate &&
    diffDays(today, latestLogTargetDate) > 0
  ) {
    return {
      restoredDueDate: latestLogTargetDate,
      revertedTargetDate: latestLogTargetDate,
    };
  }
  throw new Error(`每日任务「${task.title}」当前状态不支持撤销勾选`);
}
