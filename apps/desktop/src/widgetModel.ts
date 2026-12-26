import {
  evaluateDailyTaskState,
  formatDailyRepeatRule,
  formatDateStr,
} from "@kedado/shared";
import { mergeHolidays, monthView, type Data } from "./model";
export type WidgetData = Pick<
  Data,
  "dailyTasks" | "dailyTaskLogs" | "todos" | "specialDays" | "hour" | "holidays"
>;
export function todayRows(d: WidgetData, today: string) {
  const done = new Set(
    d.dailyTaskLogs
      .filter((l) => l.deletedAt === null && l.targetDate === today)
      .map((l) => l.taskId),
  );
  const holidayOverrides = mergeHolidays(d.holidays);
  const tasks = d.dailyTasks
    .filter((t) => !t.isArchived && t.deletedAt === null)
    .map((t) =>
      evaluateDailyTaskState(t, today, {
        completedTodayLog: done.has(t.id),
        holidayOverrides,
      }),
    )
    .filter((x) => x.state !== "upcoming")
    .sort(
      (a, b) =>
        b.overdueDays - a.overdueDays || a.task.sortOrder - b.task.sortOrder,
    );
  const todos = d.todos.filter(
    (t) => t.dueDate === today && t.deletedAt === null && t.showOnWidget,
  );
  return [
    ...tasks.map((x) => ({
      item: x.task,
      done: x.completedToday,
      kind: "dailyTasks" as const,
      label: x.overdueDays
        ? "逾期 " + x.overdueDays + " 天"
        : formatDailyRepeatRule(x.task),
    })),
    ...todos.map((t) => ({
      item: t,
      done: t.status === "completed",
      kind: "todos" as const,
      label: t.dueTime || "待办",
    })),
  ];
}
export function monthRows(data: WidgetData, date: string, today: string) {
  const cells = monthView(
    {
      ...data,
      todos: data.todos.filter((t) => t.showOnWidget),
      specialDays: data.specialDays.filter((s) => s.showOnWidget),
    },
    date,
    today,
  ).cells;
  const titles =
    cells.find((c) => c.date === date)?.reminders.map((e) => e.title) ?? [];
  const daily =
    date === today
      ? todayRows(data, today)
          .filter((r) => r.kind === "dailyTasks")
          .map((r) => r.item.title)
      : data.dailyTasks
          .filter((t) => !t.isArchived && t.deletedAt === null && t.dueDate === date)
          .map((t) => t.title);
  return { cells, summary: [...daily, ...titles] };
}
export function shiftMonth(date: string, delta: number) {
  const d = new Date(+date.slice(0, 4), +date.slice(5, 7) - 1 + delta, 1);
  return formatDateStr(d.getFullYear(), d.getMonth() + 1, 1);
}
