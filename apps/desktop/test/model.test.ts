import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  canUndoCatchup,
  compareDailyTasksByTime,
  compareTodosByTime,
  create,
  monthView,
  transition,
  type Data,
} from "../src/model";
import { monthRows, todayRows } from "../src/widgetModel";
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

it("sorts daily tasks, todos, and today widget rows chronologically (date, hour, minute; timed before untimed; pending before completed)", () => {
  const dailyTasks = [
    DailyTaskSchema.parse({
      ...create("dailyTasks", "无提醒今日", "2026-12-25"),
      reminderTime: null,
      createdAt: 1,
    }),
    DailyTaskSchema.parse({
      ...create("dailyTasks", "晚间复盘", "2026-12-25"),
      reminderTime: "21:30",
      createdAt: 2,
    }),
    DailyTaskSchema.parse({
      ...create("dailyTasks", "晨跑", "2026-12-25"),
      reminderTime: "07:15",
      createdAt: 3,
    }),
    DailyTaskSchema.parse({
      ...create("dailyTasks", "昨日逾期晚", "2026-12-24"),
      reminderTime: "20:00",
      createdAt: 4,
    }),
    DailyTaskSchema.parse({
      ...create("dailyTasks", "昨日逾期早", "2026-12-24"),
      reminderTime: "08:00",
      createdAt: 5,
    }),
  ];
  expect([...dailyTasks].sort(compareDailyTasksByTime).map((t) => t.title)).toEqual([
    "昨日逾期早",
    "昨日逾期晚",
    "晨跑",
    "晚间复盘",
    "无提醒今日",
  ]);

  const todos = [
    TodoItemSchema.parse({
      ...create("todos", "收集箱", "2026-12-25"),
      dueDate: null,
      dueTime: null,
      createdAt: 1,
    }),
    TodoItemSchema.parse({
      ...create("todos", "已完成早项", "2026-12-25"),
      dueTime: "07:00",
      status: "completed",
      createdAt: 2,
    }),
    TodoItemSchema.parse({
      ...create("todos", "今日全天", "2026-12-25"),
      dueTime: null,
      createdAt: 3,
    }),
    TodoItemSchema.parse({
      ...create("todos", "今日下午", "2026-12-25"),
      dueTime: "14:30",
      createdAt: 4,
    }),
    TodoItemSchema.parse({
      ...create("todos", "今日早会", "2026-12-25"),
      dueTime: "09:00",
      createdAt: 5,
    }),
    TodoItemSchema.parse({
      ...create("todos", "昨日待办", "2026-12-24"),
      dueTime: "18:00",
      createdAt: 6,
    }),
  ];
  expect([...todos].sort(compareTodosByTime).map((t) => t.title)).toEqual([
    "昨日待办",
    "今日早会",
    "今日下午",
    "今日全天",
    "收集箱",
    "已完成早项",
  ]);

  const rows = todayRows(
    {
      dailyTasks,
      dailyTaskLogs: [],
      todos,
      specialDays: [],
      hour: 0,
      holidays: {},
    },
    date,
  );
  expect(rows.map((r) => r.item.title)).toEqual([
    "昨日逾期早",
    "昨日逾期晚",
    "晨跑",
    "今日早会",
    "今日下午",
    "晚间复盘",
    "无提醒今日",
    "今日全天",
    "已完成早项",
  ]);

  // 时间优先于 sortOrder；今日已完成每日任务保留在底部已完成区；showOnWidget=false / archived / upcoming 被过滤
  const doneDaily = DailyTaskSchema.parse({
    ...create("dailyTasks", "今日已打卡早项", "2026-12-26"),
    reminderTime: "06:30",
    sortOrder: 0,
    createdAt: 10,
  });
  const lateLowSort = DailyTaskSchema.parse({
    ...create("dailyTasks", "高权重晚项", "2026-12-25"),
    reminderTime: "22:00",
    sortOrder: 0,
    createdAt: 11,
  });
  const earlyHighSort = DailyTaskSchema.parse({
    ...create("dailyTasks", "低权重早项", "2026-12-25"),
    reminderTime: "07:00",
    sortOrder: 99,
    createdAt: 12,
  });
  const hiddenTodo = TodoItemSchema.parse({
    ...create("todos", "隐藏待办", "2026-12-25"),
    dueTime: "08:00",
    showOnWidget: false,
    createdAt: 13,
  });
  const upcomingDaily = DailyTaskSchema.parse({
    ...create("dailyTasks", "未来任务", "2026-12-27"),
    reminderTime: "06:00",
    createdAt: 14,
  });

  const rows2 = todayRows(
    {
      dailyTasks: [doneDaily, lateLowSort, earlyHighSort, upcomingDaily],
      dailyTaskLogs: [
        {
          id: `${doneDaily.id}:${date}`,
          taskId: doneDaily.id,
          targetDate: date,
          completedAt: 1000,
          createdAt: 1000,
          updatedAt: 1000,
          deletedAt: null,
        },
      ],
      todos: [hiddenTodo],
      specialDays: [],
      hour: 0,
      holidays: {},
    },
    date,
  );
  expect(rows2.map((r) => [r.item.title, r.done])).toEqual([
    ["低权重早项", false],
    ["高权重晚项", false],
    ["今日已打卡早项", true],
  ]);

  // 月历视图查看非今日日期时，每日任务摘要也按时间升序排列
  const futureA = DailyTaskSchema.parse({
    ...create("dailyTasks", "未来晚项", "2026-12-28"),
    reminderTime: "20:00",
    createdAt: 1,
  });
  const futureB = DailyTaskSchema.parse({
    ...create("dailyTasks", "未来早项", "2026-12-28"),
    reminderTime: "08:30",
    createdAt: 2,
  });
  const mRows = monthRows(
    {
      dailyTasks: [futureA, futureB],
      dailyTaskLogs: [],
      todos: [],
      specialDays: [],
      hour: 0,
      holidays: {},
    },
    "2026-12-28",
    date,
  );
  expect(mRows.summary).toEqual(["未来早项", "未来晚项"]);
});
