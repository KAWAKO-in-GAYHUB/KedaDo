import { useCallback, useEffect, useState } from 'react';
import {
  createChannel,
  deleteChannel,
  deletePushSubscription,
  getIcsConfig,
  getVapidPublicKey,
  listChannels,
  listPushSubscriptions,
  listSessions,
  revokeSession,
  rotateIcsToken,
  savePushSubscription,
  sendPushTest,
  testChannel,
  updateChannel,
  urlBase64ToUint8Array,
  type NotificationChannelSummary,
  type PushSubscriptionSummary,
  type WebSessionInfo,
} from '../api';
import type { Skin, ThemeMode } from '../theme';

interface Props {
  session: WebSessionInfo | null;
  skin: Skin;
  mode: ThemeMode;
  onChangeSkin: (skin: Skin) => void;
  onChangeMode: (mode: ThemeMode) => void;
  onLogout: () => Promise<void>;
}

function isStandaloneMode(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
}

function formatTime(ts: number | null | undefined): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

export function SettingsView({
  session,
  skin,
  mode,
  onChangeSkin,
  onChangeMode,
  onLogout,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [sessions, setSessions] = useState<WebSessionInfo[]>([]);
  const [subscriptions, setSubscriptions] = useState<PushSubscriptionSummary[]>([]);
  const [channels, setChannels] = useState<NotificationChannelSummary[]>([]);
  const [icsFeedUrl, setIcsFeedUrl] = useState<string | null>(null);
  const [pushEnabledOnServer, setPushEnabledOnServer] = useState(false);

  const [swState, setSwState] = useState('检查中...');
  const [notificationPerm, setNotificationPerm] = useState(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
  );
  const [localSubEndpoint, setLocalSubEndpoint] = useState<string | null>(null);

  // Add Channel form
  const [chType, setChType] = useState<'bark' | 'webhook'>('bark');
  const [chName, setChName] = useState('');
  const [chUrl, setChUrl] = useState('');
  const [chGroup, setChGroup] = useState('KedaDo');
  const [chFormat, setChFormat] = useState<'generic' | 'feishu' | 'wecom'>('generic');

  const refreshBrowserPushState = useCallback(async () => {
    if (typeof Notification !== 'undefined') {
      setNotificationPerm(Notification.permission);
    }
    if (!('serviceWorker' in navigator)) {
      setSwState('不支持 Service Worker');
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

  const loadSettingsData = useCallback(async () => {
    const [sessRes, subRes, chRes, icsRes] = await Promise.all([
      listSessions(),
      listPushSubscriptions(),
      listChannels(),
      getIcsConfig(),
    ]);
    setSessions(sessRes.sessions);
    setSubscriptions(subRes.subscriptions);
    setPushEnabledOnServer(subRes.enabled);
    setChannels(chRes.channels);
    setIcsFeedUrl(icsRes.feedPath ? `${window.location.origin}${icsRes.feedPath}` : null);
  }, []);

  useEffect(() => {
    void refreshBrowserPushState();
    void loadSettingsData().catch((err) => {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    });
  }, [loadSettingsData, refreshBrowserPushState]);

  const handleSubscribePush = async () => {
    setBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      if (!window.isSecureContext) throw new Error('非 HTTPS 安全上下文，无法启用 Web Push');
      if (typeof Notification === 'undefined') {
        throw new Error('当前环境不支持 Notification API（iPhone/iPad 需先添加到主屏幕并从图标打开）');
      }
      const perm = await Notification.requestPermission();
      setNotificationPerm(perm);
      if (perm !== 'granted') throw new Error(`通知权限未授予 (${perm})`);

      const reg =
        (await navigator.serviceWorker.getRegistration('/')) ??
        (await navigator.serviceWorker.register('/sw.js', { scope: '/' }));
      if (!('pushManager' in reg)) throw new Error('当前环境不支持 PushManager');

      const keyRes = await getVapidPublicKey();
      if (!keyRes.enabled || !keyRes.publicKey) throw new Error('服务端未启用 Web Push');

      const expectedKey = urlBase64ToUint8Array(keyRes.publicKey);
      let sub = await reg.pushManager.getSubscription();
      if (sub) {
        const existingBuf = sub.options?.applicationServerKey;
        const existingBytes = existingBuf ? new Uint8Array(existingBuf) : null;
        const matches =
          existingBytes !== null &&
          existingBytes.length === expectedKey.length &&
          existingBytes.every((b, i) => b === expectedKey[i]);
        if (!matches) {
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
        throw new Error('浏览器返回订阅缺少密钥');
      }
      await savePushSubscription({
        endpoint: json.endpoint,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
        deviceName: session?.deviceName || 'Web Device',
      });
      setLocalSubEndpoint(sub.endpoint);
      setNoticeMsg('已开启本设备锁屏推送通知');
      await loadSettingsData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSendPushTest = async (delaySeconds: number) => {
    setBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await sendPushTest({ delaySeconds });
      if (res.scheduled) {
        setNoticeMsg(`已安排 ${res.delaySeconds} 秒后推送（可立即锁屏测试）`);
      } else {
        const okCount = (res.results ?? []).filter((r) => r.ok).length;
        setNoticeMsg(`测试推送完成：${okCount}/${res.totalSubscriptions} 台设备已受理`);
        await loadSettingsData();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAddChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chUrl.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await createChannel({
        type: chType,
        name: chName.trim() || (chType === 'bark' ? '我的 Bark' : 'Webhook 通道'),
        url: chUrl.trim(),
        group: chType === 'bark' ? chGroup.trim() || 'KedaDo' : undefined,
        format: chType === 'webhook' ? chFormat : undefined,
      });
      setChName('');
      setChUrl('');
      setNoticeMsg('推送通道已添加');
      await loadSettingsData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const standalone = isStandaloneMode();

  return (
    <>
      {errorMsg && <div className="banner err">{errorMsg}</div>}
      {noticeMsg && <div className="banner info">{noticeMsg}</div>}

      <section className="card">
        <h3>外观主题</h3>
        <div className="field">
          <label>视觉风格</label>
          <div className="chip-group">
            {(
              [
                ['minimal', '极简'],
                ['material_you', 'Material You'],
                ['soft_journal', '柔和手账'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`chip ${skin === k ? 'active' : ''}`}
                onClick={() => onChangeSkin(k)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <label>明暗模式</label>
          <div className="chip-group">
            {(
              [
                ['system', '跟随系统'],
                ['light', '浅色'],
                ['dark', '深色'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`chip ${mode === k ? 'active' : ''}`}
                onClick={() => onChangeMode(k)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="card">
        <h3>Web Push 锁屏提醒</h3>
        <div className="kv-list">
          <div className="kv">
            <span className="muted">主屏幕独立运行</span>
            <span className={`pill ${standalone ? 'ok' : 'cumulative'}`}>
              {standalone ? '已从主屏幕启动' : '普通标签页'}
            </span>
          </div>
          <div className="kv">
            <span className="muted">Service Worker / 权限</span>
            <span>
              {swState} · {notificationPerm}
            </span>
          </div>
          <div className="kv">
            <span className="muted">本机订阅状态</span>
            <span className={`pill ${localSubEndpoint ? 'ok' : ''}`}>
              {localSubEndpoint ? '已订阅' : '未订阅'}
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
            {localSubEndpoint ? '刷新本机推送订阅' : '开启本机推送通知'}
          </button>
          <button
            type="button"
            onClick={() => void handleSendPushTest(0)}
            disabled={busy || subscriptions.length === 0}
          >
            立即测试
          </button>
          <button
            type="button"
            onClick={() => void handleSendPushTest(10)}
            disabled={busy || subscriptions.length === 0}
          >
            10 秒后锁屏测试
          </button>
        </div>

        {subscriptions.length > 0 && (
          <div className="task-list">
            {subscriptions.map((sub) => (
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
                  className="danger sm"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setErrorMsg(null);
                    try {
                      await deletePushSubscription(sub.id);
                      await loadSettingsData();
                    } catch (err) {
                      setErrorMsg(err instanceof Error ? err.message : String(err));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  删除
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card">
        <h3>iCalendar (.ics) 日历订阅（离线系统日历兜底）</h3>
        <p className="muted">
          在 iPhone / iPad「设置 → 日历 → 账户 → 添加账户 → 其他 → 添加已订阅的日历」中粘贴下方地址，即可将待办、生日与纪念日同步至系统原生日历。
        </p>
        {icsFeedUrl && (
          <>
            <div className="field">
              <input type="text" readOnly value={icsFeedUrl} onFocus={(e) => e.target.select()} />
            </div>
            <div className="btn-row">
              <button
                type="button"
                className="primary sm"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(icsFeedUrl);
                    setNoticeMsg('已复制 ICS 订阅地址');
                  } catch {
                    setNoticeMsg('请长按上方输入框手动复制');
                  }
                }}
              >
                复制订阅链接
              </button>
              <button
                type="button"
                className="danger sm"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setErrorMsg(null);
                  try {
                    const res = await rotateIcsToken();
                    setIcsFeedUrl(res.feedPath ? `${window.location.origin}${res.feedPath}` : null);
                    setNoticeMsg('已重置 ICS 订阅令牌，旧链接已失效');
                  } catch (err) {
                    setErrorMsg(err instanceof Error ? err.message : String(err));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                重置链接令牌
              </button>
            </div>
          </>
        )}
      </section>

      <section className="card">
        <h3>Bark / Webhook 推送通道</h3>
        <form onSubmit={handleAddChannel} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="grid-2">
            <div className="field">
              <label>通道类型</label>
              <select
                value={chType}
                onChange={(e) => setChType(e.target.value as 'bark' | 'webhook')}
              >
                <option value="bark">Bark（iOS 原生推送）</option>
                <option value="webhook">Webhook（通用 / 飞书 / 企业微信）</option>
              </select>
            </div>
            <div className="field">
              <label>名称</label>
              <input
                type="text"
                placeholder={chType === 'bark' ? '例如：我的 iPhone Bark' : '例如：飞书群机器人'}
                value={chName}
                onChange={(e) => setChName(e.target.value)}
              />
            </div>
          </div>
          <div className="field">
            <label>{chType === 'bark' ? 'Bark 完整地址 (HTTPS)' : 'Webhook 地址 (HTTPS)'}</label>
            <input
              type="url"
              placeholder={
                chType === 'bark'
                  ? 'https://api.day.app/你的DeviceKey'
                  : 'https://open.feishu.cn/open-apis/bot/v2/hook/...'
              }
              value={chUrl}
              onChange={(e) => setChUrl(e.target.value)}
              required
            />
          </div>
          {chType === 'bark' ? (
            <div className="field">
              <label>Bark 分组名</label>
              <input type="text" value={chGroup} onChange={(e) => setChGroup(e.target.value)} />
            </div>
          ) : (
            <div className="field">
              <label>Webhook 消息格式</label>
              <select
                value={chFormat}
                onChange={(e) => setChFormat(e.target.value as 'generic' | 'feishu' | 'wecom')}
              >
                <option value="generic">通用 JSON</option>
                <option value="feishu">飞书机器人</option>
                <option value="wecom">企业微信机器人</option>
              </select>
            </div>
          )}
          <div>
            <button type="submit" className="primary sm" disabled={busy}>
              添加通道
            </button>
          </div>
        </form>

        {channels.length > 0 && (
          <div className="task-list">
            {channels.map((ch) => (
              <div className="list-item" key={ch.id}>
                <div>
                  <strong>
                    [{ch.type.toUpperCase()}] {ch.name}
                  </strong>{' '}
                  · {ch.endpointHost}
                  <small>
                    状态：{ch.enabled ? '已启用' : '已停用'} · 最近成功：{formatTime(ch.lastSuccessAt)}
                    {ch.lastError ? ` · 错误：${ch.lastError}` : ''}
                  </small>
                </div>
                <div className="btn-row">
                  <button
                    type="button"
                    className="sm"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setErrorMsg(null);
                      try {
                        const r = await testChannel(ch.id);
                        setNoticeMsg(r.ok ? `通道「${ch.name}」测试成功` : `测试失败: ${r.error}`);
                      } catch (err) {
                        setErrorMsg(err instanceof Error ? err.message : String(err));
                      } finally {
                        await loadSettingsData().catch(() => undefined);
                        setBusy(false);
                      }
                    }}
                  >
                    测试
                  </button>
                  <button
                    type="button"
                    className="sm"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setErrorMsg(null);
                      try {
                        await updateChannel(ch.id, { enabled: !ch.enabled });
                        await loadSettingsData();
                      } catch (err) {
                        setErrorMsg(err instanceof Error ? err.message : String(err));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    {ch.enabled ? '停用' : '启用'}
                  </button>
                  <button
                    type="button"
                    className="danger sm"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setErrorMsg(null);
                      try {
                        await deleteChannel(ch.id);
                        await loadSettingsData();
                      } catch (err) {
                        setErrorMsg(err instanceof Error ? err.message : String(err));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-header">
          <h3>已登录设备会话 ({sessions.length})</h3>
          <button type="button" className="danger sm" onClick={onLogout} disabled={busy}>
            退出当前设备
          </button>
        </div>
        <div className="task-list">
          {sessions.map((s) => (
            <div className="list-item" key={s.id}>
              <div>
                <strong>{s.deviceName}</strong> {s.isCurrent ? '（当前设备）' : ''}
                <small>最近活跃：{formatTime(s.lastSeenAt)}</small>
              </div>
              {!s.isCurrent && (
                <button
                  type="button"
                  className="danger sm"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setErrorMsg(null);
                    try {
                      await revokeSession(s.id);
                      await loadSettingsData();
                    } catch (err) {
                      setErrorMsg(err instanceof Error ? err.message : String(err));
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
        </div>
      </section>
    </>
  );
}
