import { useState, useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
type Prefs = {
  hotkey: string;
  registered: boolean;
  autostart: boolean;
  silent: boolean;
  exit_on_close: boolean;
  dnd: boolean;
  pause: number;
};
export function desktopAction(action: string, value = "") {
  return invoke<void>("desktop_action", { action, value });
}
export function DesktopSettings() {
  const [prefs, set] = useState<Prefs>();
  const [key, setKey] = useState<string>();
  const [msg, message] = useState("");
  function load() {
    invoke<Prefs>("desktop_state")
      .then(set)
      .catch((e) => message(String(e)));
  }
  useEffect(() => {
    load();
    const stop = listen("kedado://preferences", load);
    return () => {
      stop.then((f) => f());
    };
  }, []);
  async function act(name: string, value = "") {
    try {
      await desktopAction(name, value);
      if (name === "hotkey") setKey(undefined);
      message(name === "test" ? "已请求发送测试通知" : "已保存");
      load();
    } catch (e) {
      message(String(e));
    }
  }
  if (!prefs) return <section>{msg || "读取桌面设置…"}</section>;
  function toggle(
    name: "silent" | "autostart" | "dnd" | "exit_on_close",
    title: string,
  ) {
    return (
      <label className="flag">
        <input
          type="checkbox"
          checked={prefs![name]}
          onChange={(e) => act(name, e.target.checked ? "1" : "0")}
        />
        {title}
      </label>
    );
  }
  const paused = prefs.pause > Date.now();
  return (
    <section>
      <h3>桌面与通知</h3>
      {toggle("autostart", "开机自启")}
      {toggle("silent", "开机时静默启动到托盘")}
      {toggle("exit_on_close", "关闭主窗口时直接退出（关闭此项则隐藏到托盘）")}
      <label>快速录入快捷键</label>
      <div className="line">
        <input
          aria-label="快捷键"
          value={key ?? prefs.hotkey}
          onChange={(e) => setKey(e.target.value)}
        />
        <button
          className="primary"
          onClick={() => act("hotkey", key ?? prefs.hotkey)}
        >
          注册
        </button>
      </div>
      {!prefs.registered && (
        <small className="danger">
          快捷键未注册，可能已被占用，请更换组合。
        </small>
      )}
      {toggle("dnd", "免打扰 · 暂停所有计划提醒")}
      <button onClick={() => act("pause", paused ? "0" : "1")}>
        {paused
          ? "取消暂停 · 至 " + new Date(prefs.pause).toLocaleTimeString()
          : "暂停提醒 1 小时"}
      </button>
      <button onClick={() => act("test")}>发送测试通知</button>
      {msg && <p role="status">{msg}</p>}
    </section>
  );
}
