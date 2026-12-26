import { describe, expect, it } from 'vitest';
import {
  CreateDailyTaskInputSchema,
  CreateSpecialDayInputSchema,
  DailyReminderRuleSchema,
  DateStringSchema,
  buildMonthCalendarSnapshot,
  computeCompleteDailyTask,
  computeUncompleteDailyTask,
  evaluateDailyTaskState,
  evaluateSpecialDay,
  expandReminderEvents,
  findNextCountdownOccurrence,
  formatDailyRepeatRule,
  getLunarAndTermInfo,
  isChineseWorkday,
  localDateTimeToUtcMs,
  nextDailyRepeatDate,
  resolveInitialDailyDueDate,
  type DailyTask,
  type SpecialDay,
  type TodoItem,
} from '../src/index.js';

function makeDailyTask(overrides: Partial<DailyTask> = {}): DailyTask {
  return {
    id: 'dt-1',
    title: '背 30 个单词',
    notes: '',
    dueDate: '2026-12-21',
    repeatType: 'daily',
    repeatWeekdays: [],
    repeatMonthDay: null,
    reminderTime: '21:00',
    reminders: [
      { triggerType: 'on_time', offsetValue: 0 },
      { triggerType: 'before_minutes', offsetValue: 15 },
    ],
    isArchived: false,
    sortOrder: 0,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    deletedAt: null,
    ...overrides,
  };
}

describe('Daily Task Overdue & Rollover State Machine', () => {
  it('shows single overdue item when dueDate < today, refreshes to today on check, then advances to tomorrow', () => {
    const today = '2026-12-23';
    const task = makeDailyTask({ dueDate: '2026-12-20' });

    const presentation1 = evaluateDailyTaskState(task, today);
    expect(presentation1.state).toBe('overdue');
    expect(presentation1.overdueDays).toBe(3);

    const step1 = computeCompleteDailyTask(task, today);
    expect(step1.wasOverdue).toBe(true);
    expect(step1.completedTargetDate).toBe('2026-12-20');
    expect(step1.nextDueDate).toBe('2026-12-23');
    expect(step1.refreshedToToday).toBe(true);

    const refreshedTask = { ...task, dueDate: step1.nextDueDate };
    expect(evaluateDailyTaskState(refreshedTask, today).state).toBe('due_today');

    const step2 = computeCompleteDailyTask(refreshedTask, today);
    expect(step2.wasOverdue).toBe(false);
    expect(step2.completedTargetDate).toBe('2026-12-23');
    expect(step2.nextDueDate).toBe('2026-12-24');

    const completedTask = { ...task, dueDate: step2.nextDueDate };
    expect(evaluateDailyTaskState(completedTask, today, { completedTodayLog: true }).state).toBe(
      'completed_today',
    );
    // 明天才开始且无今日打卡日志的任务应判为 upcoming 而非 completed_today
    expect(evaluateDailyTaskState(completedTask, today, { completedTodayLog: false }).state).toBe(
      'upcoming',
    );

    const reverted = computeUncompleteDailyTask(completedTask, today, today);
    expect(reverted.restoredDueDate).toBe('2026-12-23');
    expect(reverted.revertedTargetDate).toBe('2026-12-23');

    // 今日无日志时不允许误撤
    expect(() => computeUncompleteDailyTask(completedTask, today, '2026-12-22')).toThrow();
    expect(() => computeCompleteDailyTask(completedTask, today)).toThrow();
  });

  it('rejects before_days reminder rule on daily tasks and rejects non-existent calendar dates', () => {
    const res = DailyReminderRuleSchema.safeParse({
      triggerType: 'before_days',
      offsetValue: 1,
    });
    expect(res.success).toBe(false);

    expect(DateStringSchema.safeParse('2026-02-30').success).toBe(false);
    expect(DateStringSchema.safeParse('2025-02-29').success).toBe(false);
    expect(DateStringSchema.safeParse('2028-02-29').success).toBe(true);
  });
});

describe('Special Day Engine (Solar/Lunar + Dual Countdown & Cumulative)', () => {
  it('supports simultaneous countdown and cumulative modes on an anniversary', () => {
    const anniversary: SpecialDay = {
      id: 'sp-love',
      title: '恋爱纪念日',
      notes: '',
      type: 'anniversary',
      calendarType: 'solar',
      originYear: 2025,
      originMonth: 1,
      originDay: 2,
      isLeapMonth: false,
      leapMonthPolicy: 'leap_then_normal',
      enableCountdown: true,
      enableCumulative: true,
      cumulativeIncludeStartDay: false,
      cumulativeIntervalDays: 100,
      cumulativeMilestones: [520, 730, 1000],
      countdownReminders: [
        { triggerType: 'before_days', offsetValue: 7, timeOfDay: '09:00' },
        { triggerType: 'on_time', offsetValue: 0 },
      ],
      cumulativeReminders: [{ triggerType: 'before_days', offsetValue: 1, timeOfDay: '20:00' }],
      defaultReminderTime: '09:00',
      showOnWidget: true,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
    };

    const evaluated = evaluateSpecialDay(anniversary, '2026-12-23');
    expect(evaluated.countdown?.nextOccurrenceDate).toBe('2027-01-02');
    expect(evaluated.countdown?.daysRemaining).toBe(10);
    expect(evaluated.countdown?.nextOrdinal).toBe(2);
    expect(evaluated.cumulative?.elapsedDays).toBe(720);
    expect(evaluated.cumulative?.nextMilestone?.milestoneDays).toBe(730);
  });

  it('handles lunar small month fallback, future lunar originYear (2030), leap month naming, and future includeStartDay', () => {
    const lunarBirthday: SpecialDay = {
      id: 'sp-bday',
      title: '妈妈',
      notes: '',
      type: 'birthday',
      calendarType: 'lunar',
      originYear: 1970,
      originMonth: 12,
      originDay: 30,
      isLeapMonth: false,
      leapMonthPolicy: 'leap_then_normal',
      enableCountdown: true,
      enableCumulative: false,
      cumulativeIncludeStartDay: false,
      cumulativeIntervalDays: null,
      cumulativeMilestones: [],
      countdownReminders: [],
      cumulativeReminders: [],
      defaultReminderTime: '09:00',
      showOnWidget: true,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
    };

    const evaluated = evaluateSpecialDay(lunarBirthday, '2026-12-23');
    expect(evaluated.countdown?.nextOccurrenceDate).toBe('2027-02-05');

    // 远期农历 2030 年不得崩溃
    const futureLunar: SpecialDay = {
      ...lunarBirthday,
      id: 'sp-future',
      originYear: 2030,
      originMonth: 1,
      originDay: 1,
    };
    const futureEv = evaluateSpecialDay(futureLunar, '2026-12-23');
    expect(futureEv.countdown).not.toBeNull();
    expect(futureEv.countdown!.daysRemaining).toBeGreaterThan(1000);

    // 闰月名称不得重复出现「闰闰六月」
    const leapInfo = getLunarAndTermInfo('2025-07-25');
    expect(leapInfo.lunarMonthName).toBe('闰六月');

    // 含首日且起始日为明天时，必须显示「距离开始还有 1 天」而非「已经 0 天」
    const tomorrowStart: SpecialDay = {
      ...lunarBirthday,
      id: 'sp-tom',
      title: '开学',
      type: 'anniversary',
      calendarType: 'solar',
      originYear: 2026,
      originMonth: 12,
      originDay: 24,
      enableCountdown: false,
      enableCumulative: true,
      cumulativeIncludeStartDay: true,
    };
    const cumEv = evaluateSpecialDay(tomorrowStart, '2026-12-23');
    expect(cumEv.cumulative?.elapsedDays).toBe(-1);
    expect(cumEv.cumulative?.label).toBe('距离开学开始还有 1 天');
  });
});

describe('Reminder Engine & Month Calendar Snapshot', () => {
  it('expands multi-level reminders including long >60-day before_days offsets', () => {
    const todo: TodoItem = {
      id: 'td-1',
      title: '提交年终报告',
      notes: '',
      dueDate: '2026-12-25',
      dueTime: '14:00',
      isAllDay: false,
      status: 'pending',
      completedAt: null,
      priority: 'high',
      tags: ['工作'],
      reminders: [
        { triggerType: 'before_days', offsetValue: 1, timeOfDay: '09:00' },
        { triggerType: 'before_hours', offsetValue: 2 },
        { triggerType: 'before_minutes', offsetValue: 30 },
        { triggerType: 'on_time', offsetValue: 0 },
      ],
      showOnWidget: true,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
    };

    const windowStart = localDateTimeToUtcMs('2026-12-23', '00:00', 480);
    const windowEnd = localDateTimeToUtcMs('2026-12-30', '23:59', 480);
    const events = expandReminderEvents({
      dailyTasks: [],
      todos: [todo],
      specialDays: [],
      today: '2026-12-23',
      windowStartMs: windowStart,
      windowEndMs: windowEnd,
      tzOffsetMinutes: 480,
    });
    expect(events).toHaveLength(4);

    // 验证提前 100 天提醒不被 60 天窗口截断
    const spLong: SpecialDay = {
      id: 'sp-long',
      title: '里程碑测试',
      notes: '',
      type: 'anniversary',
      calendarType: 'solar',
      originYear: 2026,
      originMonth: 1,
      originDay: 1,
      isLeapMonth: false,
      leapMonthPolicy: 'leap_then_normal',
      enableCountdown: false,
      enableCumulative: true,
      cumulativeIncludeStartDay: false,
      cumulativeIntervalDays: null,
      cumulativeMilestones: [100],
      countdownReminders: [],
      cumulativeReminders: [{ triggerType: 'before_days', offsetValue: 100, timeOfDay: '09:00' }],
      defaultReminderTime: '09:00',
      showOnWidget: true,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
    };
    const longEvents = expandReminderEvents({
      dailyTasks: [],
      todos: [],
      specialDays: [spLong],
      today: '2026-01-01',
      windowStartMs: localDateTimeToUtcMs('2026-01-01', '00:00', 480),
      windowEndMs: localDateTimeToUtcMs('2026-01-31', '23:59', 480),
      tzOffsetMinutes: 480,
      horizonDays: 30,
    });
    expect(longEvents).toHaveLength(1);
    expect(longEvents[0].triggerAtLocalIso).toBe('2026-01-01T09:00:00+08:00');
  });

  it('builds 42-cell month calendar with 2026 and official 2027 CN statutory off/work badges', () => {
    const oct2026 = buildMonthCalendarSnapshot({
      year: 2026,
      month: 10,
      today: '2026-10-01',
      todos: [],
      specialDays: [],
    });
    expect(oct2026.cells).toHaveLength(42);
    expect(oct2026.cells.find((c) => c.date === '2026-10-01')?.statutoryBadge).toBe('off');
    expect(oct2026.cells.find((c) => c.date === '2026-10-10')?.statutoryBadge).toBe('work');

    // 验证 2027 年补齐的官方休/班角标
    const feb2027 = buildMonthCalendarSnapshot({
      year: 2027,
      month: 2,
      today: '2027-02-01',
      todos: [],
      specialDays: [],
    });
    expect(feb2027.cells.find((c) => c.date === '2027-02-12')?.statutoryBadge).toBe('off');
    expect(feb2027.cells.find((c) => c.date === '2027-02-13')?.statutoryBadge).toBe('off');
    expect(feb2027.cells.find((c) => c.date === '2027-02-14')?.statutoryBadge).toBe('work');

    const may2027 = buildMonthCalendarSnapshot({
      year: 2027,
      month: 5,
      today: '2027-05-01',
      todos: [],
      specialDays: [],
    });
    expect(may2027.cells.find((c) => c.date === '2027-05-04')?.statutoryBadge).toBe('off');
    expect(may2027.cells.find((c) => c.date === '2027-05-05')?.statutoryBadge).toBe('off');
    expect(may2027.cells.find((c) => c.date === '2027-05-08')?.statutoryBadge).toBe('work');

    const sep2027 = buildMonthCalendarSnapshot({
      year: 2027,
      month: 9,
      today: '2027-09-15',
      todos: [],
      specialDays: [],
    });
    expect(sep2027.cells.find((c) => c.date === '2027-09-26')?.statutoryBadge).toBe('work');

    const oct2027 = buildMonthCalendarSnapshot({
      year: 2027,
      month: 10,
      today: '2027-10-01',
      todos: [],
      specialDays: [],
    });
    expect(oct2027.cells.find((c) => c.date === '2027-10-09')?.statutoryBadge).toBe('work');
  });

  it('rejects impossible solar dates on SpecialDay, handles 2100 lunar upper bound, blocks yesterday undo, and expands 48h daily + 365d birthday reminders', () => {
    expect(
      CreateSpecialDayInputSchema.safeParse({
        title: '非法公历',
        type: 'birthday',
        calendarType: 'solar',
        originYear: 2026,
        originMonth: 2,
        originDay: 30,
      }).success,
    ).toBe(false);
    expect(
      CreateSpecialDayInputSchema.safeParse({
        title: '合法闰年2月29',
        type: 'birthday',
        calendarType: 'solar',
        originYear: 2024,
        originMonth: 2,
        originDay: 29,
      }).success,
    ).toBe(true);

    expect(
      findNextCountdownOccurrence(
        {
          type: 'birthday',
          title: '边界测试',
          calendarType: 'lunar',
          originYear: 1990,
          originMonth: 1,
          originDay: 1,
          isLeapMonth: false,
          leapMonthPolicy: 'leap_then_normal',
        },
        '2100-12-20',
      ),
    ).toBeNull();

    const dailyTask: DailyTask = {
      id: 'd-undo',
      title: '每日阅读',
      notes: '',
      dueDate: '2026-12-25',
      repeatType: 'daily',
      repeatWeekdays: [],
      repeatMonthDay: null,
      reminderTime: '09:00',
      reminders: [{ triggerType: 'before_hours', offsetValue: 48 }],
      isArchived: false,
      sortOrder: 0,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
    };
    expect(() =>
      computeUncompleteDailyTask(dailyTask, '2026-12-25', '2026-12-24', '2026-12-24'),
    ).toThrow();

    const daily48 = expandReminderEvents({
      dailyTasks: [{ ...dailyTask, dueDate: '2026-01-01' }],
      todos: [],
      specialDays: [],
      today: '2026-01-01',
      windowStartMs: localDateTimeToUtcMs('2026-01-01', '10:00', 480),
      windowEndMs: localDateTimeToUtcMs('2026-01-02', '10:00', 480),
      tzOffsetMinutes: 480,
      horizonDays: 1,
    });
    expect(daily48.map((e) => e.eventDate)).toContain('2026-01-04');

    const sp365: SpecialDay = {
      id: 'sp-365',
      title: '跨年生日',
      notes: '',
      type: 'birthday',
      calendarType: 'solar',
      originYear: 2000,
      originMonth: 1,
      originDay: 2,
      isLeapMonth: false,
      leapMonthPolicy: 'leap_then_normal',
      enableCountdown: true,
      enableCumulative: false,
      cumulativeIncludeStartDay: false,
      cumulativeIntervalDays: null,
      cumulativeMilestones: [],
      countdownReminders: [{ triggerType: 'before_days', offsetValue: 365, timeOfDay: '09:00' }],
      cumulativeReminders: [],
      defaultReminderTime: '09:00',
      showOnWidget: true,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null,
    };
    const bday365 = expandReminderEvents({
      dailyTasks: [],
      todos: [],
      specialDays: [sp365],
      today: '2026-01-01',
      windowStartMs: localDateTimeToUtcMs('2026-01-01', '10:00', 480),
      windowEndMs: localDateTimeToUtcMs('2026-01-02', '10:00', 480),
      tzOffsetMinutes: 480,
      horizonDays: 1,
    });
    expect(bday365.length).toBeGreaterThanOrEqual(1);
  });

  it('supports custom daily repeat rules: workday with CN statutory holidays/adjustments, weekly, monthly, and filtered reminders', () => {
    // 2026 国庆：10-01..10-07 放假(off)，10-08 周四上班，10-10 周六调休补班(work)
    expect(isChineseWorkday('2026-10-01')).toBe(false);
    expect(isChineseWorkday('2026-10-07')).toBe(false);
    expect(isChineseWorkday('2026-10-08')).toBe(true);
    expect(isChineseWorkday('2026-10-10')).toBe(true);
    expect(isChineseWorkday('2026-10-11')).toBe(false); // 周日正常休息

    const workdayTask = makeDailyTask({
      id: 'dt-workday',
      title: '晨会站会',
      dueDate: '2026-09-30',
      repeatType: 'workday',
    });
    // 9月30日完成 -> 自动跳过 10-01..10-07 国庆假期，下次为 2026-10-08
    const wdComplete = computeCompleteDailyTask(workdayTask, '2026-09-30');
    expect(wdComplete.nextDueDate).toBe('2026-10-08');
    // 完成当天状态应判为 completed_today，且可撤销回 2026-09-30
    const wdDone = { ...workdayTask, dueDate: wdComplete.nextDueDate };
    expect(
      evaluateDailyTaskState(wdDone, '2026-09-30', { completedTodayLog: true }).state,
    ).toBe('completed_today');
    expect(
      computeUncompleteDailyTask(wdDone, '2026-09-30', '2026-09-30', '2026-09-30')
        .restoredDueDate,
    ).toBe('2026-09-30');

    // 10月9日周五完成 -> 10月10日周六是调休补班，必须落在 2026-10-10
    expect(nextDailyRepeatDate('2026-10-09', workdayTask)).toBe('2026-10-10');
    // 非工作日（2026-10-11 周日）补勾逾期的工作日任务（原定 2026-10-09）-> 直接跳到 2026-10-12 周一
    const overdueCatchup = computeCompleteDailyTask(
      { ...workdayTask, dueDate: '2026-10-09' },
      '2026-10-11',
    );
    expect(overdueCatchup.wasOverdue).toBe(true);
    expect(overdueCatchup.refreshedToToday).toBe(false);
    expect(overdueCatchup.nextDueDate).toBe('2026-10-12');
    // 当天撤销补勾 -> 恢复为 2026-10-09
    expect(
      computeUncompleteDailyTask(
        { ...workdayTask, dueDate: '2026-10-12' },
        '2026-10-11',
        '2026-10-09',
        '2026-10-11',
      ).restoredDueDate,
    ).toBe('2026-10-09');

    // 每周自定义：周一、三、五
    const weeklyTask = makeDailyTask({
      id: 'dt-weekly',
      dueDate: '2026-12-21', // 周一
      repeatType: 'weekly',
      repeatWeekdays: [1, 3, 5],
    });
    expect(formatDailyRepeatRule(weeklyTask)).toBe('每周一、三、五');
    expect(nextDailyRepeatDate('2026-12-21', weeklyTask)).toBe('2026-12-23');
    expect(nextDailyRepeatDate('2026-12-25', weeklyTask)).toBe('2026-12-28');
    // 初始日期落在周二(12-22)应自动对齐到周三(12-23)
    expect(resolveInitialDailyDueDate('2026-12-22', weeklyTask)).toBe('2026-12-23');

    // 每月 31 号：遇 2 月回落 28 号，遇 4 月回落 30 号
    const monthlyTask = makeDailyTask({
      id: 'dt-monthly',
      dueDate: '2026-01-31',
      repeatType: 'monthly',
      repeatMonthDay: 31,
    });
    expect(formatDailyRepeatRule(monthlyTask)).toBe('每月 31 号');
    expect(nextDailyRepeatDate('2026-01-31', monthlyTask)).toBe('2026-02-28');
    expect(nextDailyRepeatDate('2026-03-31', monthlyTask)).toBe('2026-04-30');

    // 提醒展开跳过非重复日
    const reminders = expandReminderEvents({
      dailyTasks: [
        {
          ...workdayTask,
          dueDate: '2026-09-30',
          reminderTime: '09:00',
          reminders: [{ triggerType: 'on_time', offsetValue: 0 }],
        },
      ],
      todos: [],
      specialDays: [],
      today: '2026-09-30',
      windowStartMs: localDateTimeToUtcMs('2026-09-30', '00:00', 480),
      windowEndMs: localDateTimeToUtcMs('2026-10-12', '23:59', 480),
      tzOffsetMinutes: 480,
      horizonDays: 14,
    });
    const eventDates = reminders.map((e) => e.eventDate);
    expect(eventDates).toContain('2026-09-30');
    expect(eventDates).not.toContain('2026-10-01');
    expect(eventDates).not.toContain('2026-10-07');
    expect(eventDates).toContain('2026-10-08');
    expect(eventDates).toContain('2026-10-10');
    expect(eventDates).not.toContain('2026-10-11');

    // Schema 校验
    expect(
      CreateDailyTaskInputSchema.safeParse({
        title: '非法每周',
        repeatType: 'weekly',
        repeatWeekdays: [],
      }).success,
    ).toBe(false);
    expect(
      CreateDailyTaskInputSchema.safeParse({
        title: '非法每月',
        repeatType: 'monthly',
        repeatMonthDay: null,
      }).success,
    ).toBe(false);
  });
});
