import { BrandIcon } from "./BrandIcon";
import { useAppearance } from "./theme/useAppearance";
import { useEffect, useState, useRef } from "react";
import { createRoot } from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { day } from "./model";
import { quickItem, parseQuick } from "./capture";
import "./quick.css";
const kinds = ["todos", "dailyTasks", "specialDays"] as const;
const names = ["待办", "每日任务", "纪念日"];
const win = getCurrentWindow();
const preferences = () =>
  invoke<{ hour: number; theme: string }>("quick_preferences");
function Quick() {
  useAppearance();

  const [text, setText] = useState(""),
    [index, setIndex] = useState(0),
    [error, setError] = useState(""),
    [hour, setHour] = useState(0);
  const input = useRef<HTMLInputElement>(null),
    saving = useRef(false);
  const kind = kinds[index];
  function focus() {
    input.current?.focus();
    preferences()
      .then((p) => {
        setHour(p.hour);
      })
      .catch((e) => setError(String(e)));
  }
  useEffect(() => {
    focus();
    window.addEventListener("focus", focus);
    const stop = listen("kedado://quick-focus", focus);
    return () => {
      window.removeEventListener("focus", focus);
      stop.then((unlisten) => unlisten());
    };
  }, []);
  const preview = parseQuick(text, kind, day(hour));
  function cycle(step: number) {
    setIndex((i) => (i + step + 3) % 3);
    input.current?.focus();
  }
  async function submit(again: boolean) {
    if (saving.current || !text.trim()) return;
    saving.current = true;
    try {
      const item = quickItem(text, kind, day((await preferences()).hour));
      await invoke("quick_create", { kind, item });
      setText("");
      setError("");
      if (again) input.current?.focus();
      else await win.hide();
    } catch (e) {
      setError(String(e));
    } finally {
      saving.current = false;
    }
  }
  return (
    <section
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Escape") {
          e.preventDefault();
          void win.hide();
        }
        if (e.key === "Tab") {
          e.preventDefault();
          cycle(e.shiftKey ? -1 : 1);
        }
        if (e.key === "Enter") {
          e.preventDefault();
          void submit(e.shiftKey);
        }
      }}
    >
      <div>
        <BrandIcon />
        <button onClick={() => cycle(1)}>{names[index]} ⇥</button>
        <input
          ref={input}
          autoFocus
          value={text}
          maxLength={500}
          placeholder="明天 18:00 给老板发方案 #工作 !高"
          onChange={(e) => {
            if (!saving.current) setText(e.target.value);
            setError("");
          }}
        />
      </div>
      <div className="preview">
        {error ? (
          <small role="alert">{error}</small>
        ) : (
          preview.chips.map((s, i) => (
            <span
              key={i}
              data-tone={
                s.startsWith("#") || s.startsWith("!") ? "todo" : undefined
              }
            >
              {s}
            </span>
          ))
        )}
        {!error && preview.chips.length > 0 && <small>{preview.title}</small>}
      </div>
      <footer>
        <kbd>Tab</kbd> 切换类型　<kbd>Enter</kbd> 保存　<kbd>Shift + Enter</kbd>{" "}
        连续录入　<kbd>Esc</kbd> 收起
      </footer>
    </section>
  );
}
createRoot(document.getElementById("root")!).render(<Quick />);
