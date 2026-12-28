import { BrandIcon } from "./BrandIcon";
import { Icon } from "./Icon";
import { ThemeControls } from "./theme/ThemeControls";
import { useAppearance } from "./theme/useAppearance";
import { WidgetSettings } from "./widgetOptions";
import { McpCenter } from "./McpCenter";
import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { listen } from "@tauri-apps/api/event";
import { toastRoute, revealFallback, type ToastAction } from "./toastAction";
import { schedule } from "./schedule";
import { DesktopSettings, desktopAction } from "./DesktopSettings";
import { invoke } from "@tauri-apps/api/core";
import {
  evaluateDailyTaskState,
  evaluateSpecialDay,
  formatDailyRepeatRule,
  formatDateStr,
} from "@kedado/shared";
import {
  create,
  day,
  mergeHolidays,
  monthView,
  canUndoCatchup,
  latestLog,
  transition,
  compareDailyTasksByTime,
  compareTodosByTime,
  type Data,
  type Kind,
  type Item,
} from "./model";
import {
  closeAfterDraft,
  prepareSync,
  syncFailure,
  ActionQueue,
  SyncGate,
  draftValue,
  savedConfig,
  type Draft,
  type Action,
} from "./actions";
import { Editor } from "./Editor";
import { TutorialModal } from "./TutorialModal";
import {
  AutoUpdateChecker,
  deriveUpdateSectionView,
  hasAvailableUpdate,
  type UpdateCheckResult,
  type UpdateProgressEvent,
} from "./updateCheck";
import "./style.css";

const nav = [
  "今日工作台",
  "每日清单",
  "非每日待办",
  "纪念日与生日",
  "月历",
  "设置",
];
const kinds: Kind[] = ["dailyTasks", "todos", "specialDays"];
const labels = ["每日任务", "待办", "纪念日 / 生日"];
function Config({
  data,
  busy,
  run,
  sync,
}: {
  data: Data;
  busy: boolean;
  run: (
    cmd: string,
    args: Record<string, unknown>,
  ) => Promise<string | undefined>;
  sync: (probe: boolean) => void;
}) {
  const [url, setUrl] = useState(data.url),
    [key, setKey] = useState(""),
    [migrate, setMigrate] = useState(false);
  return (
    <section>
      <h3>工作台偏好</h3>
      <label>
        每日换日时间
        <select
          value={data.hour}
          onChange={(e) =>
            run("settings", {
              theme: data.theme || "light",
              hour: +e.target.value,
            })
          }
        >
          {Array.from({ length: 24 }, (_, i) => (
            <option key={i} value={i}>
              {i}:00
            </option>
          ))}
        </select>
      </label>
      <hr />
      <h3>云端同步</h3>
      <label>
        服务地址 · 清空后保存可停用
        <input
          placeholder="https://"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            setMigrate(false);
          }}
        />
      </label>
      <label>
        API Key · 同服留空沿用系统凭据
        <input
          type="password"
          autoComplete="off"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
      </label>
      <label className="flag">
        <input
          type="checkbox"
          checked={migrate}
          onChange={(e) => setMigrate(e.target.checked)}
        />
        换服时允许迁移本机全部数据（含删除记录）
      </label>
      <button
        className="primary"
        onClick={() =>
          run("configure", { url, key, migrate }).then((normalized) => {
            if (normalized === undefined) return;
            const saved = savedConfig(normalized);
            setUrl(saved.url);
            setKey(saved.key);
            setMigrate(saved.migrate);
          })
        }
      >
        保存同步配置
      </button>
      <button
        disabled={busy || !data.url || url !== data.url || !!key}
        onClick={() => sync(true)}
      >
        测试已保存连接
      </button>
    </section>
  );
}
function UpdateSection({
  version,
  checking,
  installing,
  progress,
  info,
  manualChecked,
  onCheck,
  onInstall,
  onError,
}: {
  version: string;
  checking: boolean;
  installing: boolean;
  progress: UpdateProgressEvent | null;
  info: UpdateCheckResult | null;
  manualChecked: boolean;
  onCheck: () => void;
  onInstall: () => void;
  onError: (msg: string) => void;
}) {
  function openUrl(url: string) {
    invoke("open_release_url", { url }).catch((e) => onError(String(e)));
  }

  const view = deriveUpdateSectionView(info, manualChecked, installing, progress);

  return (
    <section>
      <h3>版本与更新</h3>
      <div className="line update-row">
        <b>当前版本：v{version}</b>
        {view.updateAvailable && info && (
          <span className="version-update-badge">
            有新版 v{info.latestVersion}
          </span>
        )}
        <button type="button" disabled={checking || installing} onClick={onCheck}>
          {checking ? "检查中…" : "检查更新"}
        </button>
      </div>
      {view.showPanel && info && (
        <div className="repeat-block" role="status" aria-live="polite">
          {view.updateAvailable ? (
            <>
              <small>
                发现新版本：v{info.latestVersion}（当前 v{info.currentVersion}）
              </small>
              {info.notes && <div className="update-notes">{info.notes}</div>}
              {installing && (
                <div className="update-progress">
                  <small>{view.progressText}</small>
                  {view.progressPercent !== null && (
                    <progress
                      value={view.progressPercent}
                      max={100}
                      aria-label="更新下载进度"
                    />
                  )}
                </div>
              )}
              {view.showPortableNotice && (
                <small>
                  当前为便携版，不支持软件内自动覆盖更新；如需一键更新可改用安装版。
                </small>
              )}
              <div className="line update-row">
                {view.canInApp && (
                  <button
                    type="button"
                    className="primary"
                    disabled={installing}
                    onClick={onInstall}
                  >
                    {installing ? "正在更新…" : "立即下载并更新"}
                  </button>
                )}
                <button
                  type="button"
                  className={view.githubButtonPrimary ? "primary" : undefined}
                  onClick={() => openUrl(info.releaseUrl)}
                >
                  前往 GitHub 下载新版
                </button>
              </div>
            </>
          ) : (
            <div className="line update-row">
              <small>
                {info.status === "no_release"
                  ? "当前已是最新版本（GitHub 暂未发布正式版本包）"
                  : `当前已是最新版本（v${info.currentVersion}）`}
              </small>
              <button
                type="button"
                className="link"
                onClick={() => openUrl(info.releaseUrl)}
              >
                前往 GitHub 仓库
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function App() {
  const appearance = useAppearance();
  function appearanceChange(skin: string, material: string) {
    invoke("set_appearance", { skin, material }).catch((e) =>
      setMessage(String(e)),
    );
  }

  const [data, setData] = useState<Data & { revision: number }>(),
    [page, setPage] = useState(0),
    [selected, setSelected] = useState<{ kind: Kind; id: string }>(),
    [picked, setPicked] = useState(""),
    [kind, setKind] = useState<Kind>("dailyTasks"),
    [title, setTitle] = useState(""),
    [msg, setMessage] = useState(""),
    [status, setStatus] = useState(""),
    [clock, setClock] = useState(Date.now()),
    [busy, setBusy] = useState(false),
    [tutorialOpen, setTutorialOpen] = useState(false),
    [syncMismatch, setSyncMismatch] = useState(""),
    [editorDirty, setEditorDirty] = useState(false),
    [lastAutoSyncError, setLastAutoSyncError] = useState(""),
    [version, setVersion] = useState("0.1.2"),
    [settingsTab, setSettingsTab] = useState<"general" | "appearance">(
      "general",
    ),
    [checkingUpdate, setCheckingUpdate] = useState(false),
    [installingUpdate, setInstallingUpdate] = useState(false),
    [updateProgress, setUpdateProgress] = useState<UpdateProgressEvent | null>(
      null,
    ),
    [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null),
    [manualUpdateChecked, setManualUpdateChecked] = useState(false);
  const updateChecker = useRef<AutoUpdateChecker | null>(null);
  const installingUpdateRef = useRef(false);
  function startInstallUpdate() {
    if (installingUpdateRef.current) return;
    installingUpdateRef.current = true;
    setInstallingUpdate(true);
    setUpdateProgress({ stage: "checking", downloaded: 0, total: null });
    invoke("install_update")
      .catch((e) => {
        setMessage("自动更新失败：" + String(e));
      })
      .finally(() => {
        installingUpdateRef.current = false;
        setInstallingUpdate(false);
        setUpdateProgress(null);
      });
  }
  const toastRow = useRef<HTMLDivElement>(null);
  const [locate, setLocate] = useState(0);
  useEffect(() => {
    if (locate) toastRow.current?.scrollIntoView({ block: "nearest" });
  }, [locate]);
  const [syncVersion, setSyncVersion] = useState(0);
  const current = useRef<Data | undefined>(undefined);
  const pending = useRef<Draft | undefined>(undefined);
  const selectedRef = useRef<{ kind: Kind; id: string } | undefined>(undefined);
  const autoSyncTimer = useRef<number>(0),
    lastFocusSyncAt = useRef<number>(0),
    syncPausedByMismatch = useRef(false),
    editorDirtyRef = useRef(false),
    queue = useRef(new ActionQueue()),
    gate = useRef(new SyncGate());
  editorDirtyRef.current = editorDirty;
  selectedRef.current = selected;
  async function reload() {
    const d = await invoke<Data & { revision: number }>("read");
    current.current = d;
    setData(d);
  }
  function scheduleAutoSync(delayMs = 500) {
    if (!current.current?.url || syncPausedByMismatch.current) return;
    clearTimeout(autoSyncTimer.current);
    autoSyncTimer.current = window.setTimeout(() => {
      sync(false, false, true);
    }, delayMs);
  }
  useEffect(() => {
    invoke<string>("app_version")
      .then((v) => {
        if (v) setVersion(v);
      })
      .catch(() => {});
    const checker = new AutoUpdateChecker({
      fetcher: () => invoke<UpdateCheckResult>("check_update"),
      onState: ({ checking, info, manualChecked }) => {
        setCheckingUpdate(checking);
        setUpdateInfo(info);
        setManualUpdateChecked(manualChecked);
      },
      onError: (message) => setMessage(message),
    });
    updateChecker.current = checker;
    checker.start();
    const refresh = () => {
      setClock(Date.now());
      enqueue(reload);
    };
    const onFocus = () => {
      const now = Date.now();
      if (
        current.current?.url &&
        !syncPausedByMismatch.current &&
        !editorDirtyRef.current &&
        now - lastFocusSyncAt.current >= 5000
      ) {
        lastFocusSyncAt.current = now;
        sync(false, false, true);
      }
    };
    const listeners = [
      listen<UpdateProgressEvent>("kedado://update-progress", (event) =>
        setUpdateProgress(event.payload),
      ),
      listen<ToastAction>("kedado://toast-action", (event) =>
        handleToast(event.payload),
      ),
      listen("kedado://data-changed", refresh),
      listen("kedado://day-rollover", refresh),
      listen("kedado://sync", () => sync(false, true, false)),
      listen<string>("kedado://error", (e) => setMessage(e.payload)),
      listen<number>("kedado://close", (event) => {
        enqueue(async () => {
          if (editorDirtyRef.current && !pending.current) {
            setMessage("当前条目有未保存修改，请先点击「保存」或「放弃修改」后再关闭");
            await desktopAction("close_deferred", String(event.payload));
            await desktopAction("reveal").catch(() => {});
            return;
          }
          await closeAfterDraft(queue.current, flushPending, (action) =>
            desktopAction(action, String(event.payload)),
          );
        });
      }),
    ];
    Promise.all(listeners)
      .then(() => desktopAction("ready"))
      .catch((e) => setMessage(String(e)))
      .finally(async () => {
        await enqueue(reload);
        if (current.current?.url && !syncPausedByMismatch.current) {
          sync(false, false, true);
        }
      });
    invoke<{ registered: boolean }>("desktop_state")
      .then((p) => {
        if (!p.registered)
          setMessage("快速录入快捷键注册失败，请在设置中更换组合");
      })
      .catch((e) => setMessage(String(e)));
    window.addEventListener("focus", onFocus);
    const interval = setInterval(() => setClock(Date.now()), 30000);
    const autoSyncInterval = setInterval(() => {
      if (
        current.current?.url &&
        !syncPausedByMismatch.current &&
        !editorDirtyRef.current
      ) {
        sync(false, false, true);
      }
    }, 15000);
    return () => {
      checker.stop();
      if (updateChecker.current === checker) updateChecker.current = null;
      clearInterval(interval);
      clearInterval(autoSyncInterval);
      clearTimeout(autoSyncTimer.current);
      window.removeEventListener("focus", onFocus);
      listeners.forEach((stop) => stop.then((f) => f()));
    };
  }, []);
  const today = day(data?.hour ?? 0, clock),
    date = picked || today;
  useEffect(() => {
    if (!data) return;
    let active = true;
    async function rebuild(snapshot: Data & { revision: number }) {
      const ok = await invoke<boolean>("sync_reminders", {
        ...schedule(snapshot),
        revision: snapshot.revision,
      });
      if (active && !ok) await enqueue(reload);
    }
    rebuild(data).catch((e) => setMessage("提醒更新失败：" + String(e)));
    return () => {
      active = false;
    };
  }, [data, today]);
  const cells = useMemo(
    () => (data ? monthView(data, date, today).cells : []),
    [data, date, today],
  );
  if (!data) return <main>{msg || "正在读取本地清单…"}</main>;
  const active =
    selected && data[selected.kind].find((x) => x.id === selected.id);
  function enqueue(fn: Action) {
    return queue.current.enqueue(fn, (e) => {
      setMessage(String(e));
      if (pending.current) setStatus("未保存");
    });
  }
  function clearDraft() {
    pending.current = undefined;
    setEditorDirty(false);
    setStatus("");
    setMessage("");
    setSyncVersion((x) => x + 1);
  }
  function discard(next?: Action) {
    return enqueue(() => queue.current.discard(clearDraft, next));
  }
  async function write(k: Kind, item: Item, action = "save", target = "") {
    await invoke("mutate", { kind: k, item, action, target });
    await reload();
    scheduleAutoSync();
  }
  async function flush() {
    const job = pending.current;
    if (!job) return;
    const live = () =>
      current.current![job.kind].find((x) => x.id === job.item.id);
    try {
      await write(job.kind, draftValue(job, live()));
    } catch (error) {
      if (!String(error).includes("条目已变动")) throw error;
      await reload();
      await write(job.kind, draftValue(job, live()));
    }
    const fresh = live();
    if (pending.current === job) {
      pending.current = undefined;
      setEditorDirty(false);
      setStatus("已保存");
      setSyncVersion((x) => x + 1);
    } else if (pending.current && fresh) pending.current.base = fresh;
    setMessage("");
  }
  function saveItem(item: Item, baseItem: Item) {
    const k = selected!.kind;
    const base = pending.current?.base ?? baseItem;
    pending.current = { kind: k, item, base };
    queue.current.reset();
    setStatus("保存中");
    void enqueue(flush);
  }
  async function flushPending() {
    while (pending.current) await flush();
  }
  function after(fn: Action) {
    return enqueue(() => queue.current.proceed(flushPending, fn));
  }
  function select(k?: Kind, item?: Item) {
    if (editorDirtyRef.current) {
      setMessage("当前条目有未保存修改，请先点击「保存」或「放弃修改」");
      return;
    }
    after(() => {
      setSelected(k && item ? { kind: k, id: item.id } : undefined);
      setEditorDirty(false);
      setStatus("");
    });
  }
  function navigate(i: number, nextSettingsTab?: "general" | "appearance") {
    if (editorDirtyRef.current) {
      setMessage("当前条目有未保存修改，请先点击「保存」或「放弃修改」");
      return;
    }
    after(() => {
      setPage(i);
      if (nextSettingsTab) setSettingsTab(nextSettingsTab);
      setSelected(undefined);
      setEditorDirty(false);
      setPicked("");
      setKind(kinds[i - 1] ?? "dailyTasks");
    });
  }
  async function run(cmd: string, args: Record<string, unknown>) {
    let url: string | undefined;
    await after(async () => {
      try {
        await invoke(cmd, args);
      } finally {
        await reload();
      }
      if (cmd === "configure") {
        syncPausedByMismatch.current = false;
        setSyncMismatch("");
        scheduleAutoSync(200);
      }
      url = current.current!.url;
      setMessage("设置已保存");
    });
    return url;
  }
  function sync(probe = false, tray = false, silent = false) {
    if (silent && syncPausedByMismatch.current) return;
    enqueue(async () => {
      await prepareSync(flushPending, () => setStatus("未保存"));
      void gate.current
        .start(async () => {
          if (!silent) setMessage("连接中…");
          try {
            if (!current.current?.url) {
              if (!silent) throw Error("请在设置中配置同步服务");
              return;
            }
            const res = await invoke<string>("synchronize", {
              probe,
              today: day(current.current.hour),
            });
            syncPausedByMismatch.current = false;
            setLastAutoSyncError("");
            if (!silent) setMessage(res);
          } catch (e) {
            const raw = String(e);
            const marker = "SYNC_SCHEMA_MISMATCH:";
            const idx = raw.indexOf(marker);
            if (idx >= 0) {
              syncPausedByMismatch.current = true;
              const detail = raw.slice(idx + marker.length).trim();
              setSyncMismatch(detail);
              setMessage("同步已暂停：服务端版本与客户端不匹配");
              await desktopAction("reveal").catch(() => {});
            } else if (silent) {
              setLastAutoSyncError(raw);
            } else {
              await syncFailure(e, tray, setMessage, () =>
                desktopAction("tray_sync_error"),
              );
            }
          } finally {
            await enqueue(async () => {
              await reload();
              if (!pending.current && !editorDirtyRef.current) {
                setSyncVersion((x) => x + 1);
              }
            });
          }
        }, setBusy)
        .catch((e) => {
          if (!silent) setMessage(String(e));
        });
    });
  }
  function handleToast(event: ToastAction) {
    // The listener is installed once. Resolve item versions and logical day at delivery,
    // including actions replayed before the first React snapshot has rendered.
    enqueue(async () => {
      try {
        await queue.current.proceed(flushPending, async () => {
          await reload();
          const route = toastRoute(event, current.current!);
          if (revealFallback(event, route)) await desktopAction("reveal");
          if (route.view === "complete") {
            await executeChange(route.kind, route.item, route.operation);
            return;
          }
          if (editorDirtyRef.current) {
            await desktopAction("reveal").catch(() => {});
            setMessage("当前条目有未保存修改，请先点击「保存」或「放弃修改」后再跳转提醒条目");
            return;
          }
          setClock(Date.now());
          setPicked("");
          setStatus("");
          setEditorDirty(false);
          setSyncVersion((x) => x + 1);
          if (route.view === "today") {
            setPage(0);
            setKind("dailyTasks");
            setSelected(undefined);
            setMessage(route.missing ? "提醒对应的条目已不存在" : "");
          } else {
            setPage(kinds.indexOf(route.kind) + 1);
            setKind(route.kind);
            setSelected({ kind: route.kind, id: route.id });
            setLocate((x) => x + 1);
            setMessage(route.stale ? "任务状态或日期已变化，未执行打卡。" : "");
          }
        });
      } catch (e) {
        await desktopAction("reveal");
        throw e;
      }
    });
  }
  async function executeChange(k: Kind, item: Item, action: string) {
    const live = current.current![k].find((x) => x.id === item.id);
    if (!live) throw Error("条目不存在");
    if ((action === "check" || action === "undo") && "isArchived" in live) {
      const log = latestLog(
        current.current!.dailyTaskLogs.filter((l) => l.taskId === live.id),
      );
      if (action === "undo" && !log) throw Error("没有可撤销记录");
      const op = transition(
        live,
        day(current.current!.hour),
        current.current!.hour,
        action === "undo" ? log : undefined,
        current.current!.holidays,
      );
      await write(k, op.item, op.action, op.target);
    } else await write(k, live, action);
    if (action === "delete" || action === "archive") {
      setSelected(undefined);
      setEditorDirty(false);
    } else if (
      !editorDirtyRef.current &&
      selectedRef.current?.kind === k &&
      selectedRef.current?.id === item.id
    ) {
      setSyncVersion((x) => x + 1);
    }
  }
  function change(k: Kind, item: Item, action: string) {
    const execute = () => executeChange(k, item, action);
    if (action === "delete" || action === "archive") {
      enqueue(async () => {
        // Keep valid edits made just before archiving. A rejected draft must not block the action.
        if (action === "archive" && pending.current) {
          try {
            await flush();
          } catch {
            await reload();
          }
        }
        await queue.current.discard(clearDraft, execute);
      });
    } else after(execute);
  }
  const events = cells.find((c) => c.date === date)?.reminders ?? [];
  const overview = page === 0 || page === 4;
  const holidayOverrides = mergeHolidays(data.holidays);
  const dailyBucket = (x: {
    task: { isArchived: boolean };
    state: "overdue" | "due_today" | "completed_today" | "upcoming";
  }) => {
    if (x.task.isArchived) return 3;
    if (x.state === "overdue" || x.state === "due_today") return 0;
    if (x.state === "completed_today") return 1;
    return 2;
  };
  const daily = data.dailyTasks
    .map((task) => {
      const logs = data.dailyTaskLogs.filter((l) => l.taskId === task.id);
      return {
        ...evaluateDailyTaskState(task, today, {
          completedTodayLog: logs.some(
            (l) => l.deletedAt === null && l.targetDate === today,
          ),
          holidayOverrides,
        }),
        undo: canUndoCatchup(task, logs, today, data.hour, data.holidays),
      };
    })
    .filter(
      (x) =>
        page === 1 ||
        (overview &&
          !x.task.isArchived &&
          (date === today ? x.state !== "upcoming" : x.task.dueDate === date)),
    )
    .sort(
      (a, b) =>
        dailyBucket(a) - dailyBucket(b) ||
        compareDailyTasksByTime(
          a.completedToday ? { ...a.task, dueDate: today } : a.task,
          b.completedToday ? { ...b.task, dueDate: today } : b.task,
        ),
    );
  const todos = data.todos
    .filter((t) => page === 2 || (overview && t.dueDate === date))
    .sort(compareTodosByTime);
  const special = data.specialDays.filter(
    (s) =>
      page === 3 ||
      (overview &&
        events.some(
          (e) =>
            e.kind !== "todo" &&
            (e.id === s.id || e.id.startsWith(s.id + ":m:")),
        )),
  );
  const board = data.specialDays
    .map((s) => evaluateSpecialDay(s, today))
    .filter((x) => x.countdown || x.cumulative)
    .sort(
      (a, b) =>
        Math.min(
          a.countdown?.daysRemaining ?? Infinity,
          a.cumulative?.nextMilestone?.daysRemaining ?? Infinity,
        ) -
        Math.min(
          b.countdown?.daysRemaining ?? Infinity,
          b.cumulative?.nextMilestone?.daysRemaining ?? Infinity,
        ),
    );
  const themeControls = appearance && (
    <ThemeControls
      prefs={appearance}
      change={appearanceChange}
      mode={(theme) => {
        invoke("settings", { theme, hour: data.hour }).catch((e) =>
          setMessage(String(e)),
        );
      }}
    />
  );
  const updateAvailable = hasAvailableUpdate(updateInfo);
  function row(
    k: Kind,
    item: Item,
    info: string,
    done = false,
    disabled = false,
    undo = false,
  ) {
    return (
      <div
        key={k + item.id}
        ref={active === item ? toastRow : undefined}
        className={"line row " + (active === item ? "active" : "")}
      >
        {"type" in item && (
          <span className="symbol" data-tone={item.type}>
            <Icon name={item.type === "birthday" ? "cake" : "heart"} />
          </span>
        )}
        {k !== "specialDays" && (
          <input
            aria-label={"完成 " + item.title}
            type="checkbox"
            checked={done}
            disabled={disabled}
            onChange={() =>
              change(
                k,
                item,
                k === "todos" ? "toggle" : done ? "undo" : "check",
              )
            }
          />
        )}
        <button className={done ? "done" : ""} onClick={() => select(k, item)}>
          {item.title}
        </button>
        {"priority" in item && (
          <div className="tags">
            {item.priority !== "none" && (
              <small data-tone="todo">
                {{ high: "高", medium: "中", low: "低" }[item.priority]}优先级
              </small>
            )}
            {item.tags.map((tag) => (
              <small key={tag} data-tone="todo">
                #{tag}
              </small>
            ))}
          </div>
        )}
        {info && (
          <small
            data-tone={
              "type" in item
                ? item.type
                : info.startsWith("逾期") ||
                    ("status" in item &&
                      !done &&
                      item.dueDate &&
                      item.dueDate < today)
                  ? "overdue"
                  : undefined
            }
          >
            {info}
          </small>
        )}
        {undo && !done && (
          <button className="link" onClick={() => change(k, item, "undo")}>
            撤销补卡
          </button>
        )}
      </div>
    );
  }
  function shift(n: number) {
    const d = new Date(+date.slice(0, 4), +date.slice(5, 7) - 1 + n, 1);
    setPicked(formatDateStr(d.getFullYear(), d.getMonth() + 1, 1));
  }
  const calendar = (
    <section className="calendar">
      <div className="line">
        <b>{date.slice(0, 7).replace("-", " 年 ")} 月</b>
        <button aria-label="上月" onClick={() => shift(-1)}>
          ‹
        </button>
        <button onClick={() => setPicked("")}>今天</button>
        <button aria-label="下月" onClick={() => shift(1)}>
          ›
        </button>
      </div>
      <div className="grid">
        {[..."一二三四五六日"].map((x) => (
          <small key={x}>{x}</small>
        ))}
        {cells.map((c) => (
          <button
            key={c.date}
            className={[
              c.inCurrentMonth ? "" : "muted",
              c.date === date ? "chosen" : "",
              c.isToday ? "today" : "",
            ].join(" ")}
            title={[
              c.lunarFullText,
              c.statutoryName,
              c.solarTerm,
              ...c.reminders.map((x) => x.title),
            ]
              .filter(Boolean)
              .join(" · ")}
            onClick={() => setPicked(c.date)}
          >
            {c.statutoryBadge && (
              <i className={c.statutoryBadge}>
                {c.statutoryBadge === "off" ? "休" : "班"}
              </i>
            )}
            {c.day}
            <small className={c.subLabelType}>{c.subLabel}</small>
            {c.reminders.length > 0 && <em />}
          </button>
        ))}
      </div>
    </section>
  );
  return (
    <div className="app" data-page={page}>
      <nav>
        <h2>
          <BrandIcon />
          刻答清单
        </h2>
        {nav.map((x, i) => (
          <button
            key={x}
            className={page === i ? "active" : ""}
            onClick={() => navigate(i)}
          >
            <Icon
              name={
                (
                  [
                    "today",
                    "daily",
                    "todo",
                    "gift",
                    "calendar",
                    "settings",
                  ] as const
                )[i]
              }
            />
            {x}
          </button>
        ))}
        <footer>
          <button
            type="button"
            className="tutorial-trigger"
            onClick={() => setTutorialOpen(true)}
          >
            <Icon name="help" />
            使用教程
          </button>
          <div className="footer-divider" aria-hidden="true" />
          <small
            className="pill"
            title={lastAutoSyncError ? `最近自动同步异常：${lastAutoSyncError}` : undefined}
          >
            <i />
            {busy
              ? "同步中"
              : !data.url
                ? "仅本机"
                : data.dirty
                  ? `待同步 ${data.dirty} 条`
                  : data.cursor
                    ? "已同步"
                    : "已配置"}
          </small>
          <button disabled={busy || !data.url} onClick={() => sync()}>
            <Icon name="sync" />
            手动同步
          </button>
          <div className="version-row">
            {updateAvailable ? (
              <button
                type="button"
                className="version-update-btn"
                title={`发现新版本 v${updateInfo.latestVersion}，点击前往版本与更新`}
                onClick={() => navigate(5, "general")}
              >
                <span>v{version}</span>
                <span className="version-update-badge">
                  有新版 v{updateInfo.latestVersion}
                </span>
              </button>
            ) : (
              <small className="version-tag">v{version}</small>
            )}
          </div>
        </footer>
      </nav>
      <main>
        <div className="line titlebar">
          <h2>{nav[page]}</h2>
          <small>
            <Icon name="calendar" />
            {date}
          </small>
        </div>
        {status === "未保存" && (
          <div className="notice" role="alert">
            草稿未保存，可修改重试或放弃草稿。
            <button onClick={() => discard()}>丢弃草稿并继续</button>
          </div>
        )}
        {msg && (
          <div className="notice" role="status">
            {msg}
            <button onClick={() => setMessage("")}>×</button>
          </div>
        )}
        {page === 5 ? (
          <>
            <div
              className="segments settings-tabs"
              role="tablist"
              aria-label="设置分类"
            >
              <button
                type="button"
                role="tab"
                aria-selected={settingsTab === "general"}
                onClick={() => setSettingsTab("general")}
              >
                常规
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={settingsTab === "appearance"}
                onClick={() => setSettingsTab("appearance")}
              >
                外观
              </button>
            </div>
            {settingsTab === "general" ? (
              <>
                <UpdateSection
                  version={version}
                  checking={checkingUpdate}
                  installing={installingUpdate}
                  progress={updateProgress}
                  info={updateInfo}
                  manualChecked={manualUpdateChecked}
                  onCheck={() => void updateChecker.current?.check(false)}
                  onInstall={startInstallUpdate}
                  onError={setMessage}
                />
                <DesktopSettings />
                <Config
                  data={{ ...data, theme: appearance?.mode || data.theme }}
                  busy={busy}
                  run={run}
                  sync={sync}
                />
                <McpCenter key={data.url} url={data.url} />
              </>
            ) : (
              <>
                {themeControls}
                <WidgetSettings />
              </>
            )}
          </>
        ) : (
          <>
            {page === 4 && calendar}
            <section>
              <form
                className="line"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (editorDirtyRef.current) {
                    setMessage("当前条目有未保存修改，请先点击「保存」或「放弃修改」");
                    return;
                  }
                  after(async () => {
                    const item = create(kind, title.trim(), date);
                    await write(kind, item);
                    setSelected({ kind, id: item.id });
                    setEditorDirty(false);
                    setStatus("已保存");
                    setTitle("");
                  });
                }}
              >
                <select
                  disabled={!overview}
                  value={kind}
                  onChange={(e) => setKind(e.target.value as Kind)}
                >
                  {kinds.map((k, i) => (
                    <option value={k} key={k}>
                      {labels[i]}
                    </option>
                  ))}
                </select>
                <input
                  required
                  maxLength={200}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="输入标题，回车添加"
                />
                <button className="primary">
                  <Icon name="plus" />
                  添加
                </button>
              </form>
              <div className={overview ? "scroller" : ""}>
                {daily.length > 0 && (
                  <h4>
                    每日清单 <span>{daily.length}</span>
                  </h4>
                )}
                {daily.map((x) => {
                  const repeatText = formatDailyRepeatRule(x.task);
                  const stateText = x.task.isArchived
                    ? "已归档"
                    : x.overdueDays
                      ? "逾期 " + x.overdueDays + " 天"
                      : x.completedToday
                        ? "今日已完成"
                        : x.state === "upcoming"
                          ? "下次 " + x.task.dueDate
                          : x.task.dueDate;
                  const infoParts = [
                    x.task.repeatType && x.task.repeatType !== "daily"
                      ? repeatText
                      : "",
                    stateText,
                    x.task.reminderTime ?? "",
                  ].filter(Boolean);
                  return row(
                    "dailyTasks",
                    x.task,
                    infoParts.join(" · "),
                    x.completedToday,
                    x.task.isArchived || x.state === "upcoming",
                    x.undo && !x.task.isArchived,
                  );
                })}
                {todos.length > 0 && (
                  <h4>
                    非每日待办 <span>{todos.length}</span>
                  </h4>
                )}
                {todos.map((t) =>
                  row(
                    "todos",
                    t,
                    [t.dueDate, t.dueTime].filter(Boolean).join(" · "),
                    t.status === "completed",
                  ),
                )}
                {special.length > 0 && (
                  <h4>
                    纪念日与生日 <span>{special.length}</span>
                  </h4>
                )}
                {special.map((s) =>
                  row(
                    "specialDays",
                    s,
                    (s.calendarType === "lunar" ? "农历 " : "公历 ") +
                      s.originMonth +
                      " 月 " +
                      s.originDay +
                      " 日",
                  ),
                )}
                {!daily.length && !todos.length && !special.length && (
                  <div className="empty">
                    <Icon name="todo" />
                    <span>{overview ? "这一天暂无安排" : "暂无条目"}</span>
                  </div>
                )}
              </div>
            </section>
            {page === 0 && calendar}
          </>
        )}
      </main>
      <aside>
        {active && selected ? (
          <Editor
            key={active.id + selected.kind + syncVersion}
            item={active}
            save={saveItem}
            today={today}
            holidays={data.holidays}
            onDirtyChange={setEditorDirty}
            onDiscard={() => discard()}
            completedToday={
              selected.kind === "dailyTasks" &&
              data.dailyTaskLogs.some(
                (l) =>
                  l.taskId === active.id &&
                  l.deletedAt === null &&
                  l.targetDate === today,
              )
            }
            close={() => {
              if (editorDirtyRef.current || status === "未保存") {
                setMessage("当前条目有未保存修改，请先点击「保存」或「放弃修改」");
                return;
              }
              select();
            }}
            action={(a) => change(selected.kind, active, a)}
            status={status}
          />
        ) : (
          <>
            <h3 className="board-heading">
              <Icon name="gift" />
              近期倒数与里程碑
            </h3>
            {!board.length && (
              <div className="empty board-empty">
                <Icon name="gift" />
                <b>暂无倒数或里程碑</b>
                <small>为生日或纪念日开启倒数或累计，在这里查看进度。</small>
              </div>
            )}
            {board.map(({ item, countdown, cumulative }) => (
              <button
                className="card"
                data-kind={item.type}
                key={item.id}
                onClick={() => select("specialDays", item)}
              >
                <b>
                  <span className="symbol" data-tone={item.type}>
                    <Icon name={item.type === "birthday" ? "cake" : "heart"} />
                  </span>
                  {item.title}
                </b>
                {countdown && (
                  <span className="countdown" data-tone={item.type}>
                    <span>
                      {countdown.nextOccurrenceDate}
                      {countdown.nextOrdinal !== null &&
                        countdown.nextOrdinal > 0 && (
                          <small>
                            {countdown.nextOrdinal}
                            {item.type === "birthday" ? " 岁" : " 周年"}
                          </small>
                        )}
                    </span>
                    <span>
                      {countdown.daysRemaining === 0 ? (
                        <strong>今天</strong>
                      ) : (
                        <>
                          还有 <strong>{countdown.daysRemaining}</strong> 天
                        </>
                      )}
                    </span>
                  </span>
                )}
                {cumulative && (
                  <small data-tone="cumulative">
                    {cumulative.elapsedDays >= 0
                      ? "已累计 " + cumulative.elapsedDays + " 天"
                      : cumulative.label}
                    {cumulative.nextMilestone && (
                      <span>
                        {" "}
                        · 距 {cumulative.nextMilestone.milestoneDays}{" "}
                        天里程碑还有 {cumulative.nextMilestone.daysRemaining} 天
                      </span>
                    )}
                  </small>
                )}
              </button>
            ))}
          </>
        )}
      </aside>
      <TutorialModal
        open={tutorialOpen}
        onClose={() => setTutorialOpen(false)}
        onNavigate={(target) => navigate(target)}
      />
      {syncMismatch && (
        <div
          className="tutorial-backdrop"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="sync-mismatch-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSyncMismatch("");
          }}
        >
          <div className="tutorial-card">
            <div className="tutorial-header">
              <span className="tutorial-badge">同步已暂停</span>
              <button
                type="button"
                className="tutorial-close"
                aria-label="关闭提示"
                onClick={() => setSyncMismatch("")}
              >
                ×
              </button>
            </div>
            <h3 id="sync-mismatch-title" className="sync-mismatch-title">
              客户端与服务端数据版本不匹配
            </h3>
            <p className="tutorial-subtitle sync-mismatch-body">
              {syncMismatch}
            </p>
            <div className="tutorial-actions">
              <button
                type="button"
                className="link"
                onClick={() => {
                  setSyncMismatch("");
                  navigate(5, "general");
                }}
              >
                前往设置
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => setSyncMismatch("")}
              >
                我知道了
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
