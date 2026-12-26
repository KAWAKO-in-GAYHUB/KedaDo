use crate::db::*;
use anyhow::{ensure, Context, Result};
use heck::ToLowerCamelCase;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value as V};
use std::{collections::HashMap, net::Ipv4Addr, time::Duration};

pub(crate) fn endpoint(raw: &str) -> Result<String> {
    let url = reqwest::Url::parse(raw.trim())?;
    let host = url.host_str().context("缺少主机名")?;
    ensure!(
        url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "地址不能含凭据、查询或片段"
    );
    ensure!(
        url.scheme() == "https"
            || (url.scheme() == "http"
                && (host == "[::1]"
                    || host == "localhost"
                    || host == "127.0.0.1"
                    || host.parse::<Ipv4Addr>().is_ok_and(|ip| ip.is_private()))),
        "公网必须使用 HTTPS"
    );
    Ok(url.as_str().trim_end_matches('/').into())
}
pub(crate) fn credential(url: &str) -> Result<keyring::Entry> {
    Ok(keyring::Entry::new("KedaDo", url)?)
}
trait Vault {
    fn read(&self, url: &str) -> Result<Option<String>>;
    fn write(&self, url: &str, value: Option<&str>) -> Result<()>;
}
struct SystemVault;
impl Vault for SystemVault {
    fn read(&self, url: &str) -> Result<Option<String>> {
        match credential(url)?.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
    fn write(&self, url: &str, value: Option<&str>) -> Result<()> {
        let entry = credential(url)?;
        match value {
            Some(key) => entry.set_password(key)?,
            None => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(e) => return Err(e.into()),
            },
        }
        Ok(())
    }
}
pub fn configure(db: &mut Connection, url: &str, key: &str, migrate: bool) -> Result<()> {
    configure_with(db, url, key, migrate, &SystemVault)
}
// A pending cleanup survives a crash between committing the switch and deleting the old key.
fn cleanup(db: &Connection, vault: &impl Vault) -> Result<()> {
    let old = meta(db, "credential_cleanup")?;
    if !old.is_empty() {
        vault
            .write(&old, None)
            .context("旧凭据清理失败，请再次保存同步配置")?;
        set(db, "credential_cleanup", "")?;
    }
    Ok(())
}
fn configure_with(
    db: &mut Connection,
    url: &str,
    key: &str,
    migrate: bool,
    vault: &impl Vault,
) -> Result<()> {
    cleanup(db, vault)?;
    let tx = db.transaction()?;
    let old = meta(&tx, "last_url")?;
    let base = if url.trim().is_empty() {
        String::new()
    } else {
        endpoint(url)?
    };
    let changed = !old.is_empty() && !base.is_empty() && old != base;
    ensure!(!changed || migrate, "换服前请确认迁移本机全部数据");
    let key = key.trim();
    let previous = if base.is_empty() {
        None
    } else {
        let previous = vault.read(&base)?;
        ensure!(
            !key.is_empty()
                || (base == old && previous.as_deref().is_some_and(|s| !s.trim().is_empty())),
            "请输入服务器的 API Key"
        );
        set(&tx, "last_url", &base)?;
        previous
    };
    if changed {
        for t in TABLES {
            tx.execute(
                &format!("UPDATE {t} SET is_dirty=1,local_rev=local_rev+1"),
                [],
            )?;
        }
        tx.execute("DELETE FROM holiday_overrides", [])?;
        set(&tx, "cursor", "0")?;
        set(&tx, "holiday_day", "")?;
    }
    if !old.is_empty() && old != base {
        set(&tx, "credential_cleanup", &old)?;
    }
    set(&tx, "url", &base)?;
    let next = epoch(&tx)? + 1;
    set(&tx, "config_epoch", &next.to_string())?;
    let replace = !base.is_empty() && !key.is_empty();
    if replace {
        vault.write(&base, Some(key))?;
    }
    if let Err(err) = tx.commit() {
        if replace {
            vault
                .write(&base, previous.as_deref())
                .context("配置提交失败，凭据还原失败，请重新配置")?;
        }
        return Err(err.into());
    }
    cleanup(db, vault)
}
fn epoch(db: &Connection) -> Result<u64> {
    Ok(meta(db, "config_epoch")?.parse().unwrap_or(0))
}
fn guard(db: &Connection, e: u64) -> Result<()> {
    ensure!(epoch(db)? == e, "同步配置已切换");
    Ok(())
}
type Revisions = HashMap<(String, String), i64>;
struct Batch {
    body: V,
    before: Revisions,
    sent: Revisions,
    epoch: u64,
}
fn collect(db: &Connection, e: u64) -> Result<Batch> {
    guard(db, e)?;
    let since = meta(db, "cursor")?.parse::<u64>().unwrap_or(0);
    let mut page = Batch {
        body: json!({"since":since,"changes":{}}),
        before: HashMap::new(),
        sent: HashMap::new(),
        epoch: e,
    };
    for t in TABLES {
        let mut q = db.prepare(&format!(
            "SELECT id,local_rev FROM {t} WHERE is_dirty=1 ORDER BY rowid"
        ))?;
        let mut list = vec![];
        for row in q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
            let (id, rev) = row?;
            page.before.insert((t.into(), id.clone()), rev);
            if page.sent.len() < 35 {
                list.extend(rows(db, t, "id=?1", &id)?);
                page.sent.insert((t.into(), id), rev);
            }
        }
        page.body["changes"][t.to_lower_camel_case()] = json!(list);
    }
    Ok(page)
}
fn log_key(raw: &V) -> Result<String> {
    Ok(format!(
        "{}:{}",
        raw["taskId"].as_str().context("任务 ID")?,
        raw["targetDate"].as_str().context("目标日期")?
    ))
}
const REQUIRED_SYNC_SCHEMA_VERSION: u64 = 4;
const SYNC_MISMATCH_PREFIX: &str = "SYNC_SCHEMA_MISMATCH:";

fn verify_sync_compatibility(reply: &V) -> Result<()> {
    let schema_ver = reply
        .get("schemaVersion")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    if schema_ver < REQUIRED_SYNC_SCHEMA_VERSION {
        anyhow::bail!(
            "{SYNC_MISMATCH_PREFIX}检测到服务端版本过旧（schemaVersion={schema_ver}，当前客户端要求 >= {REQUIRED_SYNC_SCHEMA_VERSION}），已停止同步以保护本地数据。请先升级同步服务端后再试。"
        );
    }
    if let Some(tasks) = reply["changes"]["dailyTasks"].as_array() {
        for raw in tasks {
            if raw.get("repeatType").is_none()
                || raw.get("repeatWeekdays").is_none()
                || raw.get("repeatMonthDay").is_none()
            {
                anyhow::bail!(
                    "{SYNC_MISMATCH_PREFIX}检测到服务端返回的每日清单缺少自定义重复规则字段，与当前客户端不匹配，已停止同步以保护本地数据。请先升级同步服务端后再试。"
                );
            }
        }
    }
    Ok(())
}

fn apply(db: &mut Connection, page: &Batch, reply: &V) -> Result<()> {
    verify_sync_compatibility(reply)?;
    let tx = db.transaction()?;
    guard(&tx, page.epoch)?;
    let cursor = reply["cursor"].as_u64().context("无效同步游标")?;
    ensure!(
        cursor >= page.body["since"].as_u64().unwrap() && reply["serverTime"].is_number(),
        "服务端游标或时间异常"
    );
    let echoes = reply["changes"]["dailyTaskLogs"]
        .as_array()
        .context("缺少打卡列表")?
        .iter()
        .map(log_key)
        .collect::<Result<std::collections::HashSet<_>>>()?;
    for ((t, id), rev) in &page.sent {
        tx.execute(
            &format!("UPDATE {t} SET is_dirty=0 WHERE id=? AND local_rev=?"),
            params![id, rev],
        )?;
    }
    for t in TABLES {
        for raw in reply["changes"][t.to_lower_camel_case()]
            .as_array()
            .context("缺少同步列表")?
        {
            let mut remote = raw.clone();
            if t == "daily_task_logs" {
                remote["id"] = json!(log_key(raw)?);
            }
            let id = remote["id"].as_str().context("缺少 ID")?.to_owned();
            let stamp = remote["updatedAt"].as_i64().context("缺少时间")?;
            ensure!((0..9007199254740991).contains(&stamp), "时间越界");
            let sql = format!(
                "SELECT updated_at,deleted_at IS NOT NULL,is_dirty,local_rev FROM {t} WHERE id=?"
            );
            let local = tx
                .query_row(&sql, [&id], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, bool>(1)?,
                        r.get::<_, bool>(2)?,
                        r.get::<_, i64>(3)?,
                    ))
                })
                .optional()?;
            if let Some((at, deleted, dirty, rev)) = local {
                if dirty && page.before.get(&(t.into(), id.clone())) != Some(&rev) {
                    tx.execute(
                        &format!("UPDATE {t} SET updated_at=max(updated_at,?) WHERE id=?"),
                        params![stamp + 1, &id],
                    )?;
                    continue;
                }
                if at > stamp || (at == stamp && deleted && remote["deletedAt"].is_null()) {
                    continue;
                }
                if t == "daily_tasks" && remote.get("repeatType").is_none() {
                    if let Some((rt, rw, rm)) = tx
                        .query_row(
                            "SELECT repeat_type, repeat_weekdays_json, repeat_month_day FROM daily_tasks WHERE id=?",
                            [&id],
                            |r| {
                                Ok((
                                    r.get::<_, String>(0)?,
                                    r.get::<_, V>(1)?,
                                    r.get::<_, Option<i64>>(2)?,
                                ))
                            },
                        )
                        .optional()?
                    {
                        remote["repeatType"] = json!(rt);
                        remote["repeatWeekdays"] = rw;
                        remote["repeatMonthDay"] = match rm {
                            Some(d) => json!(d),
                            None => V::Null,
                        };
                    }
                }
            }
            save(&tx, t, &remote, false)?;
            if t == "daily_tasks" {
                // Drop only rejected, previously unconfirmed checks. Preserve confirmed history.
                for ((table, lid), rev) in &page.before {
                    if table != "daily_task_logs" || echoes.contains(lid) {
                        continue;
                    }
                    tx.execute("DELETE FROM daily_task_logs WHERE id=? AND local_rev=? AND task_id=? AND deleted_at IS NULL AND target_date>=? AND updated_at<=?",params![lid,rev,&id,remote["dueDate"].as_str(),stamp])?;
                }
            }
        }
    }
    set(&tx, "cursor", &cursor.to_string())?;
    tx.commit()?;
    Ok(())
}

pub async fn run(state: &crate::Store, probe: bool, today: String) -> Result<String> {
    let _busy = state.busy.try_lock().context("正在同步")?;
    let (base, key, e) = {
        let db = state.lock()?;
        let base = endpoint(&meta(&db, "url")?)?;
        let key = credential(&base)?.get_password()?;
        (base, key, epoch(&db)?)
    };
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()?;
    if probe {
        for path in ["/health", "/api/v1/dashboard/today"] {
            let res = probe_request(&http, &base, path, &key).send().await?;
            ensure!(res.status() == 200, "连接失败 {}", res.status());
            res.json::<V>().await?;
        }
        return Ok("连接与鉴权成功".into());
    }
    for n in 0..50 {
        let page = collect(&*state.lock()?, e)?;
        let res = http
            .post(format!("{base}/api/v1/sync"))
            .bearer_auth(&key)
            .json(&page.body)
            .send()
            .await?;
        ensure!(res.status() == 200, "同步失败 {}", res.status());
        let reply = res.json::<V>().await?;
        apply(&mut *state.lock()?, &page, &reply)?;
        if page.sent.len() < 35 {
            break;
        }
        ensure!(n < 49, "已同步 50 页，请继续同步");
    }
    let result = refresh_holidays(state, &http, &base, &key, e, &today).await;
    guard(&*state.lock()?, e)?;
    Ok(sync_message(result).into())
}
fn probe_request(
    http: &reqwest::Client,
    base: &str,
    path: &str,
    key: &str,
) -> reqwest::RequestBuilder {
    let req = http.get(format!("{base}{path}"));
    if path == "/health" {
        req
    } else {
        req.bearer_auth(key)
    }
}
fn sync_message(result: Result<()>) -> &'static str {
    if result.is_ok() {
        "同步完成"
    } else {
        "同步完成，节假日更新失败，已保留本地日历"
    }
}
fn begin_holidays(db: &Connection, e: u64, today: &str) -> Result<bool> {
    guard(db, e)?;
    if meta(db, "holiday_day")? == today {
        return Ok(false);
    }
    // Record the attempt, including failures, before releasing the connection.
    set(db, "holiday_day", today)?;
    Ok(true)
}
async fn refresh_holidays(
    state: &crate::Store,
    http: &reqwest::Client,
    base: &str,
    key: &str,
    e: u64,
    today: &str,
) -> Result<()> {
    let year = today.get(..4).context("无效日期")?.parse::<i32>()?;
    if !begin_holidays(&*state.lock()?, e, today)? {
        return Ok(());
    }
    let mut failed = false;
    for y in [year, year + 1] {
        if fetch_year(state, http, base, key, e, y).await.is_err() {
            failed = true;
        }
    }
    ensure!(!failed, "节假日更新失败");
    Ok(())
}
async fn fetch_year(
    state: &crate::Store,
    http: &reqwest::Client,
    base: &str,
    key: &str,
    e: u64,
    y: i32,
) -> Result<()> {
    guard(&*state.lock()?, e)?;
    let res = http
        .get(format!("{base}/api/v1/holidays/{y}"))
        .bearer_auth(&key)
        .send()
        .await?;
    let status = res.status().as_u16();
    let schedule = if status == 200 {
        let s = res.json::<V>().await?;
        ensure!(s["year"] == y && s["days"].is_object(), "假期数据无效");
        Some(s)
    } else {
        ensure!(status == 404, "假期请求失败");
        None
    };
    let db = state.lock()?;
    guard(&db, e)?;
    if let Some(s) = schedule {
        db.execute(
            "INSERT OR REPLACE INTO holiday_overrides VALUES(?,?,?)",
            params![y, s, now()],
        )?;
    } else {
        db.execute("DELETE FROM holiday_overrides WHERE year=?", [y])?;
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn database() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        init(&db).unwrap();
        db
    }
    fn task(id: usize) -> V {
        json!({"id":id.to_string(),"title":"阅读","notes":"","dueDate":"2026-12-21","repeatType":"daily","repeatWeekdays":[],"repeatMonthDay":null,"reminderTime":null,"reminders":[{"triggerType":"on_time","offsetValue":0}],"isArchived":false,"sortOrder":0,"createdAt":1,"updatedAt":2,"deletedAt":null})
    }
    fn reply(tasks: Vec<V>) -> V {
        json!({"cursor":8,"serverTime":123,"schemaVersion":4,"changes":{"dailyTasks":tasks,"dailyTaskLogs":[],"todos":[],"specialDays":[]}})
    }
    #[test]
    fn check_undo_and_rollback() -> Result<()> {
        let mut db = database();
        save(&db, "daily_tasks", &task(1), true)?;
        let mut a = task(1);
        a["dueDate"] = json!("2026-12-25");
        db.execute_batch("CREATE TRIGGER fail BEFORE UPDATE ON daily_tasks BEGIN SELECT RAISE(ABORT,'rollback'); END;")?;
        assert!(edit(&mut db, "dailyTasks", a.clone(), "check", "2026-12-21").is_err());
        assert!(rows(&db, "daily_task_logs", "1", "")?.is_empty());
        db.execute_batch("DROP TRIGGER fail")?;
        edit(&mut db, "dailyTasks", a, "check", "2026-12-21")?;
        let data = snapshot(&db)?;
        assert_eq!(data["dailyTaskLogs"][0]["id"], "1:2026-12-21");
        let mut a = data["dailyTasks"][0].clone();
        a["dueDate"] = json!("2026-12-21");
        edit(&mut db, "dailyTasks", a, "undo", "2026-12-21")?;
        assert!(snapshot(&db)?["dailyTaskLogs"]
            .as_array()
            .unwrap()
            .is_empty());
        assert!(collect(&db, 0)?.body["changes"]["dailyTaskLogs"][0]["deletedAt"].is_number());
        Ok(())
    }
    #[test]
    fn wire_and_pages() -> Result<()> {
        let mut db = database();
        for i in 0..37 {
            save(&db, "daily_tasks", &task(i), true)?;
        }
        let page = collect(&db, 0)?;
        assert_eq!(page.body["changes"]["dailyTasks"][0], task(0));
        assert_eq!(page.sent.len(), 35);
        apply(&mut db, &page, &reply(vec![]))?;
        let next = collect(&db, 0)?;
        assert_eq!(next.sent.len(), 2);
        assert_eq!(next.body["since"], 8);
        Ok(())
    }
    #[test]
    fn lww_and_tombstone() -> Result<()> {
        let mut db = database();
        save(&db, "daily_tasks", &task(1), false)?;
        let mut remote = task(1);
        remote["deletedAt"] = json!(2);
        let p = collect(&db, 0)?;
        apply(&mut db, &p, &reply(vec![remote]))?;
        apply(&mut db, &p, &reply(vec![task(1)]))?;
        assert!(snapshot(&db)?["dailyTasks"].as_array().unwrap().is_empty());
        let mut fresh = task(1);
        fresh["updatedAt"] = json!(3);
        apply(&mut db, &p, &reply(vec![fresh]))?;
        assert_eq!(snapshot(&db)?["dailyTasks"][0]["updatedAt"], 3);
        Ok(())
    }
    #[test]
    fn epoch_and_inflight() -> Result<()> {
        let mut db = database();
        save(&db, "daily_tasks", &task(1), true)?;
        let page = collect(&db, 0)?;
        let mut newer = task(1);
        newer["title"] = json!("本地编辑");
        save(&db, "daily_tasks", &newer, true)?;
        let mut remote = task(1);
        remote["updatedAt"] = json!(100);
        apply(&mut db, &page, &reply(vec![remote]))?;
        let next = collect(&db, 0)?;
        assert_eq!(next.body["changes"]["dailyTasks"][0]["updatedAt"], 101);
        assert_eq!(next.body["changes"]["dailyTasks"][0]["title"], "本地编辑");
        configure(&mut db, "", "", false)?;
        assert!(apply(&mut db, &next, &reply(vec![task(2)])).is_err());
        assert_eq!(collect(&db, 1)?.sent.len(), 1);
        Ok(())
    }
    #[test]
    fn transport() {
        for s in [
            "http://localhost:80",
            "http://127.0.0.1",
            "http://172.31.1.1",
            "https://example.com",
        ] {
            assert!(endpoint(s).is_ok());
        }
        for s in [
            "http://172.32.1.1",
            "http://localhost.example.org",
            "http://example.org",
            "https://key@example.org",
        ] {
            assert!(endpoint(s).is_err());
        }
    }

    #[test]
    fn shared_fixture_roundtrip_and_crud() -> Result<()> {
        let mut db = database();
        let wire: V = serde_json::from_str(include_str!("../../test/sync.json"))?;
        for t in TABLES {
            for item in wire["changes"][t.to_lower_camel_case()].as_array().unwrap() {
                save(&db, t, item, true)?;
            }
        }
        assert_eq!(collect(&db, 0)?.body, wire);
        let todo = wire["changes"]["todos"][0].clone();
        edit(&mut db, "todos", todo.clone(), "toggle", "")?;
        assert!(edit(&mut db, "todos", todo, "toggle", "").is_err());
        assert_eq!(snapshot(&db)?["todos"][0]["status"], "completed");
        edit(
            &mut db,
            "specialDays",
            wire["changes"]["specialDays"][0].clone(),
            "delete",
            "",
        )?;
        assert!(snapshot(&db)?["specialDays"].as_array().unwrap().is_empty());
        edit(
            &mut db,
            "dailyTasks",
            wire["changes"]["dailyTasks"][0].clone(),
            "archive",
            "",
        )?;
        assert_eq!(snapshot(&db)?["dailyTasks"][0]["isArchived"], true);
        Ok(())
    }
    #[test]
    fn invalid_response_rolls_back_ack_and_cursor() -> Result<()> {
        let mut db = database();
        save(&db, "daily_tasks", &task(1), true)?;
        let page = collect(&db, 0)?;
        let mut invalid = reply(vec![task(2)]);
        invalid["changes"]["specialDays"] = V::Null;
        assert!(apply(&mut db, &page, &invalid).is_err());
        assert_eq!(collect(&db, 0)?.body, page.body);
        assert_eq!(snapshot(&db)?["dailyTasks"].as_array().unwrap().len(), 1);
        Ok(())
    }

    #[test]
    fn repeat_check_respects_wall_time_and_preserves_creation() -> Result<()> {
        let mut db = database();
        let mut a = task(1);
        let future = now() + 86400000 * 5;
        a["updatedAt"] = json!(future);
        save(&db, "daily_tasks", &a, false)?;
        let date = "2026-12-21";
        let old = json!({"id":"uuid","taskId":"1","targetDate":date,"createdAt":7,"completedAt":8,"updatedAt":future+1,"deletedAt":null});
        save(&db, "daily_task_logs", &old, false)?;
        a["dueDate"] = json!("2026-12-25");
        let start = now();
        edit(&mut db, "dailyTasks", a, "check", date)?;
        let data = snapshot(&db)?;
        let log = &data["dailyTaskLogs"][0];
        assert_eq!(log["id"], "1:2026-12-21");
        assert_eq!(log["createdAt"], 7);
        assert!((start..=now()).contains(&log["completedAt"].as_i64().unwrap()));
        assert_eq!(log["updatedAt"], future + 2);
        assert_eq!(data["dailyTasks"][0]["updatedAt"], future + 2);
        let mut next = data["dailyTasks"][0].clone();
        next["dueDate"] = json!(date);
        edit(&mut db, "dailyTasks", next, "undo", date)?;
        let next = snapshot(&db)?["dailyTasks"][0].clone();
        assert!(edit(&mut db, "dailyTasks", next.clone(), "undo", date).is_err());
        edit(&mut db, "dailyTasks", next, "check", date)?;
        assert_eq!(snapshot(&db)?["dailyTaskLogs"][0]["createdAt"], 7);
        Ok(())
    }
    #[test]
    fn save_owns_lifecycle_fields() -> Result<()> {
        let mut db = database();
        let mut a = task(1);
        a["updatedAt"] = json!(0);
        a["deletedAt"] = json!(42);
        edit(&mut db, "dailyTasks", a, "save", "")?;
        let mut a = snapshot(&db)?["dailyTasks"][0].clone();
        let created = a["createdAt"].clone();
        assert!(created.as_i64().unwrap() > 1);
        a["createdAt"] = json!(3);
        a["deletedAt"] = json!(9);
        edit(&mut db, "dailyTasks", a, "save", "")?;
        assert_eq!(snapshot(&db)?["dailyTasks"][0]["createdAt"], created);
        Ok(())
    }
    #[test]
    fn legacy_echo_preserves_newer_local_log() -> Result<()> {
        let mut db = database();
        let mut log = json!({"id":"1:2026-12-21","taskId":"1","targetDate":"2026-12-21","createdAt":1,"completedAt":2,"updatedAt":2,"deletedAt":null});
        save(&db, "daily_task_logs", &log, true)?;
        let batch = collect(&db, 0)?;
        let mut response = reply(vec![task(1)]);
        log["id"] = json!("legacy");
        log["updatedAt"] = json!(1);
        response["changes"]["dailyTaskLogs"] = json!([log]);
        apply(&mut db, &batch, &response)?;
        assert_eq!(snapshot(&db)?["dailyTaskLogs"][0]["updatedAt"], 2);
        Ok(())
    }
    #[derive(Default)]
    struct MemoryVault(std::cell::RefCell<HashMap<String, String>>);
    impl Vault for MemoryVault {
        fn read(&self, url: &str) -> Result<Option<String>> {
            Ok(self.0.borrow().get(url).cloned())
        }
        fn write(&self, url: &str, value: Option<&str>) -> Result<()> {
            let mut values = self.0.borrow_mut();
            if let Some(key) = value {
                values.insert(url.into(), key.into());
            } else {
                values.remove(url);
            }
            Ok(())
        }
    }
    #[test]
    fn switch_disable_and_missing_credentials() -> Result<()> {
        let mut db = database();
        let vault = MemoryVault::default();
        let a = "https://a.test";
        let b = "https://b.test";
        configure_with(&mut db, " https://a.test/// ", "first", false, &vault)?;
        assert_eq!(meta(&db, "url")?, a);
        configure_with(&mut db, a, "", false, &vault)?;
        assert!(configure_with(&mut db, b, "second", false, &vault).is_err());
        assert_eq!(vault.read(a)?.as_deref(), Some("first"));
        set(&db, "holiday_day", "2026-12-25")?;
        configure_with(&mut db, b, "second", true, &vault)?;
        assert_eq!(meta(&db, "holiday_day")?, "");
        assert!(vault.read(a)?.is_none());
        assert_eq!(vault.read(b)?.as_deref(), Some("second"));
        configure_with(&mut db, "", "", false, &vault)?;
        assert!(vault.read(b)?.is_none());
        assert!(configure_with(&mut db, b, "", false, &vault).is_err());
        assert_eq!(meta(&db, "url")?, "");
        Ok(())
    }
    #[test]
    fn failed_commit_restores_secret() -> Result<()> {
        let mut db = database();
        let vault = MemoryVault::default();
        let url = "https://a.test";
        configure_with(&mut db, url, "first", false, &vault)?;
        db.execute_batch("PRAGMA foreign_keys=ON; CREATE TABLE parent(id INTEGER PRIMARY KEY); CREATE TABLE child(id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED); CREATE TRIGGER fail_commit AFTER INSERT ON app_meta WHEN NEW.key='config_epoch' BEGIN INSERT INTO child VALUES(1); END;")?;
        assert!(configure_with(&mut db, url, "changed", false, &vault).is_err());
        assert_eq!(vault.read(url)?.as_deref(), Some("first"));
        assert_eq!(epoch(&db)?, 1);
        Ok(())
    }
    #[test]
    fn probe_headers_and_daily_attempt() -> Result<()> {
        let url = endpoint("http://[::1]:8080/")?;
        let client = reqwest::Client::new();
        for path in ["/health", "/api/v1/dashboard/today"] {
            let req = probe_request(&client, &url, path, "demo").build()?;
            assert_eq!(
                req.headers().contains_key("authorization"),
                path != "/health"
            );
        }
        let db = database();
        assert!(begin_holidays(&db, 0, "2026-12-25")?);
        assert!(sync_message(Err(anyhow::anyhow!("offline"))).starts_with("同步完成"));
        assert!(!begin_holidays(&db, 0, "2026-12-25")?);
        assert!(begin_holidays(&db, 0, "2026-12-26")?);
        assert!(begin_holidays(&db, 1, "2026-12-27").is_err());
        Ok(())
    }
    #[test]
    fn legacy_server_echo_aborts_sync_and_preserves_local_repeat_rule() -> Result<()> {
        let mut db = database();
        let mut weekly = task(1);
        weekly["repeatType"] = json!("weekly");
        weekly["repeatWeekdays"] = json!([1, 3, 5]);
        weekly["repeatMonthDay"] = V::Null;
        save(&db, "daily_tasks", &weekly, true)?;

        let page = collect(&db, 0)?;
        // 模拟旧服务端回显：无 schemaVersion 且不含 repeatType / repeatWeekdays / repeatMonthDay
        let legacy_reply = json!({
            "cursor": 8,
            "serverTime": 123,
            "changes": {
                "dailyTasks": [{
                    "id": "1",
                    "title": "阅读",
                    "notes": "",
                    "dueDate": "2026-12-21",
                    "reminderTime": null,
                    "reminders": [{"triggerType": "on_time", "offsetValue": 0}],
                    "isArchived": false,
                    "sortOrder": 0,
                    "createdAt": 1,
                    "updatedAt": 2,
                    "deletedAt": null
                }],
                "dailyTaskLogs": [],
                "todos": [],
                "specialDays": []
            }
        });
        let err = apply(&mut db, &page, &legacy_reply).unwrap_err();
        assert!(err.to_string().contains(SYNC_MISMATCH_PREFIX));
        // 必须停止同步：本地重复规则完好、is_dirty 仍为 1、cursor 未推进
        let stored = rows(&db, "daily_tasks", "id=?1", "1")?.pop().unwrap();
        assert_eq!(stored["repeatType"], json!("weekly"));
        assert_eq!(stored["repeatWeekdays"], json!([1, 3, 5]));
        assert!(stored["repeatMonthDay"].is_null());
        let dirty: i64 = db.query_row("SELECT is_dirty FROM daily_tasks WHERE id='1'", [], |r| r.get(0))?;
        assert_eq!(dirty, 1);
        assert_eq!(meta(&db, "cursor")?, "");

        // 模拟新版服务端返回更新的 repeatType（workday），正常覆盖生效
        let mut newer_remote = task(1);
        newer_remote["repeatType"] = json!("workday");
        newer_remote["repeatWeekdays"] = json!([]);
        newer_remote["updatedAt"] = json!(10);
        let page2 = collect(&db, 0)?;
        apply(&mut db, &page2, &reply(vec![newer_remote]))?;
        let updated = rows(&db, "daily_tasks", "id=?1", "1")?.pop().unwrap();
        assert_eq!(updated["repeatType"], json!("workday"));
        assert_eq!(updated["repeatWeekdays"], json!([]));
        assert_eq!(meta(&db, "cursor")?, "8");
        Ok(())
    }
}
