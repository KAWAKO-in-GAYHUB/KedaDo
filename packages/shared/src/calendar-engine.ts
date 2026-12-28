import {
  FIXED_LUNAR_FESTIVALS,
  FIXED_SOLAR_FESTIVALS,
  NTH_WEEKDAY_FESTIVALS,
  getStatutoryDayBadge,
  type HolidayBadgeType,
  type HolidayYearSchedule,
} from '@kedado/holiday-data';
import {
  addDays,
  formatDateStr,
  getWeekday,
  parseDateStr,
} from './date-utils.js';
import type { SpecialDay, TodoItem } from './schemas.js';
import {
  getLunarAndTermInfo,
  listCumulativeMilestonesInRange,
  resolveLunarOccurrenceInLunarYear,
  resolveSolarOccurrenceInYear,
} from './special-day-engine.js';

export interface CalendarCellReminder {
  id: string;
  kind: 'todo' | 'birthday' | 'anniversary_countdown' | 'anniversary_cumulative';
  title: string;
  completed?: boolean;
  time?: string | null;
}

export interface CalendarMonthCell {
  date: string; // YYYY-MM-DD
  day: number;
  inCurrentMonth: boolean;
  isToday: boolean;
  isWeekend: boolean;
  /** 中国大陆法定节假日角标：'off'=休, 'work'=班, null=无 */
  statutoryBadge: HolidayBadgeType | null;
  statutoryName: string | null;
  lunarDayText: string; // 如 "初一" 或 "腊月"
  lunarFullText: string; // 如 "腊月初一"
  solarTerm: string | null;
  festivals: string[];
  /** 日历格副标题（按优先级：节日 > 节气 > 农历） */
  subLabel: string;
  subLabelType: 'festival' | 'solar_term' | 'lunar';
  /** 当日非每日 Todo 以外的其它提醒（非每日待办、生日、纪念日周年/累计里程碑） */
  reminders: CalendarCellReminder[];
}

export interface CalendarMonthSnapshot {
  year: number;
  month: number; // 1-12
  today: string;
  /** 固定 42 格（7列×6行），周一作为每周第一列（符合中国大陆日历习惯） */
  weekStartsOn: 'monday' | 'sunday';
  cells: CalendarMonthCell[];
}

function getFestivalsForDate(
  dateStr: string,
  lunarInfo: ReturnType<typeof getLunarAndTermInfo>,
): string[] {
  const { month, day } = parseDateStr(dateStr);
  const weekday = getWeekday(dateStr);
  const list: string[] = [];

  // 1. 农历传统节日（仅非闰月）
  if (!lunarInfo.isLeapMonth) {
    for (const f of FIXED_LUNAR_FESTIVALS) {
      if (f.month === lunarInfo.lunarMonth) {
        if (f.day === 0 && lunarInfo.isLastDayOfLunarMonth) {
          list.push(f.name);
        } else if (f.day === lunarInfo.lunarDay) {
          list.push(f.name);
        }
      }
    }
  }

  // 2. 公历固定国内外节日
  for (const f of FIXED_SOLAR_FESTIVALS) {
    if (f.month === month && f.day === day) {
      list.push(f.name);
    }
  }

  // 3. 公历第 N 个星期几节日（母亲节/父亲节/感恩节）
  for (const f of NTH_WEEKDAY_FESTIVALS) {
    if (f.month === month && f.weekday === weekday) {
      const nth = Math.floor((day - 1) / 7) + 1;
      if (nth === f.nth) {
        list.push(f.name);
      }
    }
  }

  return list;
}

/**
 * 构建 42 格（7×6）月视图日历快照，供服务端 API、MCP 以及 Android 桌面月历小组件共用。
 * 严格遵循需求 6：仅显示非每日 Todo 以外的其它提醒（待办、生日、纪念日倒数/累计里程碑）。
 */
export function buildMonthCalendarSnapshot(params: {
  year: number;
  month: number;
  today: string;
  todos: TodoItem[];
  specialDays: SpecialDay[];
  weekStartsOn?: 'monday' | 'sunday';
  holidayOverrides?: Record<number, HolidayYearSchedule>;
}): CalendarMonthSnapshot {
  const weekStartsOn = params.weekStartsOn ?? 'monday';
  const firstOfMonth = formatDateStr(params.year, params.month, 1);
  const firstWeekday = getWeekday(firstOfMonth); // 0=Sun..6=Sat

  const leadingDays =
    weekStartsOn === 'monday' ? (firstWeekday + 6) % 7 : firstWeekday;
  const gridStartDate = addDays(firstOfMonth, -leadingDays);
  const gridEndDate = addDays(gridStartDate, 41);

  const reminderMap = new Map<string, CalendarCellReminder[]>();
  const addReminder = (dateStr: string, reminder: CalendarCellReminder) => {
    if (dateStr < gridStartDate || dateStr > gridEndDate) return;
    const arr = reminderMap.get(dateStr) ?? [];
    arr.push(reminder);
    reminderMap.set(dateStr, arr);
  };

  // 1. 挂载非每日待办（同日内按未完成优先、时刻从早到晚排序）
  const sortedTodos = params.todos
    .filter((t) => t.deletedAt === null && t.showOnWidget && t.dueDate)
    .sort((a, b) => {
      const doneDiff = (a.status === 'completed' ? 1 : 0) - (b.status === 'completed' ? 1 : 0);
      if (doneDiff !== 0) return doneDiff;
      const dateDiff = (a.dueDate ?? '9999-99-99').localeCompare(b.dueDate ?? '9999-99-99');
      if (dateDiff !== 0) return dateDiff;
      const timeDiff = (a.dueTime || '99:99').localeCompare(b.dueTime || '99:99');
      if (timeDiff !== 0) return timeDiff;
      return a.createdAt - b.createdAt;
    });
  for (const todo of sortedTodos) {
    addReminder(todo.dueDate!, {
      id: todo.id,
      kind: 'todo',
      title: todo.title,
      completed: todo.status === 'completed',
      time: todo.dueTime,
    });
  }

  // 2. 挂载生日与纪念日（倒数周年 + 累计里程碑）
  const yearsCovered = Array.from(
    new Set([
      Number(gridStartDate.slice(0, 4)) - 1,
      Number(gridStartDate.slice(0, 4)),
      Number(gridEndDate.slice(0, 4)),
      Number(gridEndDate.slice(0, 4)) + 1,
    ]),
  );

  for (const item of params.specialDays) {
    if (item.deletedAt !== null || !item.showOnWidget) continue;

    if (item.enableCountdown) {
      for (const y of yearsCovered) {
        if (item.originYear !== null && y < item.originYear) continue;
        const occDate =
          item.calendarType === 'solar'
            ? resolveSolarOccurrenceInYear(y, item.originMonth, item.originDay)
            : resolveLunarOccurrenceInLunarYear(
                y,
                item.originMonth,
                item.originDay,
                item.isLeapMonth,
                item.leapMonthPolicy,
              );
        if (occDate >= gridStartDate && occDate <= gridEndDate) {
          const ordinal = item.originYear !== null ? y - item.originYear : null;
          let label = item.title;
          if (item.type === 'birthday') {
            label =
              ordinal !== null && ordinal > 0
                ? `${item.title}(${ordinal}岁)`
                : `${item.title}生日`;
          } else if (ordinal !== null && ordinal > 0) {
            label = `${item.title}${ordinal}周年`;
          }
          addReminder(occDate, {
            id: item.id,
            kind: item.type === 'birthday' ? 'birthday' : 'anniversary_countdown',
            title: label,
          });
        }
      }
    }

    if (item.enableCumulative) {
      const milestones = listCumulativeMilestonesInRange(item, gridStartDate, gridEndDate);
      for (const m of milestones) {
        addReminder(m.date, {
          id: `${item.id}:m:${m.milestoneDays}`,
          kind: 'anniversary_cumulative',
          title: `${item.title}第${m.milestoneDays}天`,
        });
      }
    }
  }

  // 3. 逐格组装 42 格日历
  const cells: CalendarMonthCell[] = [];
  for (let i = 0; i < 42; i++) {
    const dateStr = addDays(gridStartDate, i);
    const { year: cy, month: cm, day: cd } = parseDateStr(dateStr);
    const weekday = getWeekday(dateStr);
    const lunarInfo = getLunarAndTermInfo(dateStr);
    const festivals = getFestivalsForDate(dateStr, lunarInfo);
    const statutory = getStatutoryDayBadge(dateStr, params.holidayOverrides);

    const lunarShort =
      lunarInfo.lunarDay === 1 ? lunarInfo.lunarMonthName : lunarInfo.lunarDayName;

    let subLabel: string;
    let subLabelType: CalendarMonthCell['subLabelType'];
    if (festivals.length > 0) {
      subLabel = festivals[0];
      subLabelType = 'festival';
    } else if (lunarInfo.solarTerm) {
      subLabel = lunarInfo.solarTerm;
      subLabelType = 'solar_term';
    } else {
      subLabel = lunarShort;
      subLabelType = 'lunar';
    }

    cells.push({
      date: dateStr,
      day: cd,
      inCurrentMonth: cy === params.year && cm === params.month,
      isToday: dateStr === params.today,
      isWeekend: weekday === 0 || weekday === 6,
      statutoryBadge: statutory?.type ?? null,
      statutoryName: statutory?.name ?? null,
      lunarDayText: lunarShort,
      lunarFullText: `${lunarInfo.lunarMonthName}${lunarInfo.lunarDayName}`,
      solarTerm: lunarInfo.solarTerm,
      festivals,
      subLabel,
      subLabelType,
      reminders: reminderMap.get(dateStr) ?? [],
    });
  }

  return {
    year: params.year,
    month: params.month,
    today: params.today,
    weekStartsOn,
    cells,
  };
}
