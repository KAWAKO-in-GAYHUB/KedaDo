import { useCallback, useEffect, useState } from 'react';
import {
  deletePushSubscription,
  getSessionStatus,
  getTodayDashboard,
  getVapidPublicKey,
  listPushSubscriptions,
  listSessions,
  loginWithApiKey,
  logoutSession,
  revokeSession,
  savePushSubscription,
  sendPushTest,
  urlBase64ToUint8Array,
  type PushSubscriptionSummary,
  type TodayDashboardBrief,
  type WebSessionInfo,
} from './api';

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
  return (
    nav.standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches
  );
}

function isAppleTouchDevice(): boolean {
  const ua = navigator.userAgent;
  return (
    /iPad|iPhone|iPod/i.test(ua) ||
    (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)
  );
}

function formatTime(ts: number | null | undefined): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

export function App() {
  const [loading, setLoading] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [session, setSession] = useState<WebSessionInfo | null>(null);
  const [pushEnabledOnServer, setPushEnabledOnServer] = useState(false);

  const [apiKeyInput, setApiKeyInput] = useState('');
  const [deviceNameInput, setDeviceNameInput] = useState(guessDeviceName);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [dashboard, setDashboard] = useState<TodayDashboardBrief | null>(null);
  const [sessions, setSessions] = useState<WebSessionInfo[]>([]);
  const [subscriptions, setSubscriptions] = useState<PushSubscriptionSummary[]>([]);

  const [swState, setSwState] = useState<string>('检查中...');
  const [notificationPerm, setNotificationPerm] = useState<string>(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
  );
  const [localSubEndpoint, setLocalSubEndpoint] = useState<string | null>(null);
  const [logs, setLogs] = useState<string[]>([]);

  const appendLog = useCallback((line: string) => {
    const ts = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    setLogs((prev) => [`[${ts}] ${line}`, ...prev].slice(0, 30));
  }, []);

  const refreshBrowserPushState = useCallback(async () => {
    if (typeof Notification !== 'undefined') {
      setNotificationPerm(Notification.permission);
    } else {
      setNotificationPerm('unsupported');
    }

    if (!('serviceWorker' in navigator)) {
      setSwState('浏览器不支持 Service Worker');
      return;
    }

    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      const active = reg.active ?? reg.waiting ?? reg.installing;
      setSwState(active ? `已注册 (${active.state})` : '已注册');
      if ('pushManager' in reg) {
        const sub = await reg.pushManager.getSubscription();
        setLocalSubEndpoint(sub ? sub.endpoint : null);
      }
    } catch (err) {
      setSwState(`注册失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  const loadAuthedData = useCallback(async () => {
    const [dash, sessRes, subRes] = await Promise.all([
      getTodayDashboard(),
      listSessions(),
      listPushSubscriptions(),
    ]);
    setDashboard(dash);
    setSessions(sessRes.sessions);
    setSubscriptions(subRes.subscriptions);
    setPushEnabledOnServer(subRes.enabled);
  }, []);

  const bootstrap = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      await refreshBrowserPushState();
      const status = await getSessionStatus();
      setAuthenticated(status.authenticated);
      setSession(status.session ?? null);
      setPushEnabledOnServer(Boolean(status.pushEnabled));
      if (status.authenticated) {
        await loadAuthedData();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [loadAuthedData, refreshBrowserPushState]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKeyInput.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await loginWithApiKey(apiKeyInput.trim(), deviceNameInput.trim() || guessDeviceName());
      setApiKeyInput('');
      setAuthenticated(true);
      setSession(res.session);
      appendLog(`登录成功，已下发长期 HttpOnly Cookie 会话 (${res.session.deviceName})`);
      await loadAuthedData();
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
      setLocalSubEndpoint(null);
      appendLog('已退出登录并注销当前设备会话');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSubscribePush = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      if (!window.isSecureContext) {
        throw new Error('当前不是 HTTPS 安全上下文，无法启用 Web Push');
      }
      if (typeof Notification === 'undefined') {
        throw new Error('当前环境不支持 Notification API（iPad / iPhone 需先「添加到主屏幕」并从桌面图标打开）');
      }
      if (!('serviceWorker' in navigator)) {
        throw new Error('当前浏览器不支持 Service Worker');
      }

      const perm = await Notification.requestPermission();
      setNotificationPerm(perm);
      appendLog(`通知权限结果: ${perm}`);
      if (perm !== 'granted') {
        throw new Error(`通知权限未授予 (${perm})`);
      }

      const reg =
        (await navigator.serviceWorker.getRegistration('/')) ??
        (await navigator.serviceWorker.register('/sw.js', { scope: '/' }));
      if (!('pushManager' in reg)) {
        throw new Error('当前环境不支持 PushManager（请确认已从主屏幕图标打开）');
      }

      const keyRes = await getVapidPublicKey();
      if (!keyRes.enabled || !keyRes.publicKey) {
        throw new Error('服务端未启用 Web Push');
      }

      const expectedKey = urlBase64ToUint8Array(keyRes.publicKey);
      let sub = await reg.pushManager.getSubscription();
      if (sub) {
        const existingKeyBuf = sub.options?.applicationServerKey;
        const existingBytes = existingKeyBuf ? new Uint8Array(existingKeyBuf) : null;
        const keyMatches =
          existingBytes !== null &&
          existingBytes.length === expectedKey.length &&
          existingBytes.every((b, idx) => b === expectedKey[idx]);
        if (!keyMatches) {
          await sub.unsubscribe().catch(() => undefined);
          sub = null;
        }
      }
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: expectedKey,
        });
      }

      const json = sub.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
        throw new Error('浏览器返回的 PushSubscription 缺少加密密钥');
      }

      const saved = await savePushSubscription({
        endpoint: json.endpoint,
        keys: {
          p256dh: json.keys.p256dh,
          auth: json.keys.auth,
        },
        deviceName: session?.deviceName || guessDeviceName(),
      });

      setLocalSubEndpoint(sub.endpoint);
      appendLog(`推送订阅已保存: ${saved.id} (${saved.endpointHost})`);
      await loadAuthedData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      appendLog(`开启推送失败: ${msg}`);
    } finally {
      setBusy(false);
    }
  };

  const handleUnsubscribeLocal = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager?.getSubscription();
      if (sub) {
        await sub.unsubscribe();
      }
      setLocalSubEndpoint(null);
      const mine = subscriptions.filter((s) => s.sessionId === session?.id);
      for (const item of mine) {
        await deletePushSubscription(item.id);
      }
      appendLog('已取消本设备推送订阅');
      await loadAuthedData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSendTest = async (delaySeconds: number) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await sendPushTest({ delaySeconds });
      if (res.scheduled) {
        appendLog(
          `已安排 ${res.delaySeconds} 秒后发送测试推送（目标设备 ${res.totalSubscriptions} 台）——现在可以立即锁屏或切到后台！`,
        );
      } else {
        const detail = (res.results ?? [])
          .map(
            (r) =>
              `${r.endpointHost}: ${r.ok ? `已受理 (HTTP ${r.statusCode ?? 201})` : `失败 (${r.error ?? r.statusCode})`}`,
          )
          .join('; ');
        appendLog(`测试推送结果 (${res.totalSubscriptions} 台): ${detail || '无订阅设备'}`);
        await loadAuthedData();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      appendLog(`测试推送请求失败: ${msg}`);
    } finally {
      setBusy(false);
    }
  };

  const standalone = isStandaloneMode();
  const appleTouch = isAppleTouchDevice();
  const secure = window.isSecureContext;

  return (
    <div className="page">
      <div className="container">
        <header className="header">
          <div className="brand">
            <img src="/icons/icon-192.png" alt="KedaDo" />
            <div>
              <h1>刻答清单 KedaDo</h1>
              <p className="subtitle">Web / PWA · Phase 0 真机推送验证</p>
            </div>
          </div>
          {authenticated && (
            <button type="button" onClick={handleLogout} disabled={busy}>
              退出登录
            </button>
          )}
        </header>

        {errorMsg && <div className="banner err">{errorMsg}</div>}

        {!secure && (
          <div className="banner warn">
            当前页面处于非 HTTPS 环境（{window.location.origin}）。iPad / iPhone 必须通过可信
            HTTPS 域名访问才能启用主屏幕 PWA 与锁屏推送。
          </div>
        )}

        {appleTouch && !standalone && (
          <div className="banner warn">
            <strong>请先添加到主屏幕：</strong>在 Safari 点击「分享」图标 → 选择「添加到主屏幕」→
            从主屏幕的「刻答清单」图标重新打开，即可解锁全屏独立窗口与锁屏推送通知。
          </div>
        )}

        {loading ? (
          <div className="card">正在检查登录态与环境...</div>
        ) : !authenticated ? (
          <form className="card" onSubmit={handleLogin}>
            <h2>登录到你的 KedaDo 服务器</h2>
            <p className="subtitle">
              只需输入一次 <code>KEDADO_API_KEY</code>，服务端校验后会下发长期有效的{' '}
              <code>HttpOnly Cookie</code>（自动续期，无需反复登录，浏览器不保存主密钥）。
            </p>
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
              <label htmlFor="deviceName">设备名称（方便日后管理）</label>
              <input
                id="deviceName"
                type="text"
                value={deviceNameInput}
                onChange={(e) => setDeviceNameInput(e.target.value)}
              />
            </div>
            <div className="btn-row">
              <button type="submit" className="primary" disabled={busy}>
                {busy ? '登录中...' : '登录'}
              </button>
            </div>
          </form>
        ) : (
          <>
            <section className="card">
              <h2>1. 连接与在线数据核对</h2>
              <div className="kv-list">
                <div className="kv">
                  <span className="label">当前设备会话</span>
                  <span>
                    {session?.deviceName}{' '}
                    <span className="badge ok">长期免登已生效</span>
                  </span>
                </div>
                <div className="kv">
                  <span className="label">今日业务日期</span>
                  <span>{dashboard?.today ?? '—'}</span>
                </div>
                <div className="kv">
                  <span className="label">今日数据实时拉取</span>
                  <span>
                    每日{' '}
                    {(dashboard?.dailyTasks?.overdue?.length ?? 0) +
                      (dashboard?.dailyTasks?.dueToday?.length ?? 0) +
                      (dashboard?.dailyTasks?.completedToday?.length ?? 0)}{' '}
                    · 待办{' '}
                    {(dashboard?.todos?.overdue?.length ?? 0) +
                      (dashboard?.todos?.dueToday?.length ?? 0) +
                      (dashboard?.todos?.upcoming7Days?.length ?? 0) +
                      (dashboard?.todos?.inbox?.length ?? 0)}{' '}
                    · 纪念日 {dashboard?.upcomingSpecialDays?.length ?? 0}
                  </span>
                </div>
              </div>
            </section>

            <section className="card">
              <h2>2. PWA 与推送环境诊断</h2>
              <div className="kv-list">
                <div className="kv">
                  <span className="label">HTTPS 安全上下文</span>
                  <span className={`badge ${secure ? 'ok' : 'err'}`}>
                    {secure ? '正常' : '否'}
                  </span>
                </div>
                <div className="kv">
                  <span className="label">主屏幕独立运行 (Standalone)</span>
                  <span className={`badge ${standalone ? 'ok' : 'warn'}`}>
                    {standalone ? '已从主屏幕启动' : '普通浏览器标签页'}
                  </span>
                </div>
                <div className="kv">
                  <span className="label">Service Worker</span>
                  <span>{swState}</span>
                </div>
                <div className="kv">
                  <span className="label">通知权限</span>
                  <span
                    className={`badge ${
                      notificationPerm === 'granted'
                        ? 'ok'
                        : notificationPerm === 'denied'
                          ? 'err'
                          : 'warn'
                    }`}
                  >
                    {notificationPerm}
                  </span>
                </div>
                <div className="kv">
                  <span className="label">本机 Push 订阅</span>
                  <span className={`badge ${localSubEndpoint ? 'ok' : 'warn'}`}>
                    {localSubEndpoint ? '已订阅' : '未订阅'}
                  </span>
                </div>
                <div className="kv">
                  <span className="label">服务端 Web Push</span>
                  <span className={`badge ${pushEnabledOnServer ? 'ok' : 'err'}`}>
                    {pushEnabledOnServer ? '已就绪' : '未启用'}
                  </span>
                </div>
              </div>

              <div className="btn-row">
                <button
                  type="button"
                  className="primary"
                  onClick={handleSubscribePush}
                  disabled={busy || !pushEnabledOnServer}
                >
                  {localSubEndpoint ? '刷新本设备推送订阅' : '开启本设备推送通知'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleSendTest(0)}
                  disabled={busy || subscriptions.length === 0}
                >
                  立即发送测试通知
                </button>
                <button
                  type="button"
                  onClick={() => void handleSendTest(10)}
                  disabled={busy || subscriptions.length === 0}
                >
                  10 秒后发送（点完立刻锁屏）
                </button>
                {localSubEndpoint && (
                  <button
                    type="button"
                    className="danger"
                    onClick={handleUnsubscribeLocal}
                    disabled={busy}
                  >
                    取消本设备推送
                  </button>
                )}
              </div>
            </section>

            <section className="card">
              <h2>3. 已注册推送设备 ({subscriptions.length})</h2>
              {subscriptions.length === 0 ? (
                <p className="subtitle">暂无推送订阅设备，请先点击上方「开启本设备推送通知」。</p>
              ) : (
                subscriptions.map((sub) => (
                  <div className="list-item" key={sub.id}>
                    <div>
                      <strong>{sub.deviceName}</strong> · {sub.endpointHost}
                      <small>
                        最近成功：{formatTime(sub.lastSuccessAt)}
                        {sub.lastError ? ` · 错误：${sub.lastError}` : ''}
                      </small>
                    </div>
                    <button
                      type="button"
                      className="danger"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        setErrorMsg(null);
                        try {
                          await deletePushSubscription(sub.id);
                          await loadAuthedData();
                          appendLog(`已删除订阅 ${sub.id}`);
                        } catch (err) {
                          const msg = err instanceof Error ? err.message : String(err);
                          setErrorMsg(msg);
                          appendLog(`删除订阅失败: ${msg}`);
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      删除
                    </button>
                  </div>
                ))
              )}
            </section>

            <section className="card">
              <h2>4. 已登录设备会话 ({sessions.length})</h2>
              {sessions.map((s) => (
                <div className="list-item" key={s.id}>
                  <div>
                    <strong>{s.deviceName}</strong> {s.isCurrent ? '（当前设备）' : ''}
                    <small>最近活跃：{formatTime(s.lastSeenAt)}</small>
                  </div>
                  {!s.isCurrent && (
                    <button
                      type="button"
                      className="danger"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        setErrorMsg(null);
                        try {
                          await revokeSession(s.id);
                          await loadAuthedData();
                          appendLog(`已吊销设备会话 ${s.deviceName}`);
                        } catch (err) {
                          const msg = err instanceof Error ? err.message : String(err);
                          setErrorMsg(msg);
                          appendLog(`吊销设备会话失败: ${msg}`);
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      踢出
                    </button>
                  )}
                </div>
              ))}
            </section>

            <section className="card">
              <h2>5. 实时诊断日志</h2>
              <pre className="log-box">
                {logs.length > 0 ? logs.join('\n') : '等待操作...'}
              </pre>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
