CREATE TABLE IF NOT EXISTS daily_tasks (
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
  is_dirty INTEGER NOT NULL DEFAULT 0,
  local_rev INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS daily_task_logs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  target_date TEXT NOT NULL,
  completed_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  is_dirty INTEGER NOT NULL DEFAULT 0,
  local_rev INTEGER NOT NULL DEFAULT 0,
  UNIQUE(task_id, target_date)
);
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
  deleted_at INTEGER,
  is_dirty INTEGER NOT NULL DEFAULT 0,
  local_rev INTEGER NOT NULL DEFAULT 0
);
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
  deleted_at INTEGER,
  is_dirty INTEGER NOT NULL DEFAULT 0,
  local_rev INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS holiday_overrides (
  year INTEGER PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS app_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS scheduled_reminders(id TEXT PRIMARY KEY,entity_id TEXT NOT NULL,trigger_at INTEGER NOT NULL,payload_json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS scheduled_time ON scheduled_reminders(trigger_at);
PRAGMA user_version=3;
