import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { canUndoCatchup, create, monthView, transition, type Data } from "../src/model";
import { DESKTOP_TUTORIAL_STEPS } from "../src/TutorialModal";
import {
  DailyTaskSchema,
  SyncPushPayloadSchema,
  TodoItemSchema,
} from "@kedado/shared";
const date = "2026-12-25";
it("matches the Rust wire fixture including special days and tombstones", () => {
  const payload = JSON.parse(
    readFileSync(new URL("./sync.json", import.meta.url), "utf8"),
  );
  expect(SyncPushPayloadSchema.parse(payload)).toEqual(payload);
});
it("checks overdue once then today, allows same-day undo", () => {
  const task = DailyTaskSchema.parse(
    create("dailyTasks", "晨跑", "2026-12-21"),
  );
  const first = transition(task, date, 0);
  expect(first.target).toBe("2026-12-21");
  expect(first.item.dueDate).toBe(date);
  const second = transition(first.item, date, 0);
  expect(second.item.dueDate).toBe("2026-12-26");
  const log = {
    id: task.id + ":" + date,
    taskId: task.id,
    targetDate: date,
    completedAt: new Date(2026, 11, 25, 12).getTime(),
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
  };
  expect(transition(second.item, date, 0, log).item.dueDate).toBe(date);
  expect(() => transition(second.item, "2026-12-26", 0, log)).toThrow();
});
it("links 42 calendar cells with overrides and events", () => {
  const todo = TodoItemSchema.parse(create("todos", "聚餐", date));
  const data: Data = {
    dirty: 0,
    todos: [todo],
    specialDays: [],
    dailyTasks: [],
    dailyTaskLogs: [],
    hour: 0,
    url: "",
    cursor: "",
    theme: "",
    holidays: {
      2026: {
        region: "CN",
        year: 2026,
        updatedAt: date,
        source: "test",
        days: { [date]: { type: "work", name: "调班", date } },
      },
    },
  };
  const cells = monthView(data, date, date).cells;
  expect(cells).toHaveLength(42);
  expect(cells.find((x) => x.isToday)).toMatchObject({
    statutoryBadge: "work",
    reminders: [{ id: todo.id }],
  });
});
it("supports custom repeat rules (workday/weekly/monthly) and non-repeat-day catchup undo", () => {
  const workday = DailyTaskSchema.parse({
    ...create("dailyTasks", "工作日站会", "2026-09-30"),
    repeatType: "workday",
  });
  const doneBeforeHoliday = transition(workday, "2026-09-30", 0);
  expect(doneBeforeHoliday.item.dueDate).toBe("2026-10-08");

  const overdueWorkday = { ...workday, dueDate: "2026-10-09" };
  const sundayCatchup = transition(overdueWorkday, "2026-10-11", 0);
  expect(sundayCatchup.target).toBe("2026-10-09");
  expect(sundayCatchup.item.dueDate).toBe("2026-10-12");

  const catchupLog = {
    id: workday.id + ":2026-10-09",
    taskId: workday.id,
    targetDate: "2026-10-09",
    completedAt: new Date(2026, 9, 11, 10).getTime(),
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
  };
  expect(
    canUndoCatchup(sundayCatchup.item, [catchupLog], "2026-10-11", 0),
  ).toBe(true);
  expect(
    transition(sundayCatchup.item, "2026-10-11", 0, catchupLog).item.dueDate,
  ).toBe("2026-10-09");

  const monthly = DailyTaskSchema.parse({
    ...create("dailyTasks", "月底对账", "2026-01-31"),
    repeatType: "monthly",
    repeatMonthDay: 31,
  });
  expect(transition(monthly, "2026-01-31", 0).item.dueDate).toBe("2026-02-28");

  expect(DESKTOP_TUTORIAL_STEPS.length).toBeGreaterThanOrEqual(5);
  expect(DESKTOP_TUTORIAL_STEPS[0].title).toContain("每日清单");
});
