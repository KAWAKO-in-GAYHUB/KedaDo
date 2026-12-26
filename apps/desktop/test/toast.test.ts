import { it, expect } from "vitest";
import {
  DailyTaskSchema,
  TodoItemSchema,
  SpecialDaySchema,
} from "@kedado/shared";
import { quickItem } from "../src/capture";
import { transition } from "../src/model";
import { schedule } from "../src/schedule";
import { toastRoute } from "../src/toastAction";

const date = "2026-12-25";
const now = new Date(2026, 11, 25, 8).getTime();
const daily = DailyTaskSchema.parse(
  quickItem("09:00 喝水", "dailyTasks", "2026-12-23"),
);
const todo = TodoItemSchema.parse(quickItem("10:30 写报告", "todos", date));
const special = SpecialDaySchema.parse(
  quickItem("11:00 周年", "specialDays", date),
);
const data = {
  dailyTasks: [daily],
  todos: [todo],
  specialDays: [special],
  dailyTaskLogs: [],
  hour: 0,
};
const { events } = schedule(data, now);
const [d, t, s] = events;
it("carries the shared event date, including an overdue daily source", () => {
  expect(d).toMatchObject({
    kind: "dailyTasks",
    sourceId: daily.id,
    targetDate: date,
    sourceDueDate: "2026-12-23",
  });
  expect(t).toMatchObject({
    kind: "todos",
    sourceId: todo.id,
    targetDate: date,
  });
  expect(s).toMatchObject({
    kind: "specialDays",
    sourceId: special.id,
    targetDate: date,
  });
});
it("opens the correct editor or today for a summary or removed source", () => {
  for (const target of [d, t, s]) {
    expect(toastRoute({ action: "details", target }, data, now)).toEqual({
      view: "details",
      kind: target.kind,
      id: target.sourceId,
      stale: false,
    });
  }
  expect(toastRoute({ action: "details", target: null }, data, now)).toEqual({
    view: "today",
    missing: false,
  });
  expect(
    toastRoute({ action: "details", target: t }, { ...data, todos: [] }, now),
  ).toEqual({ view: "today", missing: true });
});
it("uses the shared overdue transition and ignores an old notification after check-in", () => {
  const event = { action: "complete" as const, target: d };
  expect(toastRoute(event, data, now)).toMatchObject({
    view: "complete",
    operation: "check",
    item: daily,
  });
  const result = transition(daily, date, 0);
  expect(result.target).toBe("2026-12-23");
  expect(result.item.dueDate).toBe(date);
  expect(
    toastRoute(event, { ...data, dailyTasks: [result.item] }, now),
  ).toMatchObject({ view: "details", stale: true });
  expect(
    toastRoute(
      event,
      { ...data, dailyTasks: [{ ...daily, isArchived: true }] },
      now,
    ).view,
  ).toBe("details");
  expect(
    toastRoute(
      { ...event, target: { ...d, targetDate: "2026-12-26" } },
      data,
      now,
    ).view,
  ).toBe("details");
});
it("does not undo a completed todo, toggle a rescheduled one or check a special day", () => {
  const event = { action: "complete" as const, target: t };
  expect(toastRoute(event, data, now)).toMatchObject({
    view: "complete",
    operation: "toggle",
    item: todo,
  });
  for (const changed of [
    { ...todo, status: "completed" as const },
    { ...todo, dueDate: "2026-12-26" },
  ]) {
    expect(toastRoute(event, { ...data, todos: [changed] }, now)).toMatchObject(
      { view: "details", stale: true },
    );
  }
  expect(toastRoute({ ...event, target: s }, data, now).view).toBe("details");
  expect(toastRoute({ ...event, target: null }, data, now).view).toBe("today");
});
