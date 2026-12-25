import { addDays, diffDays, isValidCalendarDate } from './date-utils.js';
import type { DailyTask } from './schemas.js';

export type DailyTaskViewState = 'overdue' | 'due_today' | 'completed_today' | 'upcoming';

export interface DailyTaskPresentation {
  task: DailyTask;
  state: DailyTaskViewState;
  /** 逾期天数：仅 state === 'overdue' 时大于 0 */
  overdueDays: number;
  /** 当天是否已打卡（基于 dueDate > today 判定） */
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

/**
 * 计算每日任务在 today 视角下的展示状态：
 * - dueDate < today -> overdue（单条逾期展示）
 * - dueDate === today -> due_today（今日待完成）
 * - dueDate === today + 1 -> completed_today（今日已完成，等待明日刷新）
 * - dueDate > today + 1 -> upcoming（未来生效）
 */
export function evaluateDailyTaskState(
  task: DailyTask,
  today: string,
  options?: { completedTodayLog?: boolean },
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
  if (delta === -1) {
    // 若显式传入了今日打卡日志判断且今天无日志（例如刚新建明天开始的任务），判为 upcoming
    if (options?.completedTodayLog === false) {
      return {
        task,
        state: 'upcoming',
        overdueDays: 0,
        completedToday: false,
      };
    }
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
 * 勾选每日任务核心状态机（严格按老板定调的「单条逾期，勾完跳今天」规则）：
 * 1. 若任务处于逾期状态（dueDate < today）：
 *    - 记录 completedTargetDate = 原 dueDate
 *    - nextDueDate 自动刷新为 today（立即可见今日任务）
 * 2. 若任务是今日任务（dueDate === today）：
 *    - 记录 completedTargetDate = today
 *    - nextDueDate 推进为 today + 1（进入今日已完成区，明日自动刷新）
 * 3. 若任务已超前完成（dueDate > today）：
 *    - 抛出错误，避免重复超前推进
 */
export function computeCompleteDailyTask(
  task: DailyTask,
  today: string,
): CompleteDailyTaskResult {
  const delta = diffDays(today, task.dueDate);

  if (delta > 0) {
    return {
      completedTargetDate: task.dueDate,
      nextDueDate: today,
      wasOverdue: true,
      refreshedToToday: true,
    };
  }

  if (delta === 0) {
    return {
      completedTargetDate: today,
      nextDueDate: addDays(today, 1),
      wasOverdue: false,
      refreshedToToday: false,
    };
  }

  throw new Error(
    `每日任务「${task.title}」今日已完成（下次刷新日期 ${task.dueDate}），无需重复勾选`,
  );
}

/**
 * 撤销最近一次勾选：
 * - 仅允许撤销「当前逻辑业务日」内完成的打卡（防止跨天后误撤昨天正常完成的记录）
 * - 若今天刚勾完今日任务（dueDate === today + 1），撤销回 today
 * - 若今天刚补勾完逾期任务（dueDate === today 且 latestLogTargetDate < today），撤销回该逾期日期
 */
export function computeUncompleteDailyTask(
  task: DailyTask,
  today: string,
  latestLogTargetDate?: string | null,
  latestLogCompletedBusinessDay?: string | null,
): UncompleteDailyTaskResult {
  if (
    latestLogCompletedBusinessDay !== undefined &&
    latestLogCompletedBusinessDay !== null &&
    latestLogCompletedBusinessDay !== today
  ) {
    throw new Error(`每日任务「${task.title}」仅支持撤销今日完成的操作`);
  }

  const tomorrow = addDays(today, 1);
  if (task.dueDate === tomorrow) {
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
