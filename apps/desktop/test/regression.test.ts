import { describe, it, expect, vi } from "vitest";
import { DailyTaskSchema } from "@kedado/shared";
import { readFileSync } from "node:fs";
import {
  ActionQueue,
  SyncGate,
  draftValue,
  savedConfig,
  type Draft,
} from "../src/actions";
import {
  create,
  canUndoCatchup,
  latestLog,
  calendarPart,
  milestones,
} from "../src/model";
const today = "2026-12-25";
const base = DailyTaskSchema.parse(create("dailyTasks", "阅读", today));
const draft: Draft = {
  kind: "dailyTasks",
  base,
  item: { ...base, title: "读书" },
};
describe("草稿恢复", () => {
  it("only rebases a version-only update", () => {
    expect(draftValue(draft, { ...base, updatedAt: 3 })).toMatchObject({
      title: "读书",
      updatedAt: 3,
    });
    expect(() =>
      draftValue(draft, { ...base, updatedAt: 3, notes: "远端" }),
    ).toThrow("内容已变化");
    expect(() => draftValue(draft, undefined)).toThrow("删除");
  });
  it.each(["切换条目", "切页", "关窗"])(
    "invalid draft can be discarded to resume %s once",
    async () => {
      const q = new ActionQueue();
      const action = vi.fn(),
        report = vi.fn(),
        clear = vi.fn();
      await q.enqueue(
        () =>
          q.proceed(() => {
            draftValue({ ...draft, item: { ...base, title: "" } }, base);
          }, action),
        report,
      );
      expect(action).not.toHaveBeenCalled();
      expect(report).toHaveBeenCalledOnce();
      await q.enqueue(() => q.discard(clear), report);
      await q.enqueue(() => q.discard(clear), report);
      expect(action).toHaveBeenCalledOnce();
    },
  );
  it.each(["删除", "归档", "关闭编辑器"])(
    "%s bypasses failed flush and cancels stale continuation",
    async () => {
      const q = new ActionQueue(),
        stale = vi.fn(),
        action = vi.fn(),
        sync = vi.fn(),
        report = vi.fn();
      await q.enqueue(
        () =>
          q.proceed(() => {
            throw Error("冲突");
          }, stale),
        report,
      );
      await q.enqueue(sync, report);
      await q.enqueue(() => q.discard(() => {}, action), report);
      expect(stale).not.toHaveBeenCalled();
      expect(action).toHaveBeenCalledOnce();
      expect(sync).toHaveBeenCalledOnce();
    },
  );
});
it("holds busy across a duplicate sync and releases on error", async () => {
  const gate = new SyncGate(),
    busy = vi.fn(),
    duplicate = vi.fn();
  let finish!: () => void;
  const first = gate.start(
    () =>
      new Promise<void>((r) => {
        finish = r;
      }),
    busy,
  );
  await gate.start(duplicate, busy);
  expect(duplicate).not.toHaveBeenCalled();
  expect(busy.mock.calls).toEqual([[true]]);
  finish();
  await first;
  await expect(
    gate.start(async () => {
      throw Error("offline");
    }, busy),
  ).rejects.toThrow("offline");
  expect(busy.mock.calls).toEqual([[true], [false], [true], [false]]);
});
it("uses server normalized settings even when the previous saved URL was identical", () => {
  expect(savedConfig("https://example.com")).toEqual({
    url: "https://example.com",
    key: "",
    migrate: false,
  });
});
it("does not turn transient blanks into invalid month/day or zero milestones", () => {
  expect(calendarPart("originYear", "")).toBeNull();
  expect(calendarPart("originMonth", "")).toBeUndefined();
  expect(calendarPart("originDay", "")).toBeUndefined();
  expect(calendarPart("originDay", "23")).toBe(23);
  expect(milestones(" 100, , ，0，-1,3.5,NaN,Infinity,100001,520 ")).toEqual([
    100, 520,
  ]);
});
it("orders logs deterministically and restricts catch-up undo", () => {
  const log = {
    id: "log",
    taskId: base.id,
    targetDate: "2026-12-23",
    createdAt: 1,
    updatedAt: 2,
    completedAt: new Date(2026, 11, 25, 12).getTime(),
    deletedAt: null,
  };
  const logs = [
    log,
    { ...log, targetDate: "2026-12-24" },
    { ...log, updatedAt: 1, targetDate: today },
    { ...log, updatedAt: 10, completedAt: log.completedAt - 1 },
  ];
  expect(latestLog(logs).targetDate).toBe("2026-12-24");
  expect(canUndoCatchup(base, logs, today, 0)).toBe(true);
  expect(canUndoCatchup(base, [{ ...log, targetDate: today }], today, 0)).toBe(
    false,
  );
  expect(
    canUndoCatchup({ ...base, dueDate: "2026-12-26" }, logs, today, 0),
  ).toBe(false);
  expect(
    canUndoCatchup(
      base,
      [{ ...log, completedAt: log.completedAt - 86400000 }],
      today,
      0,
    ),
  ).toBe(false);
});
it("keeps UTF-8 and disallows inline styles", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  expect(read("./sync.json")).toContain("阅读清单");
  expect(read("../index.html")).not.toContain("style=");
  expect(read("../src/style.css")).toContain("theme/base.css");
  expect(read("../src/theme/base.css")).toMatch(/body\s*\{\s*margin:\s*0/);
  expect(
    JSON.parse(read("../src-tauri/tauri.conf.json")).app.security.csp,
  ).not.toContain("unsafe-inline");
});
