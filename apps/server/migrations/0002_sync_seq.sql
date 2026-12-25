-- KedaDo (刻答清单) Incremental Migration 0002
-- 新增单调同步游标 sync_meta / sync_seq，并统一历史打卡日志为确定性 ID (task_id:target_date)

CREATE TABLE IF NOT EXISTS sync_meta (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
INSERT OR IGNORE INTO sync_meta (key, value) VALUES ('seq', 0);

ALTER TABLE daily_tasks ADD COLUMN sync_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE daily_task_logs ADD COLUMN sync_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE todos ADD COLUMN sync_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE special_days ADD COLUMN sync_seq INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_daily_tasks_sync_seq ON daily_tasks(sync_seq);
CREATE INDEX IF NOT EXISTS idx_daily_task_logs_sync_seq ON daily_task_logs(sync_seq);
CREATE INDEX IF NOT EXISTS idx_todos_sync_seq ON todos(sync_seq);
CREATE INDEX IF NOT EXISTS idx_special_days_sync_seq ON special_days(sync_seq);

UPDATE sync_meta SET value = value + 1 WHERE key = 'seq';
UPDATE daily_tasks SET sync_seq = (SELECT value FROM sync_meta WHERE key = 'seq') WHERE sync_seq = 0;
UPDATE daily_task_logs SET id = task_id || ':' || target_date WHERE id != task_id || ':' || target_date;
UPDATE daily_task_logs SET sync_seq = (SELECT value FROM sync_meta WHERE key = 'seq') WHERE sync_seq = 0;
UPDATE todos SET sync_seq = (SELECT value FROM sync_meta WHERE key = 'seq') WHERE sync_seq = 0;
UPDATE special_days SET sync_seq = (SELECT value FROM sync_meta WHERE key = 'seq') WHERE sync_seq = 0;
