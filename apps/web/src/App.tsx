import type {
  DailyTaskPresentation,
  ScheduledReminderEvent,
  SpecialDayEvaluation,
  TodoItem,
} from '@kedado/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  completeDailyTask,
  getSessionStatus,
  getTodayDashboard,
  getUpcomingReminders,
  listDailyTasks,
  listSpecialDays,
  listTodos,
  loginWithApiKey,
  logoutSession,
  toggleTodo,
  uncompleteDailyTask,
  type TodayDashboardData,
  type WebSessionInfo,
} from './api';
import { CalendarView } from './components/CalendarView';
import { EditorSheet, type EditorTarget } from './components/EditorSheet';
import { SettingsView } from './components/SettingsView';
import {
  applyTheme,
  loadStoredMode,
  loadStoredSkin,
  type Skin,
  type ThemeMode,
} from './theme';

type TabKey = 'today' | 'daily' | 'todos' | 'special' | 'calendar' | 'settings';

function guessDeviceName(): string {
  const ua = navigator.userAgent;
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) {
    return 'iPad PWA';
  }
  if (/iPhone/i.test(ua)) return 'iPhone PWA';
  if (/Android/i.test(ua)) return 'Android Browser';
  if (/Windows/i.test(ua)) return 'Windows Browser';
  if (/Macintosh/i.test(ua)) return 'macOS Browser';
  return 'Web Browser';
}

function isStandaloneMode(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
}

function isAppleTouchDevice(): boolean {
  const ua = navigator.userAgent;
  return (
    /iPad|iPhone|iPod/i.test(ua) ||
    (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)
  );
}

function repeatLabel(item: DailyTaskPresentation['task']): string {
  if (item.repeatType === 'workday') return '工作日';
  if (item.repeatType === 'weekly') return `每周(${item.repeatWeekdays.join(',')})`;
  if (item.repeatType === 'monthly') return `每月${item.repeatMonthDay ?? 1}日`;
  return '每天';
}

function priorityLabel(p: TodoItem['priority']): string | null {
  if (p === 'high') return '高优';
  if (p === 'medium') return '中优';
  if (p === 'low') return '低优';
  return null;
}

function parseInitialTab(): { tab: TabKey; focusId: string | null } {
  const params = new URLSearchParams(window.location.search);
  const rawTab = params.get('tab');
  const focusId = params.get('focus');
  if (
    rawTab === 'today' ||
    rawTab === 'daily' ||
    rawTab === 'todos' ||
    rawTab === 'special' ||
    rawTab === 'calendar' ||
    rawTab === 'settings'
  ) {
    return { tab: rawTab, focusId };
  }
  return { tab: 'today', focusId };
}

export function App() {
  const [skin, setSkin] = useState<Skin>(loadStoredSkin);
  const [mode, setMode] = useState<ThemeMode>(loadStoredMode);

  const [loading, setLoading] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [session, setSession] = useState<WebSessionInfo | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Login form
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [deviceNameInput, setDeviceNameInput] = useState(guessDeviceName);

  // Navigation & Editor
  const initialRoute = useRef(parseInitialTab());
  const [tab, setTab] = useState<TabKey>(initialRoute.current.tab);
  const [focusId, setFocusId] = useState<string | null>(initialRoute.current.focusId);
  const [todoFilter, setTodoFilter] = useState<'pending' | 'completed' | 'all'>('pending');
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  // Domain Data
  const [dashboard, setDashboard] = useState<TodayDashboardData | null>(null);
  const [dailyItems, setDailyItems] = useState<DailyTaskPresentation[]>([]);
  const [todoItems, setTodoItems] = useState<TodoItem[]>([]);
  const [specialItems, setSpecialItems] = useState<SpecialDayEvaluation[]>([]);

  // In-app Foreground Reminder Queue
  const [inAppAlerts, setInAppAlerts] = useState<ScheduledReminderEvent[]>([]);
  const firedAlertsRef = useRef<Set<string>>(new Set());

  const handleApiError = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 401) {
      setAuthenticated(false);
      setSession(null);
      setDashboard(null);
      setDailyItems([]);
      setTodoItems([]);
      setSpecialItems([]);
      setInAppAlerts([]);
      setErrorMsg('当前设备会话已失效或被吊销，请重新登录');
      return;
    }
    setErrorMsg(err instanceof Error ? err.message : String(err));
  }, []);

  // Apply theme & listen to system theme change
  useEffect(() => {
    applyTheme(skin, mode);
    localStorage.setItem('kedado_web_skin', skin);
    localStorage.setItem('kedado_web_mode', mode);
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyTheme(skin, mode);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [skin, mode]);

  // Register Service Worker early
  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
    }
  }, []);

  const loadAllData = useCallback(async () => {
    try {
      const [dash, dailyRes, todoRes, specialRes] = await Promise.all([
        getTodayDashboard(),
        listDailyTasks(),
        listTodos('all'),
        listSpecialDays(),
      ]);
      setDashboard(dash);
      setDailyItems(dailyRes.items);
      setTodoItems(todoRes.items);
      setSpecialItems(specialRes.items);
      setRefreshTick((n) => n + 1);
    } catch (err) {
      handleApiError(err);
    }
  }, [handleApiError]);

  const bootstrap = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const status = await getSessionStatus();
      setAuthenticated(status.authenticated);
      setSession(status.session ?? null);
      if (status.authenticated) {
        await loadAllData();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [loadAllData]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // Foreground auto-refresh when returning from background (iPad/iPhone PWA)
  useEffect(() => {
    if (!authenticated) return;
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        void loadAllData().catch(() => undefined);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [authenticated, loadAllData]);

  // In-app foreground reminder check every 60s (queues all simultaneous due events)
  useEffect(() => {
    if (!authenticated) return;
    const checkReminders = async () => {
      try {
        const res = await getUpcomingReminders(1);
        const now = Date.now();
        const newlyDue: ScheduledReminderEvent[] = [];
        for (const evt of res.events) {
          const key = `${evt.sourceType}:${evt.sourceId}:${evt.eventDate}:${evt.triggerAtMs}`;
          if (
            evt.triggerAtMs <= now + 60_000 &&
            evt.triggerAtMs >= now - 120_000 &&
            !firedAlertsRef.current.has(key)
          ) {
            firedAlertsRef.current.add(key);
            newlyDue.push(evt);
          }
        }
        if (newlyDue.length > 0) {
          setInAppAlerts((prev) => [...prev, ...newlyDue]);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          handleApiError(err);
        }
      }
    };
    void checkReminders();
    const timer = setInterval(() => void checkReminders(), 60_000);
    return () => clearInterval(timer);
  }, [authenticated, handleApiError]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKeyInput.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await loginWithApiKey(
        apiKeyInput.trim(),
        deviceNameInput.trim() || guessDeviceName(),
      );
      setApiKeyInput('');
      setAuthenticated(true);
      setSession(res.session);
      await loadAllData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        const sub = await reg?.pushManager?.getSubscription();
        if (sub) await sub.unsubscribe().catch(() => undefined);
      }
      await logoutSession();
      setAuthenticated(false);
      setSession(null);
      setDashboard(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleDaily = async (item: DailyTaskPresentation, e: React.MouseEvent) => {
    e.stopPropagation();
    setErrorMsg(null);
    try {
      if (item.state === 'completed_today') {
        await uncompleteDailyTask(item.task.id);
      } else {
        await completeDailyTask(item.task.id);
      }
      await loadAllData();
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleToggleTodo = async (item: TodoItem, e: React.MouseEvent) => {
    e.stopPropagation();
    setErrorMsg(null);
    try {
      await toggleTodo(item.id);
      await loadAllData();
    } catch (err) {
      handleApiError(err);
    }
  };

  const today = dashboard?.today ?? new Date().toISOString().slice(0, 10);

  const openQuickCreate = () => {
    if (tab === 'daily') {
      setEditor({ kind: 'daily', item: null, defaultDate: today });
    } else if (tab === 'special') {
      setEditor({ kind: 'special', item: null, defaultDate: today });
    } else {
      setEditor({ kind: 'todo', item: null, defaultDate: today });
    }
  };

  // ==================== Unauthenticated View ====================
  if (loading) {
    return (
      <div className="auth-page">
        <div className="auth-card">正在加载刻答清单...</div>
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="auth-page">
        <form className="auth-card" onSubmit={handleLogin}>
          <div className="brand" style={{ padding: 0 }}>
            <img src="/icons/icon-192.png" alt="KedaDo" />
            <div>
              <h1>刻答清单 KedaDo</h1>
              <small>跨平台每日清单 · 待办 · 纪念日</small>
            </div>
          </div>

          {isAppleTouchDevice() && !isStandaloneMode() && (
            <div className="banner warn">
              <span>
                提示：在 Safari 点「分享 → 添加到主屏幕」后从主屏幕打开，即可全屏运行并开启锁屏推送提醒。
              </span>
            </div>
          )}

          {errorMsg && <div className="banner err">{errorMsg}</div>}

          <div className="field">
            <label htmlFor="apiKey">服务器 API Key</label>
            <input
              id="apiKey"
              type="password"
              autoComplete="current-password"
              placeholder="输入 KEDADO_API_KEY"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="deviceName">设备名称</label>
            <input
              id="deviceName"
              type="text"
              value={deviceNameInput}
              onChange={(e) => setDeviceNameInput(e.target.value)}
            />
          </div>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? '登录中...' : '登录（长期免登）'}
          </button>
        </form>
      </div>
    );
  }

  // ==================== Counts & Derived Lists ====================
  const todayDailyPending =
    (dashboard?.dailyTasks.overdue.length ?? 0) + (dashboard?.dailyTasks.dueToday.length ?? 0);
  const pendingTodos = todoItems.filter((t) => t.status === 'pending');
  const visibleTodos =
    todoFilter === 'all'
      ? todoItems
      : todoItems.filter((t) => t.status === todoFilter);

  const tabMeta: Record<TabKey, { title: string; subtitle: string }> = {
    today: { title: '今日工作台', subtitle: `${today} · 每日 ${todayDailyPending} 待办 ${pendingTodos.length}` },
    daily: { title: '每日清单', subtitle: `共 ${dailyItems.length} 项重复习惯` },
    todos: { title: '普通待办', subtitle: `未完成 ${pendingTodos.length} / 全部 ${todoItems.length}` },
    special: { title: '纪念日与生日', subtitle: `共 ${specialItems.length} 个重要日子` },
    calendar: { title: '调休月历', subtitle: '公历 · 农历 · 法定节假日与日程' },
    settings: { title: '设置与推送', subtitle: `当前设备：${session?.deviceName ?? 'Web'}` },
  };

  const renderDailyRow = (d: DailyTaskPresentation) => {
    const done = d.state === 'completed_today';
    const overdue = d.state === 'overdue';
    return (
      <div
        key={d.task.id}
        className={`task-row ${focusId === d.task.id ? 'focused' : ''}`}
        onClick={() => {
          setFocusId(null);
          setEditor({ kind: 'daily', item: d.task, defaultDate: today });
        }}
      >
        <button
          type="button"
          className={`check-btn ${done ? 'done' : ''}`}
          aria-label={done ? '撤销完成' : '完成打卡'}
          onClick={(e) => void handleToggleDaily(d, e)}
        >
          {done ? '✓' : ''}
        </button>
        <div className="task-body">
          <div className={`task-title ${done ? 'done' : ''}`}>{d.task.title}</div>
          <div className="task-meta">
            <span>{repeatLabel(d.task)}</span>
            {d.task.reminderTime && <span>⏰ {d.task.reminderTime}</span>}
            {overdue && <span className="pill overdue">逾期 {d.overdueDays} 天</span>}
            {done && <span className="pill ok">今日已完成</span>}
          </div>
        </div>
      </div>
    );
  };

  const renderTodoRow = (t: TodoItem) => {
    const done = t.status === 'completed';
    const pLabel = priorityLabel(t.priority);
    return (
      <div
        key={t.id}
        className={`task-row ${focusId === t.id ? 'focused' : ''}`}
        onClick={() => {
          setFocusId(null);
          setEditor({ kind: 'todo', item: t, defaultDate: today });
        }}
      >
        <button
          type="button"
          className={`check-btn ${done ? 'done' : ''}`}
          aria-label={done ? '标记未完成' : '标记完成'}
          onClick={(e) => void handleToggleTodo(t, e)}
        >
          {done ? '✓' : ''}
        </button>
        <div className="task-body">
          <div className={`task-title ${done ? 'done' : ''}`}>{t.title}</div>
          <div className="task-meta">
            {t.dueDate && (
              <span className={`pill ${!done && t.dueDate < today ? 'overdue' : 'todo'}`}>
                {t.dueDate}
                {!t.isAllDay && t.dueTime ? ` ${t.dueTime}` : ''}
              </span>
            )}
            {pLabel && <span className="pill overdue">{pLabel}</span>}
            {t.tags.map((tag) => (
              <span className="pill" key={tag}>
                #{tag}
              </span>
            ))}
          </div>
        </div>
      </div>
    );
  };

  const renderSpecialRow = (s: SpecialDayEvaluation) => (
    <div
      key={s.item.id}
      className={`task-row ${focusId === s.item.id ? 'focused' : ''}`}
      onClick={() => {
        setFocusId(null);
        setEditor({ kind: 'special', item: s.item, defaultDate: today });
      }}
    >
      <div className="task-body">
        <div className="task-title">{s.item.title}</div>
        <div className="task-meta">
          <span className={`pill ${s.item.type === 'birthday' ? 'birthday' : 'anniversary'}`}>
            {s.item.type === 'birthday' ? '生日' : '纪念日'} ·{' '}
            {s.item.calendarType === 'lunar' ? '农历' : '公历'} {s.item.originMonth}/{s.item.originDay}
          </span>
          {s.countdown && (
            <span className="pill ok">
              {s.countdown.daysRemaining === 0
                ? '就在今天'
                : `还有 ${s.countdown.daysRemaining} 天 (${s.countdown.nextOccurrenceDate})`}
            </span>
          )}
          {s.cumulative && (
            <span className="pill cumulative">
              已累计 {s.cumulative.elapsedDays} 天
              {s.cumulative.nextMilestone
                ? ` · 距${s.cumulative.nextMilestone.milestoneDays}天还有${s.cumulative.nextMilestone.daysRemaining}天`
                : ''}
            </span>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="shell">
      {/* Desktop Sidebar */}
      <aside className="sidebar">
        <div className="brand">
          <img src="/icons/icon-192.png" alt="KedaDo" />
          <div>
            <h1>刻答清单</h1>
            <small>KedaDo Web</small>
          </div>
        </div>

        <button
          type="button"
          className={`nav-btn ${tab === 'today' ? 'active' : ''}`}
          onClick={() => setTab('today')}
        >
          <span>今日工作台</span>
          <span className="nav-count">{todayDailyPending}</span>
        </button>
        <button
          type="button"
          className={`nav-btn ${tab === 'daily' ? 'active' : ''}`}
          onClick={() => setTab('daily')}
        >
          <span>每日清单</span>
          <span className="nav-count">{dailyItems.length}</span>
        </button>
        <button
          type="button"
          className={`nav-btn ${tab === 'todos' ? 'active' : ''}`}
          onClick={() => setTab('todos')}
        >
          <span>普通待办</span>
          <span className="nav-count">{pendingTodos.length}</span>
        </button>
        <button
          type="button"
          className={`nav-btn ${tab === 'special' ? 'active' : ''}`}
          onClick={() => setTab('special')}
        >
          <span>纪念日 / 生日</span>
          <span className="nav-count">{specialItems.length}</span>
        </button>
        <button
          type="button"
          className={`nav-btn ${tab === 'calendar' ? 'active' : ''}`}
          onClick={() => setTab('calendar')}
        >
          <span>调休月历</span>
        </button>

        <div className="sidebar-footer">
          <button type="button" className="primary" onClick={openQuickCreate}>
            ＋ 新建条目
          </button>
          <button
            type="button"
            className={`nav-btn ${tab === 'settings' ? 'active' : ''}`}
            onClick={() => setTab('settings')}
          >
            <span>设置与推送</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="main-area">
        <header className="topbar">
          <div className="topbar-title">
            <h2>{tabMeta[tab].title}</h2>
            <span>{tabMeta[tab].subtitle}</span>
          </div>
          <div className="topbar-actions">
            <button type="button" className="sm" onClick={() => void loadAllData()}>
              刷新
            </button>
            {tab !== 'settings' && (
              <button type="button" className="primary sm" onClick={openQuickCreate}>
                ＋ 新建
              </button>
            )}
            <button
              type="button"
              className="sm"
              onClick={() => setTab(tab === 'settings' ? 'today' : 'settings')}
            >
              {tab === 'settings' ? '返回' : '设置'}
            </button>
          </div>
        </header>

        <main className="content">
          {errorMsg && <div className="banner err">{errorMsg}</div>}

          {inAppAlerts.length > 0 && (
            <div className="banner info">
              <span>
                🔔 <strong>提醒到点：</strong>
                {inAppAlerts[0].title}（{inAppAlerts[0].eventDate}）
                {inAppAlerts.length > 1 ? ` · 另有 ${inAppAlerts.length - 1} 条` : ''}
              </span>
              <button
                type="button"
                className="sm"
                onClick={() => setInAppAlerts((prev) => prev.slice(1))}
              >
                知道了
              </button>
            </div>
          )}

          {tab === 'today' && dashboard && (
            <>
              <section className="card">
                <div className="card-header">
                  <h3>每日清单</h3>
                  <button
                    type="button"
                    className="sm"
                    onClick={() => setEditor({ kind: 'daily', item: null, defaultDate: today })}
                  >
                    ＋ 每日任务
                  </button>
                </div>
                {dashboard.dailyTasks.overdue.length === 0 &&
                dashboard.dailyTasks.dueToday.length === 0 &&
                dashboard.dailyTasks.completedToday.length === 0 ? (
                  <p className="muted">今日暂无每日任务。</p>
                ) : (
                  <div className="task-list">
                    {dashboard.dailyTasks.overdue.map(renderDailyRow)}
                    {dashboard.dailyTasks.dueToday.map(renderDailyRow)}
                    {dashboard.dailyTasks.completedToday.map(renderDailyRow)}
                  </div>
                )}
              </section>

              <section className="card">
                <div className="card-header">
                  <h3>待办事项</h3>
                  <button
                    type="button"
                    className="sm"
                    onClick={() => setEditor({ kind: 'todo', item: null, defaultDate: today })}
                  >
                    ＋ 待办
                  </button>
                </div>
                {dashboard.todos.overdue.length === 0 &&
                dashboard.todos.dueToday.length === 0 &&
                dashboard.todos.upcoming7Days.length === 0 &&
                dashboard.todos.inbox.length === 0 ? (
                  <p className="muted">暂无待办事项。</p>
                ) : (
                  <div className="task-list">
                    {dashboard.todos.overdue.map(renderTodoRow)}
                    {dashboard.todos.dueToday.map(renderTodoRow)}
                    {dashboard.todos.upcoming7Days.map(renderTodoRow)}
                    {dashboard.todos.inbox.map(renderTodoRow)}
                  </div>
                )}
              </section>

              <section className="card">
                <div className="card-header">
                  <h3>即将到来的纪念日与生日</h3>
                  <button
                    type="button"
                    className="sm"
                    onClick={() => setEditor({ kind: 'special', item: null, defaultDate: today })}
                  >
                    ＋ 纪念日
                  </button>
                </div>
                {dashboard.upcomingSpecialDays.length === 0 ? (
                  <p className="muted">近期暂无纪念日或生日。</p>
                ) : (
                  <div className="task-list">
                    {dashboard.upcomingSpecialDays.map(renderSpecialRow)}
                  </div>
                )}
              </section>
            </>
          )}

          {tab === 'daily' && (
            <section className="card">
              <div className="card-header">
                <h3>全部每日任务 ({dailyItems.length})</h3>
                <button
                  type="button"
                  className="primary sm"
                  onClick={() => setEditor({ kind: 'daily', item: null, defaultDate: today })}
                >
                  ＋ 新建每日任务
                </button>
              </div>
              {dailyItems.length === 0 ? (
                <p className="muted">还没有每日任务，点右上角新建一条吧。</p>
              ) : (
                <div className="task-list">{dailyItems.map(renderDailyRow)}</div>
              )}
            </section>
          )}

          {tab === 'todos' && (
            <section className="card">
              <div className="card-header">
                <div className="chip-group">
                  {(
                    [
                      ['pending', '未完成'],
                      ['completed', '已完成'],
                      ['all', '全部'],
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      className={`chip ${todoFilter === k ? 'active' : ''}`}
                      onClick={() => setTodoFilter(k)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="primary sm"
                  onClick={() => setEditor({ kind: 'todo', item: null, defaultDate: today })}
                >
                  ＋ 新建待办
                </button>
              </div>
              {visibleTodos.length === 0 ? (
                <p className="muted">当前筛选下暂无待办。</p>
              ) : (
                <div className="task-list">{visibleTodos.map(renderTodoRow)}</div>
              )}
            </section>
          )}

          {tab === 'special' && (
            <section className="card">
              <div className="card-header">
                <h3>纪念日与生日 ({specialItems.length})</h3>
                <button
                  type="button"
                  className="primary sm"
                  onClick={() => setEditor({ kind: 'special', item: null, defaultDate: today })}
                >
                  ＋ 新建纪念日
                </button>
              </div>
              {specialItems.length === 0 ? (
                <p className="muted">还没有记录生日或纪念日。</p>
              ) : (
                <div className="task-list">{specialItems.map(renderSpecialRow)}</div>
              )}
            </section>
          )}

          {tab === 'calendar' && <CalendarView today={today} refreshTick={refreshTick} />}

          {tab === 'settings' && (
            <SettingsView
              session={session}
              skin={skin}
              mode={mode}
              onChangeSkin={setSkin}
              onChangeMode={setMode}
              onLogout={handleLogout}
            />
          )}
        </main>
      </div>

      {/* Mobile / iPad Bottom Tab Bar */}
      <nav className="tabbar" aria-label="主导航">
        <button
          type="button"
          className={tab === 'today' ? 'active' : ''}
          onClick={() => setTab('today')}
        >
          <span className="tab-icon">☀</span>
          <span>今日</span>
        </button>
        <button
          type="button"
          className={tab === 'daily' ? 'active' : ''}
          onClick={() => setTab('daily')}
        >
          <span className="tab-icon">↻</span>
          <span>每日</span>
        </button>
        <button
          type="button"
          className={tab === 'todos' ? 'active' : ''}
          onClick={() => setTab('todos')}
        >
          <span className="tab-icon">☑</span>
          <span>待办</span>
        </button>
        <button
          type="button"
          className={tab === 'special' ? 'active' : ''}
          onClick={() => setTab('special')}
        >
          <span className="tab-icon">★</span>
          <span>纪念日</span>
        </button>
        <button
          type="button"
          className={tab === 'calendar' ? 'active' : ''}
          onClick={() => setTab('calendar')}
        >
          <span className="tab-icon">▦</span>
          <span>月历</span>
        </button>
      </nav>

      {editor && (
        <EditorSheet
          target={editor}
          onClose={() => setEditor(null)}
          onSaved={() => void loadAllData()}
        />
      )}
    </div>
  );
}
