-- KedaDo (刻答清单) Incremental Migration 0003
-- 清洗历史非法公历/农历日期（含 2026-02-30、2026-13-01、2026-00-01、2026-12-00、2026-12-32、乱码等）与非规范打卡日志 ID。
-- 使用 SQLite NULL 安全的 `date(col) IS col` 判定，绝不因 SQL 三值逻辑漏掉返回 NULL 的非法日期，
-- 同时原样保留 2101-01-01、2024-02-29 等一切合法公历日期，仅在存在待修复行时推进 sync_seq 与 updated_at。

-- 1. 仅当四张表中存在待修复数据时推进一次 sync_meta.seq，确保已同步客户端可增量拉取修复结果
UPDATE sync_meta
SET value = value + 1
WHERE key = 'seq'
  AND (
    EXISTS (
      SELECT 1 FROM daily_tasks
      WHERE NOT (
        due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
        AND CAST(substr(due_date, 1, 4) AS INTEGER) >= 1
        AND date(due_date) IS due_date
      )
    )
    OR EXISTS (
      SELECT 1 FROM todos
      WHERE due_date IS NOT NULL
        AND NOT (
          due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
          AND CAST(substr(due_date, 1, 4) AS INTEGER) >= 1
          AND date(due_date) IS due_date
        )
    )
    OR EXISTS (
      SELECT 1 FROM daily_task_logs
      WHERE id != task_id || ':' || target_date
         OR NOT (
           target_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
           AND CAST(substr(target_date, 1, 4) AS INTEGER) >= 1
           AND date(target_date) IS target_date
         )
    )
    OR EXISTS (
      SELECT 1 FROM special_days
      WHERE origin_month < 1 OR origin_month > 12 OR origin_day < 1
         OR (calendar_type = 'lunar' AND origin_day > 30)
         OR (
           calendar_type = 'solar'
           AND (
             is_leap_month != 0
             OR origin_day > CAST(
               strftime(
                 '%d',
                 printf('%04d-%02d-01', COALESCE(origin_year, 2024), MIN(12, MAX(1, origin_month))),
                 '+1 month',
                 '-1 day'
               ) AS INTEGER
             )
           )
         )
    )
  );

-- 2. 清洗 daily_tasks 非法 due_date
UPDATE daily_tasks
SET due_date = CASE
      WHEN due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND CAST(substr(due_date, 1, 4) AS INTEGER) >= 1 THEN
        printf(
          '%04d-%02d-%02d',
          CAST(substr(due_date, 1, 4) AS INTEGER),
          MIN(12, MAX(1, CAST(substr(due_date, 6, 2) AS INTEGER))),
          MIN(
            CAST(
              strftime(
                '%d',
                printf('%04d-%02d-01', CAST(substr(due_date, 1, 4) AS INTEGER), MIN(12, MAX(1, CAST(substr(due_date, 6, 2) AS INTEGER)))),
                '+1 month',
                '-1 day'
              ) AS INTEGER
            ),
            MAX(1, CAST(substr(due_date, 9, 2) AS INTEGER))
          )
        )
      ELSE date('now')
    END,
    updated_at = MAX(CAST(strftime('%s', 'now') AS INTEGER) * 1000, updated_at + 1),
    sync_seq = (SELECT value FROM sync_meta WHERE key = 'seq')
WHERE NOT (
  due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
  AND CAST(substr(due_date, 1, 4) AS INTEGER) >= 1
  AND date(due_date) IS due_date
);

-- 3. 清洗 todos 非法 due_date（合法日期包括 2101-01-01 等原样保留）
UPDATE todos
SET due_date = CASE
      WHEN due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND CAST(substr(due_date, 1, 4) AS INTEGER) >= 1 THEN
        printf(
          '%04d-%02d-%02d',
          CAST(substr(due_date, 1, 4) AS INTEGER),
          MIN(12, MAX(1, CAST(substr(due_date, 6, 2) AS INTEGER))),
          MIN(
            CAST(
              strftime(
                '%d',
                printf('%04d-%02d-01', CAST(substr(due_date, 1, 4) AS INTEGER), MIN(12, MAX(1, CAST(substr(due_date, 6, 2) AS INTEGER)))),
                '+1 month',
                '-1 day'
              ) AS INTEGER
            ),
            MAX(1, CAST(substr(due_date, 9, 2) AS INTEGER))
          )
        )
      ELSE date('now')
    END,
    updated_at = MAX(CAST(strftime('%s', 'now') AS INTEGER) * 1000, updated_at + 1),
    sync_seq = (SELECT value FROM sync_meta WHERE key = 'seq')
WHERE due_date IS NOT NULL
  AND NOT (
    due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND CAST(substr(due_date, 1, 4) AS INTEGER) >= 1
    AND date(due_date) IS due_date
  );

-- 4. 清洗 daily_task_logs：先仅删除确认与已合法记录或更新的同目标日期脏记录冲突的重复脏行，再规范化更新
DELETE FROM daily_task_logs
WHERE NOT (
  target_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
  AND CAST(substr(target_date, 1, 4) AS INTEGER) >= 1
  AND date(target_date) IS target_date
)
  AND EXISTS (
    SELECT 1
    FROM daily_task_logs other
    WHERE other.id != daily_task_logs.id
      AND other.task_id = daily_task_logs.task_id
      AND (
        CASE
          WHEN other.target_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND CAST(substr(other.target_date, 1, 4) AS INTEGER) >= 1 AND date(other.target_date) IS other.target_date THEN other.target_date
          WHEN other.target_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND CAST(substr(other.target_date, 1, 4) AS INTEGER) >= 1 THEN
            printf(
              '%04d-%02d-%02d',
              CAST(substr(other.target_date, 1, 4) AS INTEGER),
              MIN(12, MAX(1, CAST(substr(other.target_date, 6, 2) AS INTEGER))),
              MIN(
                CAST(
                  strftime(
                    '%d',
                    printf('%04d-%02d-01', CAST(substr(other.target_date, 1, 4) AS INTEGER), MIN(12, MAX(1, CAST(substr(other.target_date, 6, 2) AS INTEGER)))),
                    '+1 month',
                    '-1 day'
                  ) AS INTEGER
                ),
                MAX(1, CAST(substr(other.target_date, 9, 2) AS INTEGER))
              )
            )
          ELSE date('now')
        END
      ) = (
        CASE
          WHEN daily_task_logs.target_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND CAST(substr(daily_task_logs.target_date, 1, 4) AS INTEGER) >= 1 THEN
            printf(
              '%04d-%02d-%02d',
              CAST(substr(daily_task_logs.target_date, 1, 4) AS INTEGER),
              MIN(12, MAX(1, CAST(substr(daily_task_logs.target_date, 6, 2) AS INTEGER))),
              MIN(
                CAST(
                  strftime(
                    '%d',
                    printf('%04d-%02d-01', CAST(substr(daily_task_logs.target_date, 1, 4) AS INTEGER), MIN(12, MAX(1, CAST(substr(daily_task_logs.target_date, 6, 2) AS INTEGER)))),
                    '+1 month',
                    '-1 day'
                  ) AS INTEGER
                ),
                MAX(1, CAST(substr(daily_task_logs.target_date, 9, 2) AS INTEGER))
              )
            )
          ELSE date('now')
        END
      )
      AND (
        (other.target_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND CAST(substr(other.target_date, 1, 4) AS INTEGER) >= 1 AND date(other.target_date) IS other.target_date)
        OR other.updated_at > daily_task_logs.updated_at
        OR (other.updated_at = daily_task_logs.updated_at AND other.id < daily_task_logs.id)
      )
  );

UPDATE daily_task_logs
SET target_date = CASE
      WHEN target_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND CAST(substr(target_date, 1, 4) AS INTEGER) >= 1 AND date(target_date) IS target_date THEN target_date
      WHEN target_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND CAST(substr(target_date, 1, 4) AS INTEGER) >= 1 THEN
        printf(
          '%04d-%02d-%02d',
          CAST(substr(target_date, 1, 4) AS INTEGER),
          MIN(12, MAX(1, CAST(substr(target_date, 6, 2) AS INTEGER))),
          MIN(
            CAST(
              strftime(
                '%d',
                printf('%04d-%02d-01', CAST(substr(target_date, 1, 4) AS INTEGER), MIN(12, MAX(1, CAST(substr(target_date, 6, 2) AS INTEGER)))),
                '+1 month',
                '-1 day'
              ) AS INTEGER
            ),
            MAX(1, CAST(substr(target_date, 9, 2) AS INTEGER))
          )
        )
      ELSE date('now')
    END,
    id = task_id || ':' || (
      CASE
        WHEN target_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND CAST(substr(target_date, 1, 4) AS INTEGER) >= 1 AND date(target_date) IS target_date THEN target_date
        WHEN target_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND CAST(substr(target_date, 1, 4) AS INTEGER) >= 1 THEN
          printf(
            '%04d-%02d-%02d',
            CAST(substr(target_date, 1, 4) AS INTEGER),
            MIN(12, MAX(1, CAST(substr(target_date, 6, 2) AS INTEGER))),
            MIN(
              CAST(
                strftime(
                  '%d',
                  printf('%04d-%02d-01', CAST(substr(target_date, 1, 4) AS INTEGER), MIN(12, MAX(1, CAST(substr(target_date, 6, 2) AS INTEGER)))),
                  '+1 month',
                  '-1 day'
                ) AS INTEGER
              ),
              MAX(1, CAST(substr(target_date, 9, 2) AS INTEGER))
            )
          )
        ELSE date('now')
      END
    ),
    updated_at = MAX(CAST(strftime('%s', 'now') AS INTEGER) * 1000, updated_at + 1),
    sync_seq = (SELECT value FROM sync_meta WHERE key = 'seq')
WHERE id != task_id || ':' || target_date
   OR NOT (
     target_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
     AND CAST(substr(target_date, 1, 4) AS INTEGER) >= 1
     AND date(target_date) IS target_date
   );

-- 5. 清洗 special_days 非法公历/农历月日与公历误标闰月
UPDATE special_days
SET origin_month = MIN(12, MAX(1, origin_month)),
    origin_day = MIN(
      CAST(
        strftime(
          '%d',
          printf('%04d-%02d-01', COALESCE(origin_year, 2024), MIN(12, MAX(1, origin_month))),
          '+1 month',
          '-1 day'
        ) AS INTEGER
      ),
      MAX(1, origin_day)
    ),
    is_leap_month = 0,
    updated_at = MAX(CAST(strftime('%s', 'now') AS INTEGER) * 1000, updated_at + 1),
    sync_seq = (SELECT value FROM sync_meta WHERE key = 'seq')
WHERE calendar_type = 'solar'
  AND (
    origin_month < 1 OR origin_month > 12 OR origin_day < 1 OR is_leap_month != 0
    OR origin_day > CAST(
      strftime(
        '%d',
        printf('%04d-%02d-01', COALESCE(origin_year, 2024), MIN(12, MAX(1, origin_month))),
        '+1 month',
        '-1 day'
      ) AS INTEGER
    )
  );

UPDATE special_days
SET origin_month = MIN(12, MAX(1, origin_month)),
    origin_day = MIN(30, MAX(1, origin_day)),
    updated_at = MAX(CAST(strftime('%s', 'now') AS INTEGER) * 1000, updated_at + 1),
    sync_seq = (SELECT value FROM sync_meta WHERE key = 'seq')
WHERE calendar_type = 'lunar'
  AND (origin_month < 1 OR origin_month > 12 OR origin_day < 1 OR origin_day > 30);
