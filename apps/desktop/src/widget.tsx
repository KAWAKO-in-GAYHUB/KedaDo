import { BrandIcon } from "./BrandIcon";
import { useEffect, useState, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { day, transition } from "./model";
import { useAppearance } from "./theme/useAppearance";
import { useWidget } from "./widgetOptions";
import {
  todayRows,
  monthRows,
  shiftMonth,
  type WidgetData,
} from "./widgetModel";
import "./widget.css";
function Widget() {
  useAppearance(true);
  const { options: o, change, error } = useWidget();
  const [data, set] = useState<WidgetData>(),
    [picked, pick] = useState(""),
    [message, report] = useState(""),
    [busy, lock] = useState(false);
  useEffect(() => {
    let version = 0;
    const refresh = async () => {
      const n = ++version;
      try {
        const d = await invoke<WidgetData>("widget_read");
        if (version === n) set(d);
      } catch (e) {
        report(String(e));
      }
    };
    const stops = ["kedado://data-changed", "kedado://day-rollover"].map((e) =>
      listen(e, refresh),
    );
    void refresh();
    return () => {
      version++;
      stops.forEach((s) => s.then((fn) => fn()));
    };
  }, []);
  const today = day(data?.hour ?? 0),
    date = picked || today;
  const month = useMemo(
    () => (o?.view === "month" && data ? monthRows(data, date, today) : null),
    [data, date, today, o?.view],
  );
  if (!data || !o) return <small>{message || error}</small>;
  const rows = todayRows(data, today);
  async function check(row: (typeof rows)[number]) {
    if (!data || busy) return;
    lock(true);
    report("");
    try {
      const op =
        row.kind === "dailyTasks"
          ? transition(row.item, day(data.hour), data.hour, undefined, data.holidays)
          : null;
      await invoke("widget_check", {
        id: row.item.id,
        kind: row.kind,
        version: row.item.updatedAt,
        target: op?.target ?? "",
        next: op?.item.dueDate ?? "",
      });
    } catch (e) {
      report(String(e));
      set(await invoke<WidgetData>("widget_read"));
    } finally {
      lock(false);
    }
  }
  return (
    <article data-opacity={o.opacity}>
      <header>
        <strong
          className={o.locked ? "" : "move"}
          onMouseDown={(e) => {
            if (!o.locked && e.button === 0) void change("drag");
          }}
        >
          <BrandIcon />
          <span>
            {month ? "月历" : "今日清单"} ·{" "}
            {month ? date.slice(0, 7) : today.slice(5)}
          </span>
        </strong>
        <button onClick={() => change("view", month ? "list" : "month")}>
          {month ? "清单" : "月历"}
        </button>
        <button
          title={o.locked ? "解锁后可拖动微件" : "锁定后仍可调整大小"}
          onClick={() => change("lock", o.locked ? "0" : "1")}
        >
          {o.locked ? "解锁位置" : "锁定位置"}
        </button>
        <button aria-label="隐藏微件" onClick={() => change("hide")}>
          ×
        </button>
      </header>
      {(message || error) && <small>{message || error}</small>}
      {month ? (
        <>
          <header>
            <button
              aria-label="上月"
              onClick={() => pick(shiftMonth(date, -1))}
            >
              ‹
            </button>
            <button onClick={() => pick("")}>今天</button>
            <button aria-label="下月" onClick={() => pick(shiftMonth(date, 1))}>
              ›
            </button>
          </header>
          <div className="days">
            {[..."一二三四五六日"].map((x) => (
              <small key={x}>{x}</small>
            ))}
            {month.cells.map((c) => (
              <button
                key={c.date}
                className={[
                  c.inCurrentMonth ? "" : "outside",
                  c.isToday ? "today" : "",
                  c.date === date ? "chosen" : "",
                ].join(" ")}
                onClick={() => pick(c.date)}
                title={c.lunarFullText}
              >
                {c.day}
                {c.reminders.length > 0 && <i />}
                <small className={c.statutoryBadge || c.subLabelType}>
                  {c.statutoryBadge
                    ? c.statutoryBadge === "off"
                      ? "休"
                      : "班"
                    : c.subLabel}
                </small>
              </button>
            ))}
          </div>
          <div className="summary">
            <b>{date.slice(5)}</b>　{month.summary.join(" · ") || "暂无安排"}
          </div>
        </>
      ) : (
        <>
          <small className="remaining">
            {rows.filter((r) => !r.done).length} 项待完成
          </small>
          {rows.map((r) => (
            <label key={r.kind + r.item.id}>
              <input
                type="checkbox"
                checked={r.done}
                disabled={busy || (r.kind === "dailyTasks" && r.done)}
                onChange={() => check(r)}
              />
              <span>{r.item.title}</span>
              <small
                data-tone={
                  r.kind === "todos"
                    ? "todo"
                    : r.label.startsWith("逾期")
                      ? "overdue"
                      : undefined
                }
              >
                {r.label}
              </small>
            </label>
          ))}
          {!rows.length && <p>今天暂无安排</p>}
        </>
      )}
    </article>
  );
}
createRoot(document.getElementById("root")!).render(<Widget />);
