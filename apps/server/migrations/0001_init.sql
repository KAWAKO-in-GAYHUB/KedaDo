-- KedaDo (刻答清单) Initial Schema (v1)
-- 兼容标准 SQLite (Docker/Node) 与 Cloudflare D1

CREATE TABLE IF NOT EXISTS daily_tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  due_date TEXT NOT NULL,
  reminder_time TEXT,
  reminders_json TEXT NOT NULL DEFAULT '[]',
  is_archived INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_daily_tasks_updated_at ON daily_tasks(updated_at);
CREATE INDEX IF NOT EXISTS idx_daily_tasks_due_date ON daily_tasks(due_date);

CREATE TABLE IF NOT EXISTS daily_task_logs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  target_date TEXT NOT NULL,
  completed_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  UNIQUE(task_id, target_date)
);
CREATE INDEX IF NOT EXISTS idx_daily_task_logs_updated_at ON daily_task_logs(updated_at);
CREATE INDEX IF NOT EXISTS idx_daily_task_logs_task_id ON daily_task_logs(task_id);

CREATE TABLE IF NOT EXISTS todos (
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
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_todos_updated_at ON todos(updated_at);
CREATE INDEX IF NOT EXISTS idx_todos_due_date ON todos(due_date);
CREATE INDEX IF NOT EXISTS idx_todos_status ON todos(status);

CREATE TABLE IF NOT EXISTS special_days (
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
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_special_days_updated_at ON special_days(updated_at);

CREATE TABLE IF NOT EXISTS holiday_overrides (
  year INTEGER PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
