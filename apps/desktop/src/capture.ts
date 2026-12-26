import { addDays, type TodoPriority } from "@kedado/shared";
import { create, schemas, type Kind } from "./model";

const relative: Record<string, number> = { 今天: 0, 明天: 1, 后天: 2 };
const levels: Record<string, TodoPriority> = {
  "!高": "high",
  "!中": "medium",
  "!低": "low",
};
export function parseQuick(text: string, kind: Kind, today: string) {
  let date = today,
    time: string | null = null,
    priority: TodoPriority = "none",
    hasDate = false;
  const tags: string[] = [],
    chips: string[] = [];
  // Only consume complete tokens. Unsupported metadata stays in the title.
  const title = text
    .trim()
    .replace(/\S+/gu, (token) => {
      if (!hasDate && Object.hasOwn(relative, token)) {
        date = addDays(today, relative[token]);
        hasDate = true;
      } else if (!time && /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(token)) {
        time = token.padStart(5, "0");
      } else if (kind === "todos" && /^#[^#\s]{1,32}$/.test(token)) {
        if (tags.includes(token.slice(1))) return "";
        tags.push(token.slice(1));
      } else if (
        kind === "todos" &&
        priority === "none" &&
        Object.hasOwn(levels, token)
      ) {
        priority = levels[token];
      } else return token;
      chips.push(token);
      return "";
    })
    .trim();
  if (!title || !chips.length)
    return {
      title: text.trim(),
      date: today,
      time: null,
      priority: "none" as const,
      tags: [],
      chips: [],
    };
  return {
    title: title.replace(/\s+/gu, " "),
    date,
    time,
    priority,
    tags,
    chips,
  };
}
export function quickItem(text: string, kind: Kind, today: string) {
  const { title, date, time, priority, tags } = parseQuick(text, kind, today);
  if (!title || title.length > 200) throw Error("标题需要 1 至 200 个字符");
  const item = create(kind, title, date);
  const rules = time ? [{ triggerType: "on_time", offsetValue: 0 }] : [];
  if (kind === "dailyTasks")
    return schemas.dailyTasks.parse({
      ...item,
      reminderTime: time,
      reminders: rules,
    });
  if (kind === "specialDays")
    return schemas.specialDays.parse({
      ...item,
      defaultReminderTime: time ?? "09:00",
      countdownReminders: rules,
    });
  return schemas.todos.parse({
    ...item,
    dueTime: time,
    isAllDay: !time,
    tags,
    priority,
    reminders: rules,
  });
}
export function quickTheme(theme: string) {
  return theme === "light" || theme === "dark" ? theme : "system";
}
