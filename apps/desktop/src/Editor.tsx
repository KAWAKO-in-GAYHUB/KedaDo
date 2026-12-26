import { calendarPart, mergeHolidays, milestones } from "./model";
import { useEffect, useRef, useState } from "react";
import {
  nextDailyRepeatDate,
  resolveInitialDailyDueDate,
  type DailyRepeatType,
  type ReminderRule,
} from "@kedado/shared";
import type { HolidayYearSchedule } from "@kedado/holiday-data";
import type { Item } from "./model";

const WEEKDAY_OPTIONS: Array<{ day: number; label: string }> = [
  { day: 1, label: "一" },
  { day: 2, label: "二" },
  { day: 3, label: "三" },
  { day: 4, label: "四" },
  { day: 5, label: "五" },
  { day: 6, label: "六" },
  { day: 7, label: "日" },
];

function isoWeekdayOf(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return wd === 0 ? 7 : wd;
}

function Rules({
  rules,
  change,
  daily = false,
}: {
  rules: ReminderRule[];
  change: (r: ReminderRule[]) => void;
  daily?: boolean;
}) {
  return (
    <>
      {rules.map((r, i) => {
        const patch = (p: Partial<ReminderRule>) =>
          change(rules.map((x, j) => (j === i ? { ...x, ...p } : x)));
        return (
          <div className="line rule" key={i}>
            <select
              aria-label="提醒方式"
              value={r.triggerType}
              onChange={(e) =>
                patch({
                  triggerType: e.target.value as ReminderRule["triggerType"],
                  offsetValue:
                    e.target.value === "on_time" ? 0 : r.offsetValue || 1,
                })
              }
            >
              <option value="on_time">准时</option>
              <option value="before_minutes">提前分钟</option>
              <option value="before_hours">提前小时</option>
              {!daily && <option value="before_days">提前天数</option>}
            </select>
            {r.triggerType !== "on_time" && (
              <input
                aria-label="提前量"
                type="number"
                min="1"
                value={r.offsetValue}
                onChange={(e) => patch({ offsetValue: +e.target.value })}
              />
            )}
            {!daily && (
              <input
                aria-label="提醒时间"
                type="time"
                value={r.timeOfDay ?? ""}
                onChange={(e) =>
                  patch({ timeOfDay: e.target.value || undefined })
                }
              />
            )}
            <button
              type="button"
              aria-label="删除提醒规则"
              onClick={() => change(rules.filter((_, j) => j !== i))}
            >
              ×
            </button>
          </div>
        );
      })}
      <button
        className="link"
        onClick={() =>
          change([...rules, { triggerType: "on_time", offsetValue: 0 }])
        }
      >
        ＋ 添加提醒
      </button>
    </>
  );
}
export function Editor({
  item,
  save,
  action,
  close,
  status,
  today,
  holidays,
  completedToday = false,
  onDirtyChange,
  onDiscard,
}: {
  item: Item;
  save: (v: Item, base: Item) => void | Promise<void>;
  action: (a: string) => void;
  close: () => void;
  status: string;
  today?: string;
  holidays?: Record<number, HolidayYearSchedule>;
  completedToday?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onDiscard?: () => void;
}) {
  const baseRef = useRef(item);
  const [draft, set] = useState(item);
  const [dirty, setDirty] = useState(false);
  const [confirm, ask] = useState(false);
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;
  useEffect(() => () => onDirtyChangeRef.current?.(false), []);
  const [cachedWeekdays, setCachedWeekdays] = useState<number[]>(() =>
    "isArchived" in item && item.repeatWeekdays.length > 0
      ? item.repeatWeekdays
      : [isoWeekdayOf(today || ("dueDate" in item && item.dueDate) || "2026-01-01")],
  );
  const [cachedMonthDay, setCachedMonthDay] = useState<number>(() =>
    "isArchived" in item && item.repeatMonthDay
      ? item.repeatMonthDay
      : Number(((today || ("dueDate" in item && item.dueDate) || "2026-01-01")).slice(8, 10)),
  );
  const saving = status === "保存中";
  const patch = (p: Partial<Item>) => {
    const next = { ...draft, ...p } as Item;
    set(next);
    if (!dirty) {
      setDirty(true);
      onDirtyChange?.(true);
    }
  };
  const resetDraft = () => {
    if (onDiscard) {
      onDiscard();
      return;
    }
    set(item);
    setDirty(false);
    onDirtyChange?.(false);
  };
  const submitSave = () => {
    if (saving) return;
    void save(draft, baseRef.current);
  };
  function flag(label: string, k: keyof typeof draft | string) {
    const checked = Boolean(Reflect.get(draft, k));
    return (
      <label className="flag">
        <input
          type="checkbox"
          checked={checked}
          onChange={() => patch({ [k]: !checked })}
        />
        {label}
      </label>
    );
  }
  return (
    <>
      <div className="line">
        <b>条目详情</b>
        <small>{saving ? "保存中" : dirty ? "未保存" : status}</small>
        <button type="button" aria-label="关闭详情面板" onClick={close}>
          ×
        </button>
      </div>
      <div className="line editor-save-bar">
        <button
          type="button"
          className="primary"
          disabled={saving || (!dirty && status !== "未保存")}
          onClick={submitSave}
        >
          {saving ? "保存中…" : "保存"}
        </button>
        {(dirty || status === "未保存") && (
          <button type="button" disabled={saving} onClick={resetDraft}>
            放弃修改
          </button>
        )}
      </div>
      <label>
        标题
        <input
          maxLength={200}
          value={draft.title}
          onChange={(e) => patch({ title: e.target.value })}
        />
      </label>
      <label>
        备注
        <textarea
          rows={3}
          maxLength={5000}
          value={draft.notes}
          onChange={(e) => patch({ notes: e.target.value })}
        />
      </label>
      {"dueDate" in draft && (
        <label>
          日期
          <input
            type="date"
            value={draft.dueDate ?? ""}
            onChange={(e) => {
              if ("isArchived" in draft && !e.target.value) return;
              patch({ dueDate: e.target.value || null });
            }}
          />
        </label>
      )}
      {"isArchived" in draft && (
        <>
          <label>
            重复规则
            <select
              aria-label="重复规则"
              value={draft.repeatType ?? "daily"}
              onChange={(e) => {
                const nextType = e.target.value as DailyRepeatType;
                const refDate = today || draft.dueDate || "2026-01-01";
                const nextWeekdays =
                  nextType === "weekly"
                    ? cachedWeekdays.length > 0
                      ? cachedWeekdays
                      : [isoWeekdayOf(refDate)]
                    : [];
                const nextMonthDay =
                  nextType === "monthly"
                    ? cachedMonthDay || Number(refDate.slice(8, 10))
                    : null;
                const nextRule = {
                  repeatType: nextType,
                  repeatWeekdays: nextWeekdays,
                  repeatMonthDay: nextMonthDay,
                };
                const mergedHolidays = mergeHolidays(holidays);
                const nextDueDate =
                  today && (!draft.dueDate || draft.dueDate >= today)
                    ? completedToday
                      ? nextDailyRepeatDate(today, nextRule, mergedHolidays)
                      : resolveInitialDailyDueDate(today, nextRule, mergedHolidays)
                    : draft.dueDate || refDate;
                patch({
                  ...nextRule,
                  dueDate: nextDueDate,
                });
              }}
            >
              <option value="daily">每日重复（默认）</option>
              <option value="workday">工作日重复（自动避开法定调休）</option>
              <option value="weekly">自定义每周重复</option>
              <option value="monthly">每月指定日期重复</option>
            </select>
          </label>
          {draft.repeatType === "workday" && (
            <small className="repeat-hint">
              法定节假日自动跳过，调休补班日自动包含。
            </small>
          )}
          {draft.repeatType === "weekly" && (
            <div className="repeat-block">
              <small>选择每周重复日（至少选 1 天）</small>
              <div className="weekday-picker" role="group" aria-label="每周重复日">
                {WEEKDAY_OPTIONS.map(({ day: d, label }) => {
                  const selected = draft.repeatWeekdays.includes(d);
                  return (
                    <button
                      type="button"
                      key={d}
                      className={selected ? "active" : ""}
                      aria-pressed={selected}
                      onClick={() => {
                        if (selected && draft.repeatWeekdays.length <= 1) return;
                        const nextWeekdays = selected
                          ? draft.repeatWeekdays.filter((x) => x !== d)
                          : [...draft.repeatWeekdays, d].sort((a, b) => a - b);
                        setCachedWeekdays(nextWeekdays);
                        const nextRule = {
                          repeatType: "weekly" as const,
                          repeatWeekdays: nextWeekdays,
                          repeatMonthDay: null,
                        };
                        const mergedHolidays = mergeHolidays(holidays);
                        const nextDueDate =
                          today && (!draft.dueDate || draft.dueDate >= today)
                            ? completedToday
                              ? nextDailyRepeatDate(today, nextRule, mergedHolidays)
                              : resolveInitialDailyDueDate(
                                  today,
                                  nextRule,
                                  mergedHolidays,
                                )
                            : draft.dueDate;
                        patch({
                          repeatWeekdays: nextWeekdays,
                          repeatMonthDay: null,
                          dueDate: nextDueDate,
                        });
                      }}
                    >
                      周{label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {draft.repeatType === "monthly" && (
            <label>
              每月重复日 · 遇小月自动顺延至月末
              <select
                aria-label="每月重复日"
                value={draft.repeatMonthDay ?? cachedMonthDay}
                onChange={(e) => {
                  const monthDay = Number(e.target.value);
                  setCachedMonthDay(monthDay);
                  const nextRule = {
                    repeatType: "monthly" as const,
                    repeatWeekdays: [],
                    repeatMonthDay: monthDay,
                  };
                  const mergedHolidays = mergeHolidays(holidays);
                  const nextDueDate =
                    today && (!draft.dueDate || draft.dueDate >= today)
                      ? completedToday
                        ? nextDailyRepeatDate(today, nextRule, mergedHolidays)
                        : resolveInitialDailyDueDate(today, nextRule, mergedHolidays)
                      : draft.dueDate;
                  patch({
                    repeatWeekdays: [],
                    repeatMonthDay: monthDay,
                    dueDate: nextDueDate,
                  });
                }}
              >
                {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                  <option key={d} value={d}>
                    每月 {d} 号
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            提醒时间
            <input
              type="time"
              value={draft.reminderTime ?? ""}
              onChange={(e) => patch({ reminderTime: e.target.value || null })}
            />
          </label>
          <button onClick={() => action("archive")}>
            {draft.isArchived ? "恢复任务" : "归档任务"}
          </button>
        </>
      )}
      {"priority" in draft && (
        <>
          <label>
            截止时间 · 留空为全天
            <input
              type="time"
              value={draft.dueTime ?? ""}
              onChange={(e) =>
                patch({
                  dueTime: e.target.value || null,
                  isAllDay: !e.target.value,
                })
              }
            />
          </label>
          <label>
            优先级
            <select
              value={draft.priority}
              onChange={(e) =>
                patch({ priority: e.target.value as typeof draft.priority })
              }
            >
              {["none", "low", "medium", "high"].map((x, i) => (
                <option key={x} value={x}>
                  {["无", "低", "中", "高"][i]}
                </option>
              ))}
            </select>
          </label>
          <label>
            标签 · 逗号分隔
            <input
              defaultValue={draft.tags.join(", ")}
              onChange={(e) =>
                patch({
                  tags: e.target.value
                    .split(/[,，]/)
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
            />
          </label>
        </>
      )}
      {"reminders" in draft ? (
        <>
          <h4>提醒规则</h4>
          <Rules
            daily={"isArchived" in draft}
            rules={draft.reminders}
            change={(reminders) => patch({ reminders })}
          />
        </>
      ) : (
        <>
          <div className="line">
            <select
              value={draft.type}
              onChange={(e) =>
                patch({
                  type:
                    e.target.value === "birthday" ? "birthday" : "anniversary",
                })
              }
            >
              <option value="anniversary">纪念日</option>
              <option value="birthday">生日</option>
            </select>
            <select
              value={draft.calendarType}
              onChange={(e) =>
                patch({
                  calendarType: e.target.value === "solar" ? "solar" : "lunar",
                  isLeapMonth: false,
                })
              }
            >
              <option value="solar">公历</option>
              <option value="lunar">农历</option>
            </select>
          </div>
          <label>年（可空） / 月 / 日</label>
          <div className="line">
            {(["originYear", "originMonth", "originDay"] as const).map((k) => (
              <input
                key={k}
                type="number"
                defaultValue={draft[k] ?? ""}
                onBlur={(e) => {
                  if (k !== "originYear" && !e.target.value)
                    e.target.value = String(draft[k]);
                }}
                onChange={(e) => {
                  const n = calendarPart(k, e.target.value);
                  if (n !== undefined) patch({ [k]: n });
                }}
              />
            ))}
          </div>
          {draft.calendarType === "lunar" && flag("闰月", "isLeapMonth")}
          <label>
            默认提醒时间
            <input
              type="time"
              value={draft.defaultReminderTime}
              onChange={(e) => patch({ defaultReminderTime: e.target.value })}
            />
          </label>
          {flag("倒数日", "enableCountdown")}
          {draft.enableCountdown && (
            <Rules
              rules={draft.countdownReminders}
              change={(countdownReminders) => patch({ countdownReminders })}
            />
          )}
          {flag("累计日", "enableCumulative")}
          {draft.enableCumulative && (
            <>
              {flag("包含起始日", "cumulativeIncludeStartDay")}
              <label>
                间隔天数
                <input
                  type="number"
                  min="1"
                  value={draft.cumulativeIntervalDays ?? ""}
                  onChange={(e) =>
                    patch({ cumulativeIntervalDays: +e.target.value || null })
                  }
                />
              </label>
              <label>
                里程碑 · 逗号分隔
                <input
                  defaultValue={draft.cumulativeMilestones.join(",")}
                  onChange={(e) =>
                    patch({ cumulativeMilestones: milestones(e.target.value) })
                  }
                />
              </label>
              <Rules
                rules={draft.cumulativeReminders}
                change={(cumulativeReminders) => patch({ cumulativeReminders })}
              />
            </>
          )}
        </>
      )}
      <hr />
      <button
        className="danger"
        onClick={() => (confirm ? action("delete") : ask(true))}
      >
        {confirm ? "确认删除" : "删除条目"}
      </button>
      {confirm && <button onClick={() => ask(false)}>取消</button>}
    </>
  );
}
