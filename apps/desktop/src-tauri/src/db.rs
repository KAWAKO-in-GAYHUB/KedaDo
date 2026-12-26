use anyhow::{ensure, Context, Result};
use heck::ToLowerCamelCase;
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value as V};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const TABLES: [&str; 4] = ["daily_tasks", "daily_task_logs", "todos", "special_days"];
pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}
pub fn init(db: &Connection) -> Result<()> {
    db.busy_timeout(Duration::from_secs(5))?;
    db.execute_batch("PRAGMA journal_mode=WAL; BEGIN IMMEDIATE;")?;
    db.execute_batch(include_str!("schema.sql"))?;
    migrate_daily_repeat(db)?;
    crate::reminders::migrate(db)?;
    for t in TABLES {
        db.execute_batch(&format!(
            "CREATE INDEX IF NOT EXISTS idx_{t}_dirty ON {t}(is_dirty)"
        ))?;
    }
    install_revision_triggers(db)?;
    db.execute_batch("COMMIT")?;
    Ok(())
}
pub fn meta(db: &Connection, key: &str) -> Result<String> {
    Ok(db
        .query_row("SELECT value FROM app_meta WHERE key=?", [key], |r| {
            r.get(0)
        })
        .optional()?
        .unwrap_or_default())
}
pub fn set(db: &Connection, key: &str, value: &str) -> Result<()> {
    db.execute("INSERT OR REPLACE INTO app_meta VALUES(?,?)", [key, value])?;
    Ok(())
}
// Only use table names from TABLES. Wire keys come from the v3 schema.
fn columns(db: &Connection, t: &str) -> Result<Vec<String>> {
    let mut q = db.prepare(&format!(
        "SELECT name FROM pragma_table_info('{t}') WHERE name NOT IN ('local_rev','is_dirty')"
    ))?;
    let cols = q
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(cols)
}
fn key(c: &str) -> String {
    c.trim_end_matches("_json").to_lower_camel_case()
}
pub fn rows(db: &Connection, t: &str, filter: &str, id: &str) -> Result<Vec<V>> {
    let cols = columns(db, t)?;
    let mut q = db.prepare(&format!(
        "SELECT {} FROM {t} WHERE ?1 IS NOT NULL AND {filter}",
        cols.join(",")
    ))?;
    let records = q
        .query_map([id], |r| {
            let mut row = json!({});
            for (i, c) in cols.iter().enumerate() {
                let value = match c.as_str() {
                    "is_archived"
                    | "is_all_day"
                    | "show_on_widget"
                    | "is_leap_month"
                    | "enable_countdown"
                    | "enable_cumulative"
                    | "cumulative_include_start_day" => json!(r.get::<_, bool>(i)?),
                    _ if c.ends_with("_json") => r.get::<_, V>(i)?,
                    _ => match r.get_ref(i)? {
                        rusqlite::types::ValueRef::Null => V::Null,
                        rusqlite::types::ValueRef::Integer(n) => json!(n),
                        _ => json!(r.get::<_, String>(i)?),
                    },
                };
                row[key(c)] = value;
            }
            Ok(row)
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(records)
}
fn migrate_daily_repeat(db: &Connection) -> Result<()> {
    let existing = columns(db, "daily_tasks")?;
    let mut altered = false;
    if !existing.iter().any(|c| c == "repeat_type") {
        db.execute_batch(
            "ALTER TABLE daily_tasks ADD COLUMN repeat_type TEXT NOT NULL DEFAULT 'daily';",
        )?;
        altered = true;
    }
    if !existing.iter().any(|c| c == "repeat_weekdays_json") {
        db.execute_batch(
            "ALTER TABLE daily_tasks ADD COLUMN repeat_weekdays_json TEXT NOT NULL DEFAULT '[]';",
        )?;
        altered = true;
    }
    if !existing.iter().any(|c| c == "repeat_month_day") {
        db.execute_batch("ALTER TABLE daily_tasks ADD COLUMN repeat_month_day INTEGER;")?;
        altered = true;
    }
    if altered {
        db.execute_batch("DROP TRIGGER IF EXISTS revision_daily_tasks_UPDATE;")?;
    }
    Ok(())
}
pub fn save(db: &Connection, t: &str, item: &V, dirty: bool) -> Result<()> {
    let cols = columns(db, t)?;
    let mut values = Vec::new();
    for c in &cols {
        let fallback_daily = json!("daily");
        let fallback_empty_arr = json!([]);
        let v = match item.get(key(c)) {
            Some(v) => v,
            None if t == "daily_tasks" && c == "repeat_type" => &fallback_daily,
            None if t == "daily_tasks" && c == "repeat_weekdays_json" => &fallback_empty_arr,
            None if t == "daily_tasks" && c == "repeat_month_day" => &V::Null,
            None => anyhow::bail!("缺少字段 {c}"),
        };
        if c.ends_with("_json") {
            ensure!(v.is_array(), "无效列表");
        } else {
            ensure!(!v.is_array() && !v.is_object(), "无效字段");
        }
        use rusqlite::types::Value as Sql;
        values.push(match v {
            V::String(s) => Sql::Text(s.clone()),
            V::Bool(b) => Sql::Integer(*b as i64),
            V::Null => Sql::Null,
            V::Number(n) => Sql::Integer(n.as_i64().context("整数越界")?),
            _ => Sql::Text(v.to_string()),
        });
    }
    let names = cols.join(",");
    let args = vec!["?"; cols.len()].join(",");
    let update = cols
        .iter()
        .map(|c| format!("{c}=excluded.{c}"))
        .collect::<Vec<_>>()
        .join(",");
    let flag = i32::from(dirty);
    db.execute(
        &format!(
            "INSERT INTO {t} ({names},is_dirty,local_rev) VALUES ({args},{flag},{flag})
 ON CONFLICT(id) DO UPDATE SET {update},is_dirty={flag},local_rev=local_rev+{flag}"
        ),
        rusqlite::params_from_iter(values),
    )?;
    Ok(())
}

pub fn edit(
    db: &mut Connection,
    kind: &str,
    mut item: V,
    action: &str,
    target: &str,
) -> Result<()> {
    let t = *TABLES
        .iter()
        .find(|t| t.to_lower_camel_case() == kind && **t != "daily_task_logs")
        .context("未知类型")?;
    let tx = db.transaction()?;
    let id = item["id"].as_str().context("缺少 ID")?.to_owned();
    let old = rows(&tx, t, "id=?1", &id)?.pop();
    let real_now = now();
    let mut version_stamp = real_now;
    if let Some(prev) = old {
        ensure!(
            prev["deletedAt"].is_null() && prev["updatedAt"] == item["updatedAt"],
            "条目已变动，请刷新后重试"
        );
        version_stamp = version_stamp.max(prev["updatedAt"].as_i64().unwrap() + 1);
        if action == "save" {
            item["createdAt"] = prev["createdAt"].clone();
        } else {
            let due = item["dueDate"].take();
            item = prev;
            if matches!(action, "check" | "undo") {
                item["dueDate"] = due;
            }
        }
    } else {
        ensure!(action == "save" && item["updatedAt"] == 0, "条目不存在");
        item["createdAt"] = json!(real_now);
    }
    ensure!(
        !item["title"].as_str().unwrap_or("").trim().is_empty(),
        "请填写标题"
    );
    match action {
        "save" => item["deletedAt"] = V::Null,
        "delete" => item["deletedAt"] = json!(version_stamp),
        "archive" if t == "daily_tasks" => item["isArchived"] = json!(item["isArchived"] != true),
        "toggle" if t == "todos" => {
            let done = item["status"] == "pending";
            item["status"] = json!(if done { "completed" } else { "pending" });
            item["completedAt"] = if done { json!(real_now) } else { V::Null };
        }
        "check" | "undo" if t == "daily_tasks" => {
            ensure!(
                item["isArchived"] == false && !target.is_empty(),
                "无法打卡"
            );
            let log_id = format!("{id}:{target}");
            // Normalize legacy UUIDs before the upsert on the canonical ID.
            tx.execute(
                "UPDATE daily_task_logs SET id=?1 WHERE task_id=?2 AND target_date=?3 AND id<>?1",
                rusqlite::params![log_id, id, target],
            )?;
            let mut log = rows(&tx, "daily_task_logs", "id=?1", &log_id)?
                .pop()
                .unwrap_or(V::Null);
            let undo = action == "undo";
            if undo {
                ensure!(
                    !log.is_null() && log["deletedAt"].is_null(),
                    "打卡状态已变化"
                );
            }
            version_stamp = version_stamp.max(log["updatedAt"].as_i64().unwrap_or(0) + 1);
            if undo {
                log["deletedAt"] = json!(version_stamp);
            } else {
                log = json!({"id":log_id,"taskId":id,"targetDate":target,"completedAt":real_now,"createdAt":log["createdAt"].as_i64().unwrap_or(real_now),"deletedAt":null});
            }
            log["updatedAt"] = json!(version_stamp);
            save(&tx, "daily_task_logs", &log, true)?;
        }
        _ => anyhow::bail!("操作无效"),
    }
    item["updatedAt"] = json!(version_stamp);
    save(&tx, t, &item, true)?;
    tx.commit()?;
    Ok(())
}
pub fn snapshot(db: &Connection) -> Result<V> {
    let mut data = json!({"revision":revision(db)?,"holidays":{},"url":meta(db,"url")?,"theme":meta(db,"theme")?,"hour":meta(db,"hour")?.parse::<u8>().unwrap_or(0),"cursor":meta(db,"cursor")?});
    let mut dirty = 0i64;
    for t in TABLES {
        dirty += db.query_row(
            &format!("SELECT count(*) FROM {t} WHERE is_dirty=1"),
            [],
            |r| r.get::<_, i64>(0),
        )?;
        data[t.to_lower_camel_case()] = json!(rows(db, t, "deleted_at IS NULL", "")?);
    }
    data["dirty"] = json!(dirty);
    let mut q = db.prepare("SELECT year,payload_json FROM holiday_overrides")?;
    for pair in q.query_map([], |r| Ok((r.get::<_, i32>(0)?, r.get::<_, V>(1)?)))? {
        let (year, v) = pair?;
        data["holidays"][year.to_string()] = v;
    }
    Ok(data)
}
pub fn revision(db: &Connection) -> Result<u64> {
    Ok(meta(db, "business_revision")?.parse()?)
}

// Track committed business writes, including remote merges and log pruning.
// Acknowledging a dirty row or replaying identical server data changes no business field.
fn install_revision_triggers(db: &Connection) -> Result<()> {
    db.execute_batch("INSERT OR IGNORE INTO app_meta VALUES('business_revision','0');")?;
    const BUMP: &str =
        "UPDATE app_meta SET value=CAST(value AS INTEGER)+1 WHERE key='business_revision';";
    for table in TABLES {
        let changed = columns(db, table)?
            .iter()
            .map(|col| format!("OLD.{col} IS NOT NEW.{col}"))
            .collect::<Vec<_>>()
            .join(" OR ");
        for action in ["INSERT", "DELETE", "UPDATE"] {
            let condition = if action == "UPDATE" {
                format!("WHEN {changed}")
            } else {
                String::new()
            };
            db.execute_batch(&format!(
                "CREATE TRIGGER IF NOT EXISTS revision_{table}_{action}
 AFTER {action} ON {table} {condition} BEGIN {BUMP} END;"
            ))?;
        }
    }
    // app_meta uses INSERT OR REPLACE: compare against the previous hour before replacement.
    db.execute_batch(&format!(
        "CREATE TRIGGER IF NOT EXISTS revision_hour BEFORE INSERT ON app_meta
 WHEN NEW.key='hour' AND NEW.value <> COALESCE((SELECT value FROM app_meta WHERE key='hour'),'0')
 BEGIN {BUMP} END;
 CREATE TRIGGER IF NOT EXISTS revision_hour_update AFTER UPDATE ON app_meta
 WHEN NEW.key='hour' AND NEW.value IS NOT OLD.value BEGIN {BUMP} END;"
    ))?;
    Ok(())
}

#[cfg(test)]
mod revision_tests {
    use super::*;
    #[test]
    fn counts_only_committed_business_changes() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        init(&db)?;
        set(&db, "hour", "0")?;
        set(&db, "theme", "dark")?;
        set(&db, "pause_until", "123")?;
        assert_eq!(revision(&db)?, 0);
        set(&db, "hour", "2")?;
        set(&db, "hour", "2")?;
        assert_eq!(revision(&db)?, 1);
        let fixture: V = serde_json::from_str(include_str!("../../test/sync.json"))?;
        for t in TABLES {
            let item = &fixture["changes"][t.to_lower_camel_case()][0];
            let r = revision(&db)?;
            save(&db, t, item, true)?;
            save(&db, t, item, false)?;
            assert_eq!(revision(&db)?, r + 1);
            let tx = db.transaction()?;
            tx.execute(&format!("DELETE FROM {t}"), [])?;
            tx.rollback()?;
            assert_eq!(revision(&db)?, r + 1);
            db.execute(&format!("UPDATE {t} SET updated_at=updated_at+1"), [])?;
            db.execute(&format!("DELETE FROM {t}"), [])?;
            assert_eq!(revision(&db)?, r + 3);
        }
        Ok(())
    }
}
