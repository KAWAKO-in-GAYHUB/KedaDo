import {
  CreateDailyTaskInputSchema,
  CreateSpecialDayInputSchema,
  CreateTodoInputSchema,
  DateStringSchema,
  SyncPushPayloadSchema,
  UpdateDailyTaskInputSchema,
  UpdateSpecialDayInputSchema,
  UpdateTodoInputSchema,
} from '@kedado/shared';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import type { KedaDoRepository } from './db/repository.js';
import { handleMcpWebRequest } from './mcp/server.js';
import { buildOpenApiSpec } from './openapi.js';

export const PLACEHOLDER_API_KEY = 'change-me-to-a-strong-random-secret';

export function isInvalidApiKey(key: string | undefined): boolean {
  const trimmed = (key ?? '').trim();
  return !trimmed || trimmed === PLACEHOLDER_API_KEY;
}

export interface AppOptions {
  repo: KedaDoRepository;
  apiKey: string;
  /** 允许的跨站浏览器 Origin 白名单（逗号分隔解析后传入）；默认允许 localhost/127.0.0.1 */
  allowedOrigins?: string[];
  /** 仅开发/测试显式放行占位密钥 */
  allowInsecureKey?: boolean;
}

const HolidayScheduleInputSchema = z.object({
  year: z.number().int().min(1900).max(2100),
  region: z.literal('CN').default('CN'),
  source: z.string().min(1).default('custom'),
  updatedAt: z.string().min(1),
  days: z.record(
    DateStringSchema,
    z.object({
      date: DateStringSchema,
      name: z.string().min(1),
      type: z.enum(['off', 'work']),
    }),
  ),
});

function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match ? match[1].trim() : null;
}

/** 恒定时间密钥比对（使用 Web Crypto SHA-256 + 逐字节 XOR，同时兼容 Node 24 与 Cloudflare Workers） */
async function timingSafeEquals(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    globalThis.crypto.subtle.digest('SHA-256', enc.encode(a)),
    globalThis.crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const ba = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i] ^ bb[i];
  }
  return diff === 0 && a.length === b.length;
}

function isAllowedOrigin(origin: string, allowedOrigins: string[]): boolean {
  if (allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
    return true;
  }
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function parseOptionalDateQuery(value: string | undefined, name: string): { ok: true; value?: string } | { ok: false; error: string } {
  if (value === undefined || value === '') return { ok: true, value: undefined };
  const parsed = DateStringSchema.safeParse(value);
  if (!parsed.success) {
    return { ok: false, error: `Invalid ${name} query parameter: must be a real YYYY-MM-DD date` };
  }
  return { ok: true, value: parsed.data };
}

function parseOptionalIntQuery(
  value: string | undefined,
  name: string,
  min: number,
  max: number,
  fallback: number,
): { ok: true; value: number } | { ok: false; error: string } {
  if (value === undefined || value === '') return { ok: true, value: fallback };
  if (!/^\d+$/.test(value)) {
    return { ok: false, error: `Invalid ${name} query parameter: must be an integer` };
  }
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    return { ok: false, error: `Invalid ${name} query parameter: must be between ${min} and ${max}` };
  }
  return { ok: true, value: num };
}

async function readJsonBody(c: { req: { json: () => Promise<unknown> } }): Promise<{ ok: true; body: unknown } | { ok: false }> {
  try {
    const body = await c.req.json();
    return { ok: true, body };
  } catch {
    return { ok: false };
  }
}

export function createKedaDoApp(options: AppOptions): Hono {
  const { repo, apiKey, allowedOrigins = [], allowInsecureKey = false } = options;
  const trimmedApiKey = (apiKey ?? '').trim();
  const app = new Hono();

  app.use(
    '*',
    cors({
      origin: (origin) => {
        if (!origin) return '*';
        return isAllowedOrigin(origin, allowedOrigins) ? origin : '';
      },
      allowHeaders: ['Authorization', 'Content-Type', 'X-API-Key', 'MCP-Protocol-Version', 'Mcp-Session-Id', 'Accept'],
      allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    }),
  );

  app.onError((err, c) => {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof SyntaxError) {
      return c.json({ error: 'Invalid JSON request body' }, 400);
    }
    if (/UNIQUE constraint failed/i.test(message)) {
      return c.json({ error: 'Conflict: resource already exists' }, 409);
    }
    return c.json({ error: 'Internal server error' }, 500);
  });

  app.get('/health', (c) =>
    c.json({
      ok: true,
      service: 'kedado-server',
      version: '0.1.0',
      timestamp: Date.now(),
    }),
  );

  app.get('/api/v1/openapi.json', (c) => c.json(buildOpenApiSpec()));

  // Bearer API Key 恒定时间鉴权保护全部 /api/v1/* 与 /mcp
  const authGuard = async (
    c: Parameters<Parameters<typeof app.use>[1]>[0],
    next: () => Promise<void>,
  ) => {
    if (!allowInsecureKey && isInvalidApiKey(trimmedApiKey)) {
      return c.json(
        {
          error:
            'Server misconfigured: KEDADO_API_KEY is missing or uses the .env.example placeholder',
        },
        500,
      );
    }
    const token =
      extractBearerToken(c.req.header('Authorization')) ?? c.req.header('X-API-Key') ?? null;
    if (!trimmedApiKey || !token || !(await timingSafeEquals(token, trimmedApiKey))) {
      return c.json({ error: 'Unauthorized: invalid or missing Bearer API key' }, 401);
    }
    await next();
  };

  app.use('/api/v1/*', authGuard);
  app.use('/mcp', authGuard);

  // ==================== MCP Streamable HTTP（含 Origin DNS Rebinding 防护） ====================
  app.all('/mcp', async (c) => {
    const origin = c.req.header('Origin');
    if (origin && !isAllowedOrigin(origin, allowedOrigins)) {
      return c.json({ error: 'Forbidden: untrusted Origin header for MCP endpoint' }, 403);
    }
    return handleMcpWebRequest(repo, c.req.raw);
  });

  // ==================== Dashboard & Calendar & Reminders ====================
  app.get('/api/v1/dashboard/today', async (c) => {
    const todayQ = parseOptionalDateQuery(c.req.query('today'), 'today');
    if (!todayQ.ok) return c.json({ error: todayQ.error }, 400);
    const data = await repo.getTodayDashboard(todayQ.value);
    return c.json(data);
  });

  app.get('/api/v1/calendar/month', async (c) => {
    const yearQ = parseOptionalIntQuery(c.req.query('year'), 'year', 1900, 2100, -1);
    const monthQ = parseOptionalIntQuery(c.req.query('month'), 'month', 1, 12, -1);
    if (!yearQ.ok || yearQ.value === -1 || !monthQ.ok || monthQ.value === -1) {
      return c.json({ error: 'Invalid year or month query parameter' }, 400);
    }
    const todayQ = parseOptionalDateQuery(c.req.query('today'), 'today');
    if (!todayQ.ok) return c.json({ error: todayQ.error }, 400);
    const weekStartsOnParam = c.req.query('weekStartsOn');
    if (
      weekStartsOnParam !== undefined &&
      weekStartsOnParam !== '' &&
      weekStartsOnParam !== 'monday' &&
      weekStartsOnParam !== 'sunday'
    ) {
      return c.json({ error: 'Invalid weekStartsOn query parameter: must be monday or sunday' }, 400);
    }
    const weekStartsOn = weekStartsOnParam === 'sunday' ? 'sunday' : 'monday';
    const data = await repo.getMonthCalendar(yearQ.value, monthQ.value, {
      today: todayQ.value,
      weekStartsOn,
    });
    return c.json(data);
  });

  app.get('/api/v1/reminders/upcoming', async (c) => {
    const todayQ = parseOptionalDateQuery(c.req.query('today'), 'today');
    if (!todayQ.ok) return c.json({ error: todayQ.error }, 400);
    const horizonQ = parseOptionalIntQuery(c.req.query('horizonDays'), 'horizonDays', 1, 365, 30);
    if (!horizonQ.ok) return c.json({ error: horizonQ.error }, 400);
    const events = await repo.listUpcomingReminders({
      today: todayQ.value,
      horizonDays: horizonQ.value,
    });
    return c.json({ count: events.length, events });
  });

  app.get('/api/v1/holidays/:year', async (c) => {
    const year = Number(c.req.param('year'));
    if (!Number.isInteger(year) || year < 1900 || year > 2100) {
      return c.json({ error: 'Invalid year' }, 400);
    }
    const schedule = await repo.getHolidaySchedule(year);
    if (!schedule) {
      return c.json({ error: `Holiday schedule not found for year ${year}` }, 404);
    }
    return c.json(schedule);
  });

  app.put('/api/v1/holidays/:year', async (c) => {
    const year = Number(c.req.param('year'));
    if (!Number.isInteger(year) || year < 1900 || year > 2100) {
      return c.json({ error: 'Invalid year' }, 400);
    }
    const raw = await readJsonBody(c);
    if (!raw.ok || typeof raw.body !== 'object' || raw.body === null) {
      return c.json({ error: 'Invalid JSON request body' }, 400);
    }
    const parsed = HolidayScheduleInputSchema.safeParse({
      ...(raw.body as Record<string, unknown>),
      year,
    });
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    const saved = await repo.upsertHolidaySchedule(parsed.data);
    return c.json(saved);
  });

  // ==================== Daily Tasks ====================
  app.get('/api/v1/daily-tasks', async (c) => {
    const includeArchivedParam = c.req.query('includeArchived');
    if (
      includeArchivedParam !== undefined &&
      includeArchivedParam !== '' &&
      includeArchivedParam !== 'true' &&
      includeArchivedParam !== 'false'
    ) {
      return c.json({ error: 'Invalid includeArchived query parameter: must be true or false' }, 400);
    }
    const includeArchived = includeArchivedParam === 'true';
    const todayQ = parseOptionalDateQuery(c.req.query('today'), 'today');
    if (!todayQ.ok) return c.json({ error: todayQ.error }, 400);
    const items = await repo.listDailyTasks({ includeArchived, today: todayQ.value });
    return c.json({ items });
  });

  app.post('/api/v1/daily-tasks', async (c) => {
    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const todayQ = parseOptionalDateQuery(c.req.query('today'), 'today');
    if (!todayQ.ok) return c.json({ error: todayQ.error }, 400);
    const parsed = CreateDailyTaskInputSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    const created = await repo.createDailyTask(parsed.data, todayQ.value);
    return c.json(created, 201);
  });

  app.patch('/api/v1/daily-tasks/:id', async (c) => {
    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const parsed = UpdateDailyTaskInputSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    try {
      const updated = await repo.updateDailyTask(c.req.param('id'), parsed.data);
      if (!updated) return c.json({ error: 'Daily task not found' }, 404);
      return c.json(updated);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = message.startsWith('Conflict:') ? 409 : 400;
      return c.json({ error: message }, status);
    }
  });

  app.delete('/api/v1/daily-tasks/:id', async (c) => {
    const ok = await repo.deleteDailyTask(c.req.param('id'));
    if (!ok) return c.json({ error: 'Daily task not found' }, 404);
    return c.json({ deleted: true });
  });

  app.post('/api/v1/daily-tasks/:id/complete', async (c) => {
    const todayQ = parseOptionalDateQuery(c.req.query('today'), 'today');
    if (!todayQ.ok) return c.json({ error: todayQ.error }, 400);
    try {
      const result = await repo.completeDailyTask(c.req.param('id'), todayQ.value);
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = message.includes('not found')
        ? 404
        : message.startsWith('Conflict:')
          ? 409
          : 400;
      return c.json({ error: message }, status);
    }
  });

  app.post('/api/v1/daily-tasks/:id/uncomplete', async (c) => {
    const todayQ = parseOptionalDateQuery(c.req.query('today'), 'today');
    if (!todayQ.ok) return c.json({ error: todayQ.error }, 400);
    try {
      const result = await repo.uncompleteDailyTask(c.req.param('id'), todayQ.value);
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = message.includes('not found')
        ? 404
        : message.startsWith('Conflict:')
          ? 409
          : 400;
      return c.json({ error: message }, status);
    }
  });

  app.get('/api/v1/daily-tasks/:id/logs', async (c) => {
    const limitQ = parseOptionalIntQuery(c.req.query('limit'), 'limit', 1, 365, 30);
    if (!limitQ.ok) return c.json({ error: limitQ.error }, 400);
    const logs = await repo.listDailyTaskLogs(c.req.param('id'), limitQ.value);
    return c.json({ logs });
  });

  // ==================== Todos ====================
  app.get('/api/v1/todos', async (c) => {
    const statusParam = c.req.query('status');
    if (
      statusParam !== undefined &&
      statusParam !== '' &&
      statusParam !== 'pending' &&
      statusParam !== 'completed' &&
      statusParam !== 'all'
    ) {
      return c.json({ error: 'Invalid status query parameter: must be pending, completed, or all' }, 400);
    }
    const status =
      statusParam === 'completed' || statusParam === 'all' ? statusParam : 'pending';
    const fromQ = parseOptionalDateQuery(c.req.query('fromDate'), 'fromDate');
    const toQ = parseOptionalDateQuery(c.req.query('toDate'), 'toDate');
    if (!fromQ.ok) return c.json({ error: fromQ.error }, 400);
    if (!toQ.ok) return c.json({ error: toQ.error }, 400);
    const items = await repo.listTodos({
      status,
      fromDate: fromQ.value,
      toDate: toQ.value,
    });
    return c.json({ items });
  });

  app.post('/api/v1/todos', async (c) => {
    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const parsed = CreateTodoInputSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    const created = await repo.createTodo(parsed.data);
    return c.json(created, 201);
  });

  app.patch('/api/v1/todos/:id', async (c) => {
    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const parsed = UpdateTodoInputSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    const updated = await repo.updateTodo(c.req.param('id'), parsed.data);
    if (!updated) return c.json({ error: 'Todo not found' }, 404);
    return c.json(updated);
  });

  app.post('/api/v1/todos/:id/toggle', async (c) => {
    const updated = await repo.toggleTodo(c.req.param('id'));
    if (!updated) return c.json({ error: 'Todo not found' }, 404);
    return c.json(updated);
  });

  app.delete('/api/v1/todos/:id', async (c) => {
    const ok = await repo.deleteTodo(c.req.param('id'));
    if (!ok) return c.json({ error: 'Todo not found' }, 404);
    return c.json({ deleted: true });
  });

  // ==================== Special Days ====================
  app.get('/api/v1/special-days', async (c) => {
    const typeParam = c.req.query('type');
    if (
      typeParam !== undefined &&
      typeParam !== '' &&
      typeParam !== 'birthday' &&
      typeParam !== 'anniversary' &&
      typeParam !== 'all'
    ) {
      return c.json({ error: 'Invalid type query parameter: must be birthday, anniversary, or all' }, 400);
    }
    const type =
      typeParam === 'birthday' || typeParam === 'anniversary' ? typeParam : 'all';
    const todayQ = parseOptionalDateQuery(c.req.query('today'), 'today');
    if (!todayQ.ok) return c.json({ error: todayQ.error }, 400);
    const items = await repo.listSpecialDays({ type, today: todayQ.value });
    return c.json({ items });
  });

  app.post('/api/v1/special-days', async (c) => {
    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const parsed = CreateSpecialDayInputSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    const created = await repo.createSpecialDay(parsed.data);
    return c.json(created, 201);
  });

  app.patch('/api/v1/special-days/:id', async (c) => {
    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const parsed = UpdateSpecialDayInputSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    try {
      const updated = await repo.updateSpecialDay(c.req.param('id'), parsed.data);
      if (!updated) return c.json({ error: 'Special day not found' }, 404);
      return c.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('Conflict:')) return c.json({ error: msg }, 409);
      return c.json({ error: msg }, 400);
    }
  });

  app.delete('/api/v1/special-days/:id', async (c) => {
    const ok = await repo.deleteSpecialDay(c.req.param('id'));
    if (!ok) return c.json({ error: 'Special day not found' }, 404);
    return c.json({ deleted: true });
  });

  // ==================== Sync ====================
  app.post('/api/v1/sync', async (c) => {
    const raw = await readJsonBody(c);
    if (!raw.ok) return c.json({ error: 'Invalid JSON request body' }, 400);
    const parsed = SyncPushPayloadSchema.safeParse(raw.body);
    if (!parsed.success) {
      return c.json({ error: 'Validation failed', details: parsed.error.flatten() }, 400);
    }
    const result = await repo.sync(parsed.data);
    return c.json(result);
  });

  return app;
}
