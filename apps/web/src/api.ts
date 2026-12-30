export interface WebSessionInfo {
  id: string;
  deviceName: string;
  userAgent: string;
  createdAt: number;
  lastSeenAt: number;
  isCurrent?: boolean;
}

export interface SessionStatusResponse {
  authenticated: boolean;
  session?: WebSessionInfo;
  pushEnabled?: boolean;
}

export interface PushSubscriptionSummary {
  id: string;
  sessionId: string | null;
  endpointHost: string;
  deviceName: string;
  enabled: boolean;
  lastSuccessAt: number | null;
  lastError: string | null;
  failureCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface PushTestDeliveryResult {
  subscriptionId: string;
  endpointHost: string;
  ok: boolean;
  statusCode?: number;
  error?: string;
  removed?: boolean;
}

export interface PushTestResponse {
  scheduled: boolean;
  delaySeconds: number;
  sentAt: number;
  totalSubscriptions: number;
  results?: PushTestDeliveryResult[];
}

export interface TodayDashboardBrief {
  today: string;
  dailyTasks: {
    overdue: unknown[];
    dueToday: unknown[];
    completedToday: unknown[];
  };
  todos: {
    overdue: unknown[];
    dueToday: unknown[];
    upcoming7Days: unknown[];
    inbox: unknown[];
  };
  upcomingSpecialDays: unknown[];
}

async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers ?? {});
  headers.set('X-KedaDo-Client', 'web');
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, {
    ...init,
    credentials: 'same-origin',
    headers,
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      throw new Error(`服务器返回了非 JSON 响应 (HTTP ${res.status})`);
    }
  }
  if (!res.ok) {
    const errMsg = typeof data.error === 'string' ? data.error : `HTTP ${res.status}`;
    throw new Error(errMsg);
  }
  return data as T;
}

export function getSessionStatus(): Promise<SessionStatusResponse> {
  return requestJson<SessionStatusResponse>('/api/web/auth/session');
}

export function loginWithApiKey(
  apiKey: string,
  deviceName: string,
): Promise<{ authenticated: boolean; session: WebSessionInfo }> {
  return requestJson('/api/web/auth/login', {
    method: 'POST',
    body: JSON.stringify({ apiKey, deviceName }),
  });
}

export function logoutSession(): Promise<{ ok: boolean }> {
  return requestJson('/api/web/auth/logout', { method: 'POST' });
}

export function listSessions(): Promise<{ sessions: WebSessionInfo[] }> {
  return requestJson('/api/web/auth/sessions');
}

export function revokeSession(id: string): Promise<{ revoked: boolean }> {
  return requestJson(`/api/web/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function getTodayDashboard(): Promise<TodayDashboardBrief> {
  return requestJson('/api/v1/dashboard/today');
}

export function getVapidPublicKey(): Promise<{ enabled: boolean; publicKey: string | null }> {
  return requestJson('/api/web/push/public-key');
}

export function savePushSubscription(input: {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  deviceName: string;
}): Promise<PushSubscriptionSummary> {
  return requestJson('/api/web/push/subscriptions', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function listPushSubscriptions(): Promise<{
  enabled: boolean;
  subscriptions: PushSubscriptionSummary[];
}> {
  return requestJson('/api/web/push/subscriptions');
}

export function deletePushSubscription(id: string): Promise<{ deleted: boolean }> {
  return requestJson(`/api/web/push/subscriptions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function sendPushTest(options: {
  subscriptionId?: string;
  delaySeconds?: number;
}): Promise<PushTestResponse> {
  return requestJson('/api/web/push/test', {
    method: 'POST',
    body: JSON.stringify(options),
  });
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}
