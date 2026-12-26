import { expandReminderEvents, evaluateDailyTaskState } from "@kedado/shared";
import { day, mergeHolidays, type Data, type Kind } from "./model";

export interface ToastTarget {
  kind: Kind;
  sourceId: string;
  targetDate: string;
  sourceDueDate?: string | null;
}
type Source = Pick<
  Data,
  "dailyTasks" | "todos" | "specialDays" | "hour" | "dailyTaskLogs"
> & { holidays?: Data["holidays"] };
export function schedule(data: Source, now = Date.now()) {
  const today = day(data.hour, now);
  const offset = -new Date(now).getTimezoneOffset();
  const end = now + 14 * 86400000;
  // Keep the catch-up interval when rebuilding immediately after wake or midnight.
  const start = now - 30 * 60000;
  const startDay = day(data.hour, start);
  const holidayOverrides = mergeHolidays(data.holidays);
  const list = expandReminderEvents({
    ...data,
    today: startDay,
    windowStartMs: start,
    windowEndMs: end - 1,
    tzOffsetMinutes: offset,
    horizonDays: 14,
    holidayOverrides,
  });
  const dailyDue = new Map(
    data.dailyTasks.map((task) => [task.id, task.dueDate]),
  );
  const events = new Map<
    string,
    ToastTarget & { id: string; title: string; triggerAt: number }
  >();
  for (const e of list) {
    const id = JSON.stringify([
      e.sourceType,
      e.sourceId,
      e.eventDate,
      e.triggerAtMs,
    ]);
    const kind =
      e.sourceType === "daily_task"
        ? "dailyTasks"
        : e.sourceType === "todo"
          ? "todos"
          : "specialDays";
    events.set(id, {
      id,
      kind,
      sourceId: e.sourceId,
      targetDate: e.eventDate,
      sourceDueDate: kind === "dailyTasks" ? dailyDue.get(e.sourceId) : null,
      title: e.title,
      triggerAt: e.triggerAtMs,
    });
  }
  let overdue = 0,
    pending = 0;
  for (const t of data.dailyTasks) {
    if (t.isArchived || t.deletedAt !== null) continue;
    const state = evaluateDailyTaskState(t, today, { holidayOverrides }).state;
    if (state === "overdue") overdue++;
    if (state === "due_today") pending++;
  }
  for (const t of data.todos) {
    if (t.deletedAt !== null || t.status !== "pending" || !t.dueDate) continue;
    if (t.dueDate === today) pending++;
    if (t.dueDate < today) overdue++;
  }
  return {
    events: [...events.values()],
    summary: "刻答清单 · 今日待完成 " + pending + " · 逾期 " + overdue,
  };
}
