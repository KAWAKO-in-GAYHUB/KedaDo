import { it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  ActionQueue,
  closeAfterDraft,
  prepareSync,
  syncFailure,
} from "../src/actions";
import { parseQuick, quickItem, quickTheme } from "../src/capture";
import { schedule } from "../src/schedule";
import {
  DailyTaskSchema,
  TodoItemSchema,
  SpecialDaySchema,
} from "@kedado/shared";
const today = "2026-12-31";
const now = new Date(2026, 11, 31, 8).getTime();
const empty = {
  hour: 0,
  dailyTasks: [],
  dailyTaskLogs: [],
  todos: [],
  specialDays: [],
};

it("extracts relative dates across the year, tags, time and priority", () => {
  expect(
    parseQuick("明天 18:00 给老板发方案 #工作 !高", "todos", today),
  ).toEqual({
    title: "给老板发方案",
    priority: "high",
    time: "18:00",
    tags: ["工作"],
    chips: ["明天", "18:00", "#工作", "!高"],
    date: "2027-01-01",
  });
  expect(quickItem("今天 9:30 开会 !中", "todos", today)).toMatchObject({
    title: "开会",
    dueDate: today,
    priority: "medium",
    dueTime: "09:30",
    isAllDay: false,
    reminders: [{ triggerType: "on_time" }],
  });
  expect(quickItem("后天 交周报", "todos", today)).toMatchObject({
    title: "交周报",
    dueDate: "2027-01-02",
    dueTime: null,
    isAllDay: true,
  });
});
it("preserves unknown and unsupported tokens in titles", () => {
  for (const s of [
    "明天要出门  25:61 !重要",
    "今天",
    "讨论 C# 项目",
    "29:59 # !一般",
  ]) {
    expect(parseQuick(s, "todos", today).title).toBe(s);
  }
  expect(
    quickItem("明天 08:00 朗读 #学习 !高", "dailyTasks", today),
  ).toMatchObject({
    dueDate: "2027-01-01",
    title: "朗读 #学习 !高",
    reminderTime: "08:00",
  });
  expect(quickItem("后天 12:30 相识", "specialDays", today)).toMatchObject({
    originYear: 2027,
    originMonth: 1,
    originDay: 2,
    defaultReminderTime: "12:30",
    countdownReminders: [{ triggerType: "on_time" }],
  });
  expect(() => quickItem("   ", "todos", today)).toThrow();
});
it("maps a 14-day horizon, retaining stable IDs through title changes", () => {
  const task = DailyTaskSchema.parse(
    quickItem("09:30 阅读", "dailyTasks", today),
  );
  const data = { ...empty, dailyTasks: [task] };
  const { events } = schedule(data, now);
  expect(events).toHaveLength(14);
  expect(events[0]).toMatchObject({
    sourceId: task.id,
    triggerAt: new Date(2026, 11, 31, 9, 30).getTime(),
    title: "阅读",
  });
  expect(
    schedule(
      {
        ...data,
        dailyTasks: [
          {
            ...task,
            title: "改名",
            reminders: [...task.reminders, ...task.reminders],
          },
        ],
      },
      now,
    ).events.map((e) => e.id),
  ).toEqual(events.map((e) => e.id));
  expect(
    schedule({ ...data, dailyTasks: [{ ...task, isArchived: true }] }, now)
      .events,
  ).toHaveLength(0);
});
it("maps catch-up, completion and tray totals", () => {
  const todo = TodoItemSchema.parse(quickItem("07:30 开会", "todos", today));
  const old = DailyTaskSchema.parse(
    quickItem("晨跑", "dailyTasks", "2026-12-28"),
  );
  const plan = schedule({ ...empty, todos: [todo], dailyTasks: [old] }, now);
  expect(plan.events).toHaveLength(1);
  expect(plan.summary).toContain("今日待完成 1 · 逾期 1");
  expect(schedule({ ...empty, todos: [todo] }, now + 1).events).toHaveLength(0);
  expect(
    schedule({ ...empty, todos: [{ ...todo, status: "completed" }] }, now)
      .events,
  ).toHaveLength(0);
});
it("keeps countdown and cumulative notifications separate at one instant", () => {
  const item = SpecialDaySchema.parse(
    quickItem("09:00 纪念日", "specialDays", today),
  );
  const special = {
    ...item,
    originYear: 2025,
    enableCumulative: true,
    cumulativeMilestones: [365],
    cumulativeReminders: item.countdownReminders,
  };
  const { events } = schedule({ ...empty, specialDays: [special] }, now);
  expect(events).toHaveLength(2);
  expect(new Set(events.map((x) => x.id)).size).toBe(2);
  expect(events[0].triggerAt).toBe(events[1].triggerAt);
});
it("restricts the quick window to creation and UI events", () => {
  const config = JSON.parse(
    readFileSync(
      new URL("../src-tauri/capabilities/quick-add.json", import.meta.url),
      "utf8",
    ),
  );
  expect(config.windows).toEqual(["quick-add"]);
  expect(config.permissions.sort()).toEqual([
    "core:event:allow-listen",
    "core:event:allow-unlisten",
    "core:window:allow-hide",
    "quick-create",
  ]);
  const scope = readFileSync(
    new URL("../src-tauri/permissions/desktop.toml", import.meta.url),
    "utf8",
  ).split('identifier = "quick-create"')[1];
  expect(scope).toContain(
    'commands.allow = ["quick_preferences", "quick_create"]',
  );
});
it("acknowledges after save or defers a protected draft before discard", async () => {
  const queue = new ActionQueue();
  const replies: string[] = [];
  const reply = async (action: string) => {
    replies.push(action);
  };
  await closeAfterDraft(
    queue,
    async () => {
      replies.push("saved");
    },
    reply,
  );
  expect(replies).toEqual(["saved", "close_done"]);
  await expect(
    closeAfterDraft(
      queue,
      async () => {
        throw Error("invalid");
      },
      reply,
    ),
  ).rejects.toThrow("invalid");
  expect(replies.at(-1)).toBe("close_deferred");
  await queue.discard(() => {});
  expect(replies.at(-1)).toBe("close_done");
});
it("flushes valid drafts before sync and keeps errors non-blocking", async () => {
  const failed = vi.fn(),
    order: string[] = [];
  await prepareSync(async () => {
    await Promise.resolve();
    order.push("saved");
  }, failed);
  order.push("sync");
  expect(order).toEqual(["saved", "sync"]);
  expect(failed).not.toHaveBeenCalled();
  await prepareSync(() => {
    throw Error("conflict");
  }, failed);
  expect(failed).toHaveBeenCalledOnce();
  const show = vi.fn(),
    report = vi.fn();
  await syncFailure("offline", false, report, show);
  expect(show).not.toHaveBeenCalled();
  await syncFailure("offline", true, report, show);
  expect(show).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledWith("offline");
});
it("honors explicit themes and collapses repeated tag chips", () => {
  expect(["light", "dark", "system", ""].map(quickTheme)).toEqual([
    "light",
    "dark",
    "system",
    "system",
  ]);
  const result = parseQuick("明天 发方案 #工作 #工作 #设计", "todos", today);
  expect(result.chips).toEqual(["明天", "#工作", "#设计"]);
  expect(result.tags).toEqual(["工作", "设计"]);
  expect(result.title).toBe("发方案");
});
