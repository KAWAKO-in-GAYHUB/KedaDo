use crate::toast::Item;
use crate::{db::*, Store};
use anyhow::Result;
use chrono::{Duration, Local};
use rusqlite::{params, Connection};
use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

const GRACE: i64 = 30 * 60 * 1000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reminder {
    id: String,
    trigger_at: i64,
    #[serde(flatten)]
    item: Item,
}

pub fn migrate(db: &Connection) -> Result<()> {
    for column in ["fired_at", "expired_at"] {
        let exists: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('scheduled_reminders') WHERE name=?)",
            [column],
            |row| row.get(0),
        )?;
        if !exists {
            db.execute_batch(&format!(
                "ALTER TABLE scheduled_reminders ADD COLUMN {column} INTEGER"
            ))?;
        }
    }
    Ok(())
}

// Fired rows are receipts. Never replace them when a refresh reintroduces the same occurrence.
fn materialize(db: &mut Connection, events: &[Reminder], at: i64) -> Result<()> {
    let tx = db.transaction()?;
    tx.execute("DELETE FROM scheduled_reminders WHERE id GLOB 'snooze:*' AND fired_at IS NULL AND expired_at IS NULL AND
 CASE json_extract(payload_json,'$.kind')
 WHEN 'todos' THEN NOT EXISTS (SELECT 1 FROM todos WHERE id=entity_id AND deleted_at IS NULL AND status='pending')
 WHEN 'dailyTasks' THEN NOT EXISTS (SELECT 1 FROM daily_tasks WHERE id=entity_id AND deleted_at IS NULL AND is_archived=0 AND due_date<=json_extract(payload_json,'$.targetDate'))
 WHEN 'specialDays' THEN NOT EXISTS (SELECT 1 FROM special_days WHERE id=entity_id AND deleted_at IS NULL)
 ELSE 0 END",[])?;
    tx.execute("DELETE FROM scheduled_reminders WHERE (fired_at IS NULL AND expired_at IS NULL AND id NOT GLOB 'snooze:*') OR ((fired_at IS NOT NULL OR expired_at IS NOT NULL) AND trigger_at<?)",[at-15*86400000])?;
    {
        let mut stmt=tx.prepare("INSERT OR IGNORE INTO scheduled_reminders(id,entity_id,trigger_at,payload_json) VALUES(?,?,?,?)")?;
        for r in events {
            stmt.execute(params![
                r.id,
                r.item.source_id,
                r.trigger_at,
                serde_json::to_string(&r.item)?
            ])?;
        }
    }
    tx.commit()?;
    Ok(())
}
// Every click gets new occurrence IDs, separate from the replaceable 14-day plan.
#[cfg(any(target_os = "windows", test))]
pub fn snooze(db: &mut Connection, items: &[Item], at: i64) -> Result<()> {
    let tx = db.transaction()?;
    for item in items {
        tx.execute(
            "INSERT INTO scheduled_reminders(id,entity_id,trigger_at,payload_json)
 VALUES('snooze:' || hex(randomblob(16)),?,?,?)",
            params![
                item.source_id,
                at + 15 * 60000,
                serde_json::to_string(item)?
            ],
        )?;
    }
    tx.commit()?;
    Ok(())
}
pub fn pause_until(db: &Connection) -> Result<i64> {
    Ok(meta(db, "pause_until")?.parse().unwrap_or(0))
}
fn due(db: &Connection, at: i64) -> Result<Vec<(String, Item)>> {
    db.execute("UPDATE scheduled_reminders SET expired_at=? WHERE fired_at IS NULL AND expired_at IS NULL AND trigger_at<?",params![at,at-GRACE])?;
    if pause_until(db)? > at || meta(db, "dnd")? == "1" {
        return Ok(vec![]);
    }
    let mut q = db.prepare(
        "SELECT id,payload_json FROM scheduled_reminders
 WHERE fired_at IS NULL AND expired_at IS NULL AND trigger_at<=? ORDER BY trigger_at,id",
    )?;
    let mut rows = q.query([at])?;
    let mut batch = Vec::new();
    while let Some(row) = rows.next()? {
        let mut item: Item = serde_json::from_str(&row.get::<_, String>(1)?)?;
        let id: String = row.get(0)?;
        // Legacy scheduled IDs already encoded [sourceType, sourceId, eventDate, triggerAt].
        if item.kind.is_none() {
            if let Ok((source, id, date, _)) =
                serde_json::from_str::<(String, String, String, i64)>(&id)
            {
                use crate::toast::Kind;
                item.kind = match source.as_str() {
                    "daily_task" => Some(Kind::DailyTasks),
                    "todo" => Some(Kind::Todos),
                    "special_day_countdown" | "special_day_cumulative" => Some(Kind::SpecialDays),
                    _ => None,
                };
                item.source_id = id;
                item.target_date = date;
            }
        }
        batch.push((id, item));
    }
    Ok(batch)
}
fn scan(store: &Store, at: i64, send: impl FnOnce(&[Item]) -> Result<()>) -> Result<()> {
    let batch = due(&*store.lock()?, at)?;
    if batch.is_empty() {
        return Ok(());
    }
    let (ids, items): (Vec<_>, Vec<_>) = batch.into_iter().unzip();
    // The scheduler is single-threaded. Neither a DB guard nor a statement crosses this call.
    send(&items)?;
    let mut db = store.lock()?;
    let tx = db.transaction()?;
    for id in ids {
        tx.execute("UPDATE scheduled_reminders SET fired_at=? WHERE id=? AND fired_at IS NULL AND expired_at IS NULL AND trigger_at<=?",params![at,id,at])?;
    }
    tx.commit()?;
    Ok(())
}
fn body(items: &[String]) -> String {
    let mut text = items
        .iter()
        .take(5)
        .cloned()
        .collect::<Vec<_>>()
        .join(" · ");
    if items.len() > 5 {
        text.push_str(&format!("…等共 {} 条", items.len()));
    }
    text
}
#[cfg(target_os = "macos")]
mod macos_notify {
    use anyhow::Result;
    use block2::RcBlock;
    use objc2::{
        define_class, msg_send,
        rc::Retained,
        runtime::{Bool, NSObject, ProtocolObject},
        ClassType,
    };
    use objc2_foundation::{NSBundle, NSError, NSObjectProtocol, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotification,
        UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationSound,
        UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Once;

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "KedaDoNotificationDelegate"]
        struct NotificationDelegate;

        unsafe impl NSObjectProtocol for NotificationDelegate {}

        unsafe impl UNUserNotificationCenterDelegate for NotificationDelegate {
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(
                &self,
                _center: &UNUserNotificationCenter,
                _notification: &UNNotification,
                completion_handler: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
            ) {
                let options = UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::List
                    | UNNotificationPresentationOptions::Sound;
                completion_handler.call((options,));
            }
        }
    );

    static INIT: Once = Once::new();
    static SEQ: AtomicU64 = AtomicU64::new(1);

    fn has_bundle_id() -> bool {
        NSBundle::mainBundle()
            .bundleIdentifier()
            .is_some_and(|id| !id.to_string().is_empty())
    }

    pub fn ensure_registered() -> bool {
        if !has_bundle_id() {
            return false;
        }
        INIT.call_once(|| {
            let center = UNUserNotificationCenter::currentNotificationCenter();
            let delegate: Retained<NotificationDelegate> =
                unsafe { msg_send![NotificationDelegate::class(), new] };
            center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
            // Keep process-lifetime delegate alive for UNUserNotificationCenter's weak delegate ref.
            std::mem::forget(delegate);
            let options = UNAuthorizationOptions::Alert
                | UNAuthorizationOptions::Sound
                | UNAuthorizationOptions::Badge;
            let block = RcBlock::new(|_granted: Bool, _err: *mut NSError| {});
            center.requestAuthorizationWithOptions_completionHandler(options, &block);
        });
        true
    }

    pub fn show(title: &str, body: &str) -> Result<()> {
        anyhow::ensure!(ensure_registered(), "当前进程不在 .app bundle 中");
        let center = UNUserNotificationCenter::currentNotificationCenter();
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        content.setBody(&NSString::from_str(body));
        let sound = UNNotificationSound::defaultSound();
        content.setSound(Some(&sound));
        let id = format!(
            "kedado-{}-{}",
            crate::db::now(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        );
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &NSString::from_str(&id),
            &content,
            None,
        );
        let completion = RcBlock::new(|err: *mut NSError| {
            if !err.is_null() {
                let desc = unsafe { (&*err).localizedDescription() };
                eprintln!("macOS 原生通知投递失败: {desc}");
            }
        });
        center.addNotificationRequest_withCompletionHandler(&request, Some(&completion));
        Ok(())
    }
}

pub fn notify(app: &AppHandle, items: &[Item]) -> Result<()> {
    let title = if items.len() == 1 {
        "刻答清单".into()
    } else {
        format!("刻答清单 · {} 条提醒", items.len())
    };
    let body = body(&items.iter().map(|i| i.title.clone()).collect::<Vec<_>>());
    #[cfg(target_os = "windows")]
    match crate::toast::show(app, &title, &body, items) {
        Ok(()) => return Ok(()),
        Err(e) => eprintln!("WinRT 交互通知发送失败，降级为普通通知: {e}"),
    }
    #[cfg(target_os = "macos")]
    match macos_notify::show(&title, &body) {
        Ok(()) => return Ok(()),
        Err(e) => eprintln!("macOS 原生通知发送失败，降级为普通通知: {e}"),
    }
    plain_notification(app, &title, &body)
}
pub fn plain_notification(app: &AppHandle, title: &str, body: &str) -> Result<()> {
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()?;
    Ok(())
}
pub(crate) fn logical_date(now: chrono::NaiveDateTime, hour: u32) -> chrono::NaiveDate {
    (now - Duration::hours(hour.into())).date()
}
fn business_day(hour: u32) -> String {
    logical_date(Local::now().naive_local(), hour).to_string()
}
fn expire_pause(db: &Connection, at: i64) -> Result<bool> {
    let until = pause_until(db)?;
    if until <= 0 || until > at {
        return Ok(false);
    }
    set(db, "pause_until", "0")?;
    Ok(true)
}
fn tick(app: &AppHandle, last: &mut String) -> Result<()> {
    let store = app.state::<Store>();
    let at = now();
    let (day, expired) = {
        let db = store.lock()?;
        (
            business_day(meta(&db, "hour")?.parse().unwrap_or(0)),
            expire_pause(&db, at)?,
        )
    };
    if expired {
        app.emit_to("main", "kedado://preferences", ())?;
    }
    if day != *last {
        app.emit("kedado://day-rollover", &day)?;
        *last = day;
    }
    scan(&store, at, |items| notify(app, items))
}
pub fn start(app: AppHandle) {
    #[cfg(target_os = "macos")]
    macos_notify::ensure_registered();
    std::thread::spawn(move || {
        let mut last = String::new();
        loop {
            if let Err(e) = tick(&app, &mut last) {
                eprintln!("提醒调度失败: {e}");
            }
            if let Err(e) = crate::desktop::refresh_pause(&app) {
                eprintln!("{e}");
            }
            std::thread::sleep(std::time::Duration::from_secs(15));
        }
    });
}
#[tauri::command]
pub fn sync_reminders(
    app: AppHandle,
    state: tauri::State<Store>,
    events: Vec<Reminder>,
    summary: String,
    revision: u64,
) -> crate::Response<bool> {
    state
        .lock()
        .and_then(|mut db| {
            if crate::db::revision(&db)? != revision {
                return Ok(false);
            }
            materialize(&mut db, &events, now())?;
            drop(db);
            if let Some(tray) = app.tray_by_id("kedado") {
                tray.set_tooltip(Some(summary))?;
            }
            Ok(true)
        })
        .map_err(crate::error)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn event(id: &str, trigger_at: i64) -> Reminder {
        Reminder {
            id: id.into(),
            trigger_at,
            item: Item {
                source_id: "t".into(),
                title: id.into(),
                kind: Some(crate::toast::Kind::Todos),
                target_date: "2026-12-25".into(),
                source_due_date: None,
            },
        }
    }

    fn setup() -> Result<Store> {
        let db = Connection::open_in_memory()?;
        init(&db)?;
        init(&db)?;
        Ok(Store {
            db: std::sync::Mutex::new(db),
            busy: Default::default(),
        })
    }
    #[test]
    fn unlocked_delivery_only_marks_snapshot_and_dedupes() -> Result<()> {
        let store = setup()?;
        let events = [event("a", 10), event("a", 10), event("b", 30)];
        materialize(&mut *store.lock()?, &events, 0)?;
        scan(&store, 10, |items| {
            assert_eq!(
                items
                    .iter()
                    .map(|item| item.title.as_str())
                    .collect::<Vec<_>>(),
                ["a"]
            );
            let mut db = store.db.try_lock().expect("send must not hold the store");
            assert!(db.is_autocommit());
            materialize(&mut db, &[event("a", 10), event("new", 9)], 10)?;
            Ok(())
        })?;
        scan(&store, 11, |items| {
            assert_eq!(
                items
                    .iter()
                    .map(|item| item.title.as_str())
                    .collect::<Vec<_>>(),
                ["new"]
            );
            Ok(())
        })?;
        materialize(&mut *store.lock()?, &events[..1], 11)?;
        scan(&store, 40, |_| panic!("duplicate or cancelled"))?;
        assert_eq!(
            store.lock()?.query_row(
                "SELECT fired_at FROM scheduled_reminders WHERE id='a'",
                [],
                |r| r.get::<_, i64>(0)
            )?,
            10
        );
        assert_eq!(revision(&*store.lock()?)?, 0);
        Ok(())
    }
    #[test]
    fn pause_grace_expiry_and_retry() -> Result<()> {
        let store = setup()?;
        let at = GRACE * 2;
        materialize(
            &mut *store.lock()?,
            &[
                event("expired", at - GRACE - 1),
                event("boundary", at - GRACE),
                event("now", at),
                event("future", at + 1),
            ],
            at,
        )?;
        set(&*store.lock()?, "pause_until", &(at + 1).to_string())?;
        scan(&store, at, |_| panic!("paused"))?;
        {
            let db = store.lock()?;
            assert_eq!(
                db.query_row(
                    "SELECT count(*) FROM scheduled_reminders WHERE expired_at IS NOT NULL",
                    [],
                    |r| r.get::<_, i64>(0)
                )?,
                1
            );
            assert!(!expire_pause(&db, at)?);
            assert!(expire_pause(&db, at + 1)?);
            assert!(!expire_pause(&db, at + 2)?);
            set(&db, "dnd", "1")?;
        }
        scan(&store, at, |_| panic!("dnd"))?;
        set(&*store.lock()?, "dnd", "0")?;
        assert!(scan(&store, at, |_| anyhow::bail!("failed")).is_err());
        scan(&store, at, |items| {
            assert_eq!(
                items
                    .iter()
                    .map(|item| item.title.as_str())
                    .collect::<Vec<_>>(),
                ["boundary", "now"]
            );
            Ok(())
        })?;
        scan(&store, at + 1, |items| {
            assert_eq!(
                items
                    .iter()
                    .map(|item| item.title.as_str())
                    .collect::<Vec<_>>(),
                ["future"]
            );
            Ok(())
        })?;
        Ok(())
    }
    #[test]
    fn summary_reports_full_count() {
        let items = (1..=7).map(|i| i.to_string()).collect::<Vec<_>>();
        assert_eq!(body(&items), "1 · 2 · 3 · 4 · 5…等共 7 条");
        assert_eq!(body(&items[..5]), "1 · 2 · 3 · 4 · 5");
    }

    #[test]
    fn snooze_survives_rebuild_and_obeys_pause_and_dnd() -> Result<()> {
        let store = setup()?;
        let at = 1_900_000_000_000;
        let alarm = event("task", at);
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../test/sync.json"))?;
        save(
            &*store.lock()?,
            "todos",
            &fixture["changes"]["todos"][0],
            false,
        )?;
        let next = at + 900000;
        {
            let mut db = store.lock()?;
            materialize(&mut db, std::slice::from_ref(&alarm), at)?;
            let (_, item) = due(&db, at)?.pop().unwrap();
            assert_eq!(item.target_date, "2026-12-25");
            assert_eq!(item.kind, Some(crate::toast::Kind::Todos));
            assert_eq!(item.source_id, "t");
            snooze(&mut db, &[item.clone(), item], at)?;
            materialize(&mut db, &[], at + 1)?;
            assert_eq!(
                db.query_row(
                    "SELECT count(DISTINCT id) FROM scheduled_reminders WHERE id GLOB 'snooze:*'",
                    [],
                    |r| r.get::<_, i64>(0)
                )?,
                2
            );
            assert!(due(&db, next - 1)?.is_empty());
            set(&db, "dnd", "1")?;
            assert!(due(&db, next)?.is_empty());
            set(&db, "dnd", "0")?;
            set(&db, "pause_until", &(next + 1).to_string())?;
            assert!(due(&db, next)?.is_empty());
        }
        scan(&store, next + 1, |items| {
            assert_eq!(items.len(), 2);
            assert_eq!(items[0].title, "task");
            Ok(())
        })?;
        scan(&store, next + 2, |_| panic!("snooze fired twice"))?;
        Ok(())
    }

    #[test]
    fn payload_roundtrip_and_legacy_recovery() -> Result<()> {
        let store = setup()?;
        let mut db = store.lock()?;
        let event: Reminder = serde_json::from_value(serde_json::json!({
        "id":"d1","kind":"dailyTasks","sourceId":"读书<&>","targetDate":"2026-12-25","sourceDueDate":"2026-12-23","triggerAt":100,"title":"阅读"
        }))?;
        materialize(&mut db, &[event], 0)?;
        let stored: serde_json::Value = db.query_row(
            "SELECT payload_json FROM scheduled_reminders WHERE id='d1'",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(stored["kind"], "dailyTasks");
        assert_eq!(stored["targetDate"], "2026-12-25");
        assert_eq!(stored["sourceDueDate"], "2026-12-23");
        assert_eq!(stored["sourceId"], "读书<&>");
        let legacy_id = serde_json::json!(["todo", "legacy", "2026-12-26", 101]);
        db.execute("INSERT INTO scheduled_reminders (id,entity_id,trigger_at,payload_json) VALUES(?,?,?,?)",params![legacy_id,"legacy",101,serde_json::json!({"title":"原有提醒"})])?;
        let batch = due(&db, 101)?;
        assert_eq!(batch.len(), 2);
        assert_eq!(batch[1].1.kind, Some(crate::toast::Kind::Todos));
        assert_eq!(batch[1].1.source_id, "legacy");
        assert_eq!(batch[1].1.target_date, "2026-12-26");
        Ok(())
    }

    #[test]
    fn remove_resolved_snoozes() -> Result<()> {
        let store = setup()?;
        let mut db = store.lock()?;
        let wire: serde_json::Value = serde_json::from_str(include_str!("../../test/sync.json"))?;
        let mut items = vec![];
        for (table, kind, key) in [
            ("daily_tasks", crate::toast::Kind::DailyTasks, "dailyTasks"),
            ("todos", crate::toast::Kind::Todos, "todos"),
            (
                "special_days",
                crate::toast::Kind::SpecialDays,
                "specialDays",
            ),
        ] {
            let v = &wire["changes"][key][0];
            save(&db, table, v, false)?;
            let mut item = event(key, 0).item;
            item.kind = Some(kind);
            item.source_id = v["id"].as_str().unwrap().into();
            items.push(item);
        }
        snooze(&mut db, &items, 0)?;
        materialize(&mut db, &[], 1)?;
        assert_eq!(due(&db, 900000)?.len(), 3);
        db.execute_batch("UPDATE todos SET status='completed';UPDATE daily_tasks SET is_archived=1;UPDATE special_days SET deleted_at=2;")?;
        materialize(&mut db, &[], 2)?;
        assert!(due(&db, 900000)?.is_empty());
        Ok(())
    }
}
