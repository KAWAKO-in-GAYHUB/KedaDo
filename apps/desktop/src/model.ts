import {
  DailyTaskSchema,
  TodoItemSchema,
  SpecialDaySchema,
  computeCompleteDailyTask,
  computeUncompleteDailyTask,
  getLogicalToday,
  buildMonthCalendarSnapshot,
  matchesDailyRepeatRule,
  nextDailyRepeatDate,
  type DailyTask,
  type DailyTaskLog,
  type SpecialDay,
  type TodoItem,
} from "@kedado/shared";
import {
  BUILTIN_CN_HOLIDAYS,
  type HolidayYearSchedule,
} from "@kedado/holiday-data";

export const schemas = {
  dailyTasks: DailyTaskSchema,
  todos: TodoItemSchema,
  specialDays: SpecialDaySchema,
};
export type Kind = keyof typeof schemas;
export type Item = DailyTask | TodoItem | SpecialDay;
export interface Data {
  dirty: number;
  dailyTasks: DailyTask[];
  dailyTaskLogs: DailyTaskLog[];
  todos: TodoItem[];
  specialDays: SpecialDay[];
  holidays: Record<number, HolidayYearSchedule>;
  theme: string;
  hour: number;
  url: string;
  cursor: string;
}
export const day = (hour: number, ms = Date.now()) =>
  getLogicalToday(ms, -new Date(ms).getTimezoneOffset(), hour);
export function create(kind: Kind, title: string, date: string) {
  const [originYear, originMonth, originDay] = date.split("-").map(Number);
  return schemas[kind].parse({
    title,
    id: crypto.randomUUID(),
    createdAt: 0,
    updatedAt: 0,
    dueDate: date,
    type: "anniversary",
    calendarType: "solar",
    originYear,
    originMonth,
    originDay,
  });
}
export function monthView(
  data: Pick<Data, "todos" | "specialDays" | "holidays">,
  date: string,
  today: string,
) {
  const [year, month] = date.split("-").map(Number);
  return buildMonthCalendarSnapshot({
    year,
    month,
    today,
    todos: data.todos,
    specialDays: data.specialDays,
    holidayOverrides: { ...BUILTIN_CN_HOLIDAYS, ...data.holidays },
  });
}
export function mergeHolidays(
  overrides?: Record<number, HolidayYearSchedule>,
): Record<number, HolidayYearSchedule> {
  return { ...BUILTIN_CN_HOLIDAYS, ...overrides };
}
export function transition(
  item: DailyTask,
  today: string,
  hour: number,
  log?: DailyTaskLog,
  holidays?: Record<number, HolidayYearSchedule>,
) {
  const holidayOverrides = mergeHolidays(holidays);
  if (log) {
    const result = computeUncompleteDailyTask(
      item,
      today,
      log.targetDate,
      day(hour, log.completedAt),
      { holidayOverrides },
    );
    return {
      action: "undo",
      target: result.revertedTargetDate,
      item: { ...item, dueDate: result.restoredDueDate },
    };
  }
  const result = computeCompleteDailyTask(item, today, { holidayOverrides });
  return {
    action: "check",
    target: result.completedTargetDate,
    item: { ...item, dueDate: result.nextDueDate },
  };
}
export function latestLog(logs: DailyTaskLog[]) {
  return logs
    .filter((l) => l.deletedAt === null)
    .sort(
      (a, b) =>
        b.completedAt - a.completedAt ||
        b.updatedAt - a.updatedAt ||
        b.targetDate.localeCompare(a.targetDate),
    )[0];
}
export function canUndoCatchup(
  task: DailyTask,
  logs: DailyTaskLog[],
  today: string,
  hour: number,
  holidays?: Record<number, HolidayYearSchedule>,
) {
  const log = latestLog(logs);
  if (
    !log ||
    task.isArchived ||
    log.targetDate >= today ||
    day(hour, log.completedAt) !== today
  ) {
    return false;
  }
  const holidayOverrides = mergeHolidays(holidays);
  if (task.dueDate === today) return true;
  if (
    !matchesDailyRepeatRule(task, today, holidayOverrides) &&
    task.dueDate === nextDailyRepeatDate(today, task, holidayOverrides)
  ) {
    return true;
  }
  return false;
}
export function milestones(text: string) {
  return text
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 100000);
}
export function calendarPart(
  k: "originDay" | "originMonth" | "originYear",
  value: string,
) {
  if (value === "") return k === "originYear" ? null : undefined;
  return +value;
}

const NO_DATE_KEY = "9999-99-99";
const NO_TIME_KEY = "99:99";

function dateSortKey(date?: string | null): string {
  return date && date.length > 0 ? date : NO_DATE_KEY;
}

function timeSortKey(time?: string | null): string {
  return time && time.length > 0 ? time : NO_TIME_KEY;
}

export function compareDateTimeAsc(
  dateA?: string | null,
  timeA?: string | null,
  dateB?: string | null,
  timeB?: string | null,
): number {
  const dateDiff = dateSortKey(dateA).localeCompare(dateSortKey(dateB));
  if (dateDiff !== 0) return dateDiff;
  return timeSortKey(timeA).localeCompare(timeSortKey(timeB));
}

export function compareDailyTasksByTime(a: DailyTask, b: DailyTask): number {
  return (
    compareDateTimeAsc(a.dueDate, a.reminderTime, b.dueDate, b.reminderTime) ||
    a.sortOrder - b.sortOrder ||
    a.createdAt - b.createdAt ||
    a.title.localeCompare(b.title)
  );
}

export function compareTodosByTime(a: TodoItem, b: TodoItem): number {
  const aDone = a.status === "completed" ? 1 : 0;
  const bDone = b.status === "completed" ? 1 : 0;
  if (aDone !== bDone) return aDone - bDone;
  return (
    compareDateTimeAsc(a.dueDate, a.dueTime, b.dueDate, b.dueTime) ||
    a.createdAt - b.createdAt ||
    a.title.localeCompare(b.title)
  );
}
