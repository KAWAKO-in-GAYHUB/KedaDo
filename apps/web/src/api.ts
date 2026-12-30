import type {
  CalendarMonthSnapshot,
  CreateDailyTaskInput,
  CreateSpecialDayInput,
  CreateTodoInput,
  DailyTaskPresentation,
  ScheduledReminderEvent,
  SpecialDayEvaluation,
  TodoItem,
  UpdateDailyTaskInput,
  UpdateSpecialDayInput,
  UpdateTodoInput,
} from '@kedado/shared';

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

export interface NotificationChannelSummary {
  id: string;
  type: 'bark' | 'webhook';
  name: string;
  enabled: boolean;
  endpointHost: string;
  format?: 'generic' | 'feishu' | 'wecom';
  group?: string;
  lastSuccessAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface TodayDashboardData {
  today: string;
  dailyTasks: {
    overdue: DailyTaskPresentation[];
    dueToday: DailyTaskPresentation[];
    completedToday: DailyTaskPresentation[];
  };
  todos: {
    overdue: TodoItem[];
    dueToday: TodoItem[];
    upcoming7Days: TodoItem[];
    inbox: TodoItem[];
  };
  upcomingSpecialDays: SpecialDayEvaluation[];
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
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
        throw new ApiError(`HTTP ${res.status}`, res.status);
      }
      throw new ApiError(`服务器返回了非 JSON 响应 (HTTP ${res.status})`, res.status);
    }
  }
  if (!res.ok) {
    const errMsg = typeof data.error === 'string' ? data.error : `HTTP ${res.status}`;
    throw new ApiError(errMsg, res.status);
  }
  return data as T;
}

// ==================== Auth ====================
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

// ==================== Dashboard / Calendar / Reminders ====================
export function getTodayDashboard(): Promise<TodayDashboardData> {
  return requestJson('/api/v1/dashboard/today');
}

export function getMonthCalendar(year: number, month: number): Promise<CalendarMonthSnapshot> {
  return requestJson(`/api/v1/calendar/month?year=${year}&month=${month}`);
}

export function getUpcomingReminders(
  horizonDays = 1,
): Promise<{ count: number; events: ScheduledReminderEvent[] }> {
  return requestJson(`/api/v1/reminders/upcoming?horizonDays=${horizonDays}`);
}

// ==================== Daily Tasks ====================
export function listDailyTasks(): Promise<{ items: DailyTaskPresentation[] }> {
  return requestJson('/api/v1/daily-tasks');
}

export function createDailyTask(input: CreateDailyTaskInput): Promise<DailyTaskPresentation> {
  return requestJson('/api/v1/daily-tasks', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateDailyTask(
  id: string,
  input: UpdateDailyTaskInput,
): Promise<DailyTaskPresentation> {
  return requestJson(`/api/v1/daily-tasks/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function deleteDailyTask(id: string): Promise<{ deleted: boolean }> {
  return requestJson(`/api/v1/daily-tasks/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function completeDailyTask(id: string): Promise<unknown> {
  return requestJson(`/api/v1/daily-tasks/${encodeURIComponent(id)}/complete`, { method: 'POST' });
}

export function uncompleteDailyTask(id: string): Promise<unknown> {
  return requestJson(`/api/v1/daily-tasks/${encodeURIComponent(id)}/uncomplete`, { method: 'POST' });
}

// ==================== Todos ====================
export function listTodos(
  status: 'pending' | 'completed' | 'all' = 'all',
): Promise<{ items: TodoItem[] }> {
  return requestJson(`/api/v1/todos?status=${status}`);
}

export function createTodo(input: CreateTodoInput): Promise<TodoItem> {
  return requestJson('/api/v1/todos', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateTodo(id: string, input: UpdateTodoInput): Promise<TodoItem> {
  return requestJson(`/api/v1/todos/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function toggleTodo(id: string): Promise<TodoItem> {
  return requestJson(`/api/v1/todos/${encodeURIComponent(id)}/toggle`, { method: 'POST' });
}

export function deleteTodo(id: string): Promise<{ deleted: boolean }> {
  return requestJson(`/api/v1/todos/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// ==================== Special Days ====================
export function listSpecialDays(): Promise<{ items: SpecialDayEvaluation[] }> {
  return requestJson('/api/v1/special-days?type=all');
}

export function createSpecialDay(input: CreateSpecialDayInput): Promise<SpecialDayEvaluation> {
  return requestJson('/api/v1/special-days', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateSpecialDay(
  id: string,
  input: UpdateSpecialDayInput,
): Promise<SpecialDayEvaluation> {
  return requestJson(`/api/v1/special-days/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function deleteSpecialDay(id: string): Promise<{ deleted: boolean }> {
  return requestJson(`/api/v1/special-days/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// ==================== Web Push ====================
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
  return requestJson(`/api/web/push/subscriptions/${encodeURIComponent(id)}`, { method: 'DELETE' });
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

// ==================== Channels (Bark / Webhook) ====================
export function listChannels(): Promise<{
  enabled: boolean;
  channels: NotificationChannelSummary[];
}> {
  return requestJson('/api/web/channels');
}

export function createChannel(input: {
  type: 'bark' | 'webhook';
  name: string;
  url: string;
  group?: string;
  sound?: string;
  format?: 'generic' | 'feishu' | 'wecom';
}): Promise<NotificationChannelSummary> {
  return requestJson('/api/web/channels', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateChannel(
  id: string,
  input: { enabled?: boolean; name?: string },
): Promise<NotificationChannelSummary> {
  return requestJson(`/api/web/channels/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function deleteChannel(id: string): Promise<{ deleted: boolean }> {
  return requestJson(`/api/web/channels/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function testChannel(
  id: string,
): Promise<{ channelId: string; type: string; ok: boolean; statusCode?: number; error?: string }> {
  return requestJson(`/api/web/channels/${encodeURIComponent(id)}/test`, { method: 'POST' });
}

// ==================== ICS Calendar Feed ====================
export function getIcsConfig(): Promise<{ enabled: boolean; feedPath: string | null }> {
  return requestJson('/api/web/ics/config');
}

export function rotateIcsToken(): Promise<{ enabled: boolean; feedPath: string | null }> {
  return requestJson('/api/web/ics/rotate', { method: 'POST' });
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
