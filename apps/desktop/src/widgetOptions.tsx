import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
type Options = {
  visible: boolean;
  mode: string;
  view: string;
  locked: boolean;
  opacity: number;
};
export function useWidget() {
  const [options, set] = useState<Options>(),
    [error, report] = useState("");
  useEffect(() => {
    const load = () =>
      invoke<Options>("widget_options")
        .then(set)
        .catch((e) => report(String(e)));
    const stop = listen("kedado://widget-options", load);
    void load();
    return () => {
      stop.then((fn) => fn());
    };
  }, []);
  function change(action: string, value = "") {
    report("");
    return invoke("widget_action", { action, value }).catch((e) =>
      report(String(e)),
    );
  }
  return { options, change, error };
}
export function WidgetSettings() {
  const { options: o, change, error } = useWidget();
  return (
    <section>
      <h3>桌面微件</h3>
      {o && (
        <>
          <button className="active" onClick={() => change("toggle")}>
            {o.visible ? "隐藏" : "显示"}桌面微件
          </button>
          <button onClick={() => change("reset")}>重置微件位置</button>
          <label>
            显示模式
            <select
              value={o.mode}
              onChange={(e) => change("mode", e.target.value)}
            >
              <option value="topmost">置顶悬浮</option>
              <option value="desktop">桌面底层贴片</option>
              <option value="edge_dock">贴边自动隐藏</option>
            </select>
          </label>
          {o.mode === "edge_dock" && (
            <small>
              拖到屏幕左、右或顶部后移开鼠标即可收起。移回原边缘展开。
            </small>
          )}
          <label>
            背景不透明度 · {o.opacity}%
            <input
              type="range"
              min="35"
              max="100"
              step="5"
              value={o.opacity}
              onChange={(e) => change("opacity", e.target.value)}
            />
          </label>
          <label className="flag">
            <input
              type="checkbox"
              checked={o.locked}
              onChange={(e) => change("lock", e.target.checked ? "1" : "0")}
            />
            锁定位置（仍可调整大小）
          </label>
        </>
      )}
      {error}
    </section>
  );
}
