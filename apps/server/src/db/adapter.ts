export type SqlParam = string | number | null;

export interface SqlStatement {
  sql: string;
  params?: SqlParam[];
}

export interface BatchStatementResult {
  changes: number;
}

export interface DbAdapter {
  all<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T | null>;
  run(sql: string, params?: SqlParam[]): Promise<void>;
  /** 原子批处理/事务执行多条语句并返回每条语句受影响行数（Node SQLite 用事务，Cloudflare D1 用原生 batch()） */
  batch(statements: SqlStatement[]): Promise<BatchStatementResult[]>;
  exec(sql: string): Promise<void>;
}

export const INIT_SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS sync_meta (
    key TEXT PRIMARY KEY,
    value INTEGER NOT NULL
  )`,
  `INSERT OR IGNORE INTO sync_meta (key, value) VALUES ('seq', 0)`,
  `CREATE TABLE IF NOT EXISTS daily_tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    due_date TEXT NOT NULL,
    repeat_type TEXT NOT NULL DEFAULT 'daily',
    repeat_weekdays_json TEXT NOT NULL DEFAULT '[]',
    repeat_month_day INTEGER,
    reminder_time TEXT,
    reminders_json TEXT NOT NULL DEFAULT '[]',
    is_archived INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    sync_seq INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_daily_tasks_updated_at ON daily_tasks(updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_daily_tasks_due_date ON daily_tasks(due_date)`,
  `CREATE TABLE IF NOT EXISTS daily_task_logs (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    target_date TEXT NOT NULL,
    completed_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    sync_seq INTEGER NOT NULL DEFAULT 0,
    UNIQUE(task_id, target_date)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_daily_task_logs_updated_at ON daily_task_logs(updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_daily_task_logs_task_id ON daily_task_logs(task_id)`,
  `CREATE TABLE IF NOT EXISTS todos (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    due_date TEXT,
    due_time TEXT,
    is_all_day INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'pending',
    completed_at INTEGER,
    priority TEXT NOT NULL DEFAULT 'none',
    tags_json TEXT NOT NULL DEFAULT '[]',
    reminders_json TEXT NOT NULL DEFAULT '[]',
    show_on_widget INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    sync_seq INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_todos_updated_at ON todos(updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_todos_due_date ON todos(due_date)`,
  `CREATE INDEX IF NOT EXISTS idx_todos_status ON todos(status)`,
  `CREATE TABLE IF NOT EXISTS special_days (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL,
    calendar_type TEXT NOT NULL,
    origin_year INTEGER,
    origin_month INTEGER NOT NULL,
    origin_day INTEGER NOT NULL,
    is_leap_month INTEGER NOT NULL DEFAULT 0,
    leap_month_policy TEXT NOT NULL DEFAULT 'leap_then_normal',
    enable_countdown INTEGER NOT NULL DEFAULT 1,
    enable_cumulative INTEGER NOT NULL DEFAULT 0,
    cumulative_include_start_day INTEGER NOT NULL DEFAULT 0,
    cumulative_interval_days INTEGER,
    cumulative_milestones_json TEXT NOT NULL DEFAULT '[]',
    countdown_reminders_json TEXT NOT NULL DEFAULT '[]',
    cumulative_reminders_json TEXT NOT NULL DEFAULT '[]',
    default_reminder_time TEXT NOT NULL DEFAULT '09:00',
    show_on_widget INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    sync_seq INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_special_days_updated_at ON special_days(updated_at)`,
  `CREATE TABLE IF NOT EXISTS holiday_overrides (
    year INTEGER PRIMARY KEY,
    payload_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS server_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS web_sessions (
    id TEXT PRIMARY KEY,
    token_hash TEXT UNIQUE NOT NULL,
    key_fingerprint TEXT NOT NULL,
    device_name TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    revoked_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_web_sessions_token_hash ON web_sessions(token_hash)`,
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    endpoint TEXT UNIQUE NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    device_name TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    last_success_at INTEGER,
    last_error TEXT,
    failure_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_push_subscriptions_session_id ON push_subscriptions(session_id)`,
  `CREATE TABLE IF NOT EXISTS push_deliveries (
    event_key TEXT NOT NULL,
    channel_key TEXT NOT NULL,
    trigger_at INTEGER NOT NULL,
    status TEXT NOT NULL,
    sent_at INTEGER NOT NULL,
    error_msg TEXT,
    PRIMARY KEY (event_key, channel_key)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_push_deliveries_sent_at ON push_deliveries(sent_at)`,
  `CREATE TABLE IF NOT EXISTS notification_channels (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    config_json TEXT NOT NULL,
    last_success_at INTEGER,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
];

const SYNC_TABLES = ['daily_tasks', 'daily_task_logs', 'todos', 'special_days'] as const;

function isValidRealCalendarDate(raw: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1 || mo < 1 || mo > 12 || d < 1) return false;
  const maxDay = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return d <= maxDay;
}

function sanitizeCalendarDate(raw: string, fallback: string): string {
  // 任何合法公历日期（包括 2101-01-01 等远期日期）原样保留，绝不静默改写
  if (isValidRealCalendarDate(raw)) return raw;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return fallback;
  const y = Number(m[1]);
  if (y < 1) return fallback;
  const mo = Math.min(12, Math.max(1, Number(m[2])));
  const maxDay = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const d = Math.min(maxDay, Math.max(1, Number(m[3])));
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

async function sanitizeLegacyServerDates(db: DbAdapter): Promise<void> {
  const now = Date.now();
  const fallbackToday = new Date(now).toISOString().slice(0, 10);
  const CUR_SEQ = `(SELECT value FROM sync_meta WHERE key = 'seq')`;
  const repairs: SqlStatement[] = [];

  const dailyRows = await db.all<{ id: string; due_date: string }>(
    `SELECT id, due_date FROM daily_tasks`,
  );
  for (const r of dailyRows) {
    const fixed = sanitizeCalendarDate(r.due_date, fallbackToday);
    if (fixed !== r.due_date) {
      repairs.push({
        sql: `UPDATE daily_tasks
              SET due_date = ?, updated_at = MAX(?, updated_at + 1), sync_seq = ${CUR_SEQ}
              WHERE id = ?`,
        params: [fixed, now, r.id],
      });
    }
  }

  const todoRows = await db.all<{ id: string; due_date: string }>(
    `SELECT id, due_date FROM todos WHERE due_date IS NOT NULL`,
  );
  for (const r of todoRows) {
    const fixed = sanitizeCalendarDate(r.due_date, fallbackToday);
    if (fixed !== r.due_date) {
      repairs.push({
        sql: `UPDATE todos
              SET due_date = ?, updated_at = MAX(?, updated_at + 1), sync_seq = ${CUR_SEQ}
              WHERE id = ?`,
        params: [fixed, now, r.id],
      });
    }
  }

  // 日志规范化：先保留全部已合法记录，再优先保留目标日期原本合法的旧 UUID 记录，
  // 仅在明确确认存在同任务同日可保留记录时才删除重复脏行，绝不吞掉非唯一键异常。
  const logRows = await db.all<{
    id: string;
    task_id: string;
    target_date: string;
    updated_at: number;
  }>(
    `SELECT id, task_id, target_date, updated_at FROM daily_task_logs ORDER BY updated_at DESC, id ASC`,
  );
  const claimedTaskDates = new Set<string>();
  const validDateNeedsIdFix: typeof logRows = [];
  const invalidDateRows: typeof logRows = [];

  for (const r of logRows) {
    const dateOk = isValidRealCalendarDate(r.target_date);
    const canonicalId = `${r.task_id}:${r.target_date}`;
    if (dateOk && r.id === canonicalId) {
      claimedTaskDates.add(canonicalId);
    } else if (dateOk) {
      validDateNeedsIdFix.push(r);
    } else {
      invalidDateRows.push(r);
    }
  }

  for (const r of [...validDateNeedsIdFix, ...invalidDateRows]) {
    const fixedDate = sanitizeCalendarDate(r.target_date, fallbackToday);
    const canonicalId = `${r.task_id}:${fixedDate}`;
    if (claimedTaskDates.has(canonicalId)) {
      repairs.push({
        sql: `DELETE FROM daily_task_logs WHERE id = ?`,
        params: [r.id],
      });
    } else {
      claimedTaskDates.add(canonicalId);
      repairs.push({
        sql: `UPDATE daily_task_logs
              SET id = ?, target_date = ?, updated_at = MAX(?, updated_at + 1), sync_seq = ${CUR_SEQ}
              WHERE id = ?`,
        params: [canonicalId, fixedDate, now, r.id],
      });
    }
  }

  const spRows = await db.all<{
    id: string;
    calendar_type: string;
    origin_year: number | null;
    origin_month: number;
    origin_day: number;
    is_leap_month: number;
  }>(
    `SELECT id, calendar_type, origin_year, origin_month, origin_day, is_leap_month FROM special_days`,
  );
  for (const r of spRows) {
    const fixedMonth = Math.min(12, Math.max(1, r.origin_month));
    if (r.calendar_type === 'solar') {
      const checkYear = r.origin_year ?? 2024;
      const maxDay = new Date(Date.UTC(checkYear, fixedMonth, 0)).getUTCDate();
      const fixedDay = Math.min(maxDay, Math.max(1, r.origin_day));
      if (fixedMonth !== r.origin_month || fixedDay !== r.origin_day || r.is_leap_month !== 0) {
        repairs.push({
          sql: `UPDATE special_days
                SET origin_month = ?, origin_day = ?, is_leap_month = 0,
                    updated_at = MAX(?, updated_at + 1), sync_seq = ${CUR_SEQ}
                WHERE id = ?`,
          params: [fixedMonth, fixedDay, now, r.id],
        });
      }
    } else {
      const fixedDay = Math.min(30, Math.max(1, r.origin_day));
      if (fixedMonth !== r.origin_month || fixedDay !== r.origin_day) {
        repairs.push({
          sql: `UPDATE special_days
                SET origin_month = ?, origin_day = ?,
                    updated_at = MAX(?, updated_at + 1), sync_seq = ${CUR_SEQ}
                WHERE id = ?`,
          params: [fixedMonth, fixedDay, now, r.id],
        });
      }
    }
  }

  if (repairs.length > 0) {
    const CHUNK_SIZE = 39;
    const incStmt: SqlStatement = {
      sql: `UPDATE sync_meta SET value = value + 1 WHERE key = 'seq'`,
    };
    for (let i = 0; i < repairs.length; i += CHUNK_SIZE) {
      await db.batch([incStmt, ...repairs.slice(i, i + CHUNK_SIZE)]);
    }
  }
}

export async function ensureSchema(db: DbAdapter): Promise<void> {
  for (const stmt of INIT_SCHEMA_STATEMENTS) {
    await db.run(stmt);
  }
  // 兼容旧版数据库平滑升级：补齐 sync_seq 列与索引，以及 daily_tasks 重复规则列
  for (const table of SYNC_TABLES) {
    const cols = await db.all<{ name: string }>(`PRAGMA table_info(${table})`);
    if (!cols.some((c) => c.name === 'sync_seq')) {
      await db.run(`ALTER TABLE ${table} ADD COLUMN sync_seq INTEGER NOT NULL DEFAULT 0`);
    }
    if (table === 'daily_tasks') {
      if (!cols.some((c) => c.name === 'repeat_type')) {
        await db.run(`ALTER TABLE daily_tasks ADD COLUMN repeat_type TEXT NOT NULL DEFAULT 'daily'`);
      }
      if (!cols.some((c) => c.name === 'repeat_weekdays_json')) {
        await db.run(`ALTER TABLE daily_tasks ADD COLUMN repeat_weekdays_json TEXT NOT NULL DEFAULT '[]'`);
      }
      if (!cols.some((c) => c.name === 'repeat_month_day')) {
        await db.run(`ALTER TABLE daily_tasks ADD COLUMN repeat_month_day INTEGER`);
      }
    }
    await db.run(
      `CREATE INDEX IF NOT EXISTS idx_${table}_sync_seq ON ${table}(sync_seq)`,
    );
  }
  await sanitizeLegacyServerDates(db);
  // 幂等检查是否仍有 sync_seq = 0 的未初始化历史行（即使前一次升级中途失败后重启，也能彻底恢复）
  const needsBackfill = await db.get<{ has_zero: number }>(
    `SELECT (
       EXISTS(SELECT 1 FROM daily_tasks WHERE sync_seq = 0)
       OR EXISTS(SELECT 1 FROM daily_task_logs WHERE sync_seq = 0)
       OR EXISTS(SELECT 1 FROM todos WHERE sync_seq = 0)
       OR EXISTS(SELECT 1 FROM special_days WHERE sync_seq = 0)
     ) AS has_zero`,
  );
  if ((needsBackfill?.has_zero ?? 0) !== 0) {
    await db.batch([
      { sql: `UPDATE sync_meta SET value = value + 1 WHERE key = 'seq'` },
      ...SYNC_TABLES.map((table) => ({
        sql: `UPDATE ${table} SET sync_seq = (SELECT value FROM sync_meta WHERE key = 'seq') WHERE sync_seq = 0`,
      })),
    ]);
  }
}

/**
 * Cloudflare D1 数据库适配器
 */
export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<unknown>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch(statements: D1PreparedStatementLike[]): Promise<unknown[]>;
  exec(query: string): Promise<unknown>;
}

export class D1DbAdapter implements DbAdapter {
  constructor(private readonly d1: D1DatabaseLike) {}

  async all<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    const stmt = this.d1.prepare(sql).bind(...params);
    const res = await stmt.all<T>();
    return res.results ?? [];
  }

  async get<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T | null> {
    const stmt = this.d1.prepare(sql).bind(...params);
    const res = await stmt.first<T>();
    return res ?? null;
  }

  async run(sql: string, params: SqlParam[] = []): Promise<void> {
    await this.d1.prepare(sql).bind(...params).run();
  }

  async batch(statements: SqlStatement[]): Promise<BatchStatementResult[]> {
    if (statements.length === 0) return [];
    const prepared = statements.map((s) =>
      this.d1.prepare(s.sql).bind(...(s.params ?? [])),
    );
    const rawResults = await this.d1.batch(prepared);
    return rawResults.map((r) => {
      const res = r as
        | { meta?: { changes?: number }; changes?: number }
        | null
        | undefined;
      const changes =
        typeof res?.meta?.changes === 'number'
          ? res.meta.changes
          : typeof res?.changes === 'number'
            ? res.changes
            : 0;
      return { changes };
    });
  }

  async exec(sql: string): Promise<void> {
    await this.d1.exec(sql);
  }
}
