import { it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { DailyTaskSchema, TodoItemSchema } from "@kedado/shared";
import { quickItem } from "../src/capture";
import { mix, tokens } from "../src/theme/tokens";
import { template, diff } from "../src/mcp";
import { todayRows, monthRows, shiftMonth } from "../src/widgetModel";
import {
  toastRoute,
  revealFallback,
  type ToastAction,
} from "../src/toastAction";
const date = "2026-12-25";
const task = DailyTaskSchema.parse(quickItem("写日记", "dailyTasks", date));
const todo = TodoItemSchema.parse(quickItem("整理资料", "todos", date));
const data = {
  dailyTasks: [task],
  todos: [todo],
  dailyTaskLogs: [],
  hour: 0,
  specialDays: [],
  holidays: {},
};
it("has six distinct palettes and a safe dynamic accent fallback", () => {
  const colors = new Set();
  for (const skin of ["minimal", "material_you", "soft_journal"] as const) {
    for (const dark of [false, true]) {
      const palette = tokens(skin, dark, null);
      colors.add(palette.paper);
      expect(palette.a).not.toBe(palette.paper);
      expect(tokens(skin, dark, "invalid")).toEqual(palette);
    }
  }
  expect(colors.size).toBe(6);
  expect(mix("#000000", "#ffffff", 0.5)).toBe("#808080");
  expect(tokens("material_you", true, "#ff0000").a).not.toBe(
    tokens("material_you", true, "#0000ff").a,
  );
});
it("builds masked templates and scopes the diff to one entry", () => {
  const url = "https://sync.example.org";
  for (const mode of ["http", "stdio", "openapi"] as const)
    expect(JSON.stringify(template(mode, url))).toContain(
      "YOUR_KEDADO_API_KEY",
    );
  expect(template("http", url)).toMatchObject({
    mcpServers: { kedado: { url: url + "/mcp" } },
  });
  expect(template("stdio", url, "bridge.js")).toMatchObject({
    mcpServers: {
      kedado: {
        command: "node",
        args: ["bridge.js"],
        env: { KEDADO_SERVER_URL: url },
      },
    },
  });
  expect(template("openapi", url)).toMatchObject({
    url: url + "/api/v1/openapi.json",
  });
  expect(diff(null, { url })).not.toContain("- ");
  expect(diff({ url: "已隐藏" }, { url })).toContain('-   "url": "已隐藏"');
  expect(diff(null, { url })).toContain('+   "url": "' + url + '"');
});
it("orders overdue tasks first, respects widget visibility and renders a 42-day month", () => {
  const d = {
    ...data,
    dailyTasks: [
      task,
      { ...task, id: "a", isArchived: true },
      { ...task, id: "b", dueDate: "2026-12-20" },
      { ...task, id: "c", dueDate: "2027-01-01" },
    ],
    todos: [
      todo,
      { ...todo, id: "d", showOnWidget: false },
      { ...todo, id: "e", dueDate: null },
    ],
  };
  expect(todayRows(d, date).map((r) => r.item.id)).toEqual([
    "b",
    task.id,
    todo.id,
  ]);
  const month = monthRows(data, date, date);
  expect(month.cells).toHaveLength(42);
  expect(month.summary).toContain(task.title);
  expect(month.summary).toContain(todo.title);
  expect(shiftMonth(date, 1)).toBe("2027-01-01");
});
it("reveals stale and deleted completion targets, leaving successful actions hidden", () => {
  const action: ToastAction = {
    action: "complete",
    target: { kind: "todos", sourceId: todo.id, targetDate: date },
  };
  expect(revealFallback(action, toastRoute(action, data))).toBe(false);
  expect(
    revealFallback(action, toastRoute(action, { ...data, todos: [] })),
  ).toBe(true);
  expect(
    revealFallback(
      action,
      toastRoute(action, {
        ...data,
        todos: [{ ...todo, status: "completed" }],
      }),
    ),
  ).toBe(true);
});
it("limits the widget to isolated commands and event listeners", () => {
  const cap = JSON.parse(
    readFileSync(
      new URL("../src-tauri/capabilities/widget.json", import.meta.url),
      "utf8",
    ),
  );
  expect(cap.windows).toEqual(["widget"]);
  expect(cap.permissions).toEqual([
    "core:event:allow-listen",
    "core:event:allow-unlisten",
    "widget-only",
  ]);
  const scope = readFileSync(
    new URL("../src-tauri/permissions/desktop.toml", import.meta.url),
    "utf8",
  )
    .split('identifier = "widget-only"')[1]
    .split("[[permission]]")[0];
  expect(scope).not.toMatch(/configure|mutate|synchronize|mcp_|credential/);
});
