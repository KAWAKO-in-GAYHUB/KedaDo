-- KedaDo Migration 0004: 每日清单自定义重复规则字段
ALTER TABLE daily_tasks ADD COLUMN repeat_type TEXT NOT NULL DEFAULT 'daily';
ALTER TABLE daily_tasks ADD COLUMN repeat_weekdays_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE daily_tasks ADD COLUMN repeat_month_day INTEGER;
