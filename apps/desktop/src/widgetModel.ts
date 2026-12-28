import {
  evaluateDailyTaskState,
  formatDailyRepeatRule,
  formatDateStr,
  type DailyTask,
  type TodoItem,
} from "@kedado/shared";
import {
  compareDailyTasksByTime,
  compareDateTimeAsc,
  compareTodosByTime,
  mergeHolidays,
  monthView,
  type Data,
} from "./model";
export type WidgetData = Pick<
  Data,
  "dailyTasks" | "dailyTaskLogs" | "todos" | "specialDays" | "hour" | "holidays"
>;
export type TodayRow =
  | { item: DailyTask; done: boolean; kind: "dailyTasks"; label: string }
  | { item: TodoItem; done: boolean; kind: "todos"; label: string };
export function todayRows(d: WidgetData, today: string): TodayRow[] {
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
    .sort((a, b) => compareDailyTasksByTime(a.task, b.task));
  const todos = d.todos
    .filter((t) => t.dueDate === today && t.deletedAt === null && t.showOnWidget)
    .sort(compareTodosByTime);

  const combined: Array<{
    row: TodayRow;
    sortDate: string | null;
    sortTime: string | null;
    sortOrder: number;
    createdAt: number;
  }> = [
    ...tasks.map((x) => {
      const baseLabel = x.overdueDays
        ? "逾期 " + x.overdueDays + " 天"
        : formatDailyRepeatRule(x.task);
      const label = x.task.reminderTime
        ? x.overdueDays
          ? `${baseLabel} · ${x.task.reminderTime}`
          : x.task.reminderTime
        : baseLabel;
      const row: TodayRow = {
        item: x.task,
        done: x.completedToday,
        kind: "dailyTasks",
        label,
      };
      return {
        row,
        sortDate: x.completedToday ? today : x.task.dueDate,
        sortTime: x.task.reminderTime,
        sortOrder: x.task.sortOrder,
        createdAt: x.task.createdAt,
      };
    }),
    ...todos.map((t) => {
      const row: TodayRow = {
        item: t,
        done: t.status === "completed",
        kind: "todos",
        label: t.dueTime || "待办",
      };
      return {
        row,
        sortDate: t.dueDate,
        sortTime: t.dueTime,
        sortOrder: 0,
        createdAt: t.createdAt,
      };
    }),
  ];

  combined.sort(
    (a, b) =>
      Number(a.row.done) - Number(b.row.done) ||
      compareDateTimeAsc(a.sortDate, a.sortTime, b.sortDate, b.sortTime) ||
      a.sortOrder - b.sortOrder ||
      a.createdAt - b.createdAt,
  );

  return combined.map((entry) => entry.row);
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
          .sort(compareDailyTasksByTime)
          .map((t) => t.title);
  return { cells, summary: [...daily, ...titles] };
}
export function shiftMonth(date: string, delta: number) {
  const d = new Date(+date.slice(0, 4), +date.slice(5, 7) - 1 + delta, 1);
  return formatDateStr(d.getFullYear(), d.getMonth() + 1, 1);
}
