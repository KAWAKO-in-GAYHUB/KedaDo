use crate::{db, error, reminders, Response, Store};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
#[cfg(not(target_os = "macos"))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, PhysicalPosition, State,
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};

#[cfg(target_os = "macos")]
const DEFAULT_KEY: &str = "Super+Alt+K";
#[cfg(not(target_os = "macos"))]
const DEFAULT_KEY: &str = "Ctrl+Alt+K";
struct Controls {
    pause: MenuItem<tauri::Wry>,
    autostart: CheckMenuItem<tauri::Wry>,
}
pub fn show_main(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}
pub fn should_reveal(args: &[String]) -> bool {
    !args.iter().any(|arg| arg == "--autostart")
}
fn consume_reveal_after_update(db: &rusqlite::Connection) -> Result<bool> {
    if db::meta(db, "reveal_after_update")? == "1" {
        db::set(db, "reveal_after_update", "0")?;
        return Ok(true);
    }
    Ok(false)
}
fn should_show_on_startup(args: &[String], silent: bool, reveal_after_update: bool) -> bool {
    reveal_after_update || should_reveal(args) || !silent
}
fn contains_cursor(x: i32, y: i32, width: u32, height: u32, p: PhysicalPosition<f64>) -> bool {
    p.x >= x as f64
        && p.y >= y as f64
        && p.x < x as f64 + width as f64
        && p.y < y as f64 + height as f64
}
pub fn quick(app: &AppHandle) -> Result<()> {
    let win = app
        .get_webview_window("quick-add")
        .context("找不到快速录入窗口")?;
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|p| {
            app.available_monitors().ok()?.into_iter().find(|m| {
                let pos = m.position();
                let s = m.size();
                contains_cursor(pos.x, pos.y, s.width, s.height, p)
            })
        })
        .or_else(|| {
            app.get_webview_window("main")
                .and_then(|w| w.current_monitor().ok().flatten())
        });
    if let Some(m) = monitor {
        let pos = m.position();
        let size = m.size();
        let actual = win.outer_size()?;
        win.set_position(PhysicalPosition::new(
            pos.x
                + (size.width as i32
                    - (actual.width as f64 * m.scale_factor() / win.scale_factor()?).round()
                        as i32)
                    / 2,
            pos.y + size.height as i32 / 5,
        ))?;
    }
    win.show()?;
    win.set_focus()?;
    win.emit("kedado://quick-focus", ())?;
    Ok(())
}
fn preference(app: &AppHandle, key: &str) -> Result<String> {
    let state = app.state::<Store>();
    let db = state.lock()?;
    db::meta(&db, key)
}
fn hotkey(db: &rusqlite::Connection) -> Result<String> {
    let key = db::meta(db, "hotkey")?;
    Ok(if key.is_empty() {
        DEFAULT_KEY.into()
    } else {
        key
    })
}
fn parse_key(raw: &str) -> Result<Shortcut> {
    let key: Shortcut = raw
        .trim()
        .parse()
        .map_err(|_| anyhow::anyhow!("快捷键格式不正确，例如 Ctrl+Alt+K"))?;
    let mods = key.mods;
    let code = key.key;
    ensure!(!mods.is_empty(), "请同时指定修饰键和按键，例如 Ctrl+Alt+K");
    let typing = mods == Modifiers::SHIFT
        && !matches!(
            code,
            Code::F1
                | Code::F2
                | Code::F3
                | Code::F4
                | Code::F5
                | Code::F6
                | Code::F7
                | Code::F8
                | Code::F9
                | Code::F10
                | Code::F11
                | Code::F12
        );
    let edit = mods == Modifiers::CONTROL
        && matches!(
            code,
            Code::KeyC
                | Code::KeyV
                | Code::KeyX
                | Code::KeyA
                | Code::KeyZ
                | Code::KeyY
                | Code::KeyS
                | Code::KeyW
                | Code::KeyF
                | Code::KeyP
                | Code::KeyN
                | Code::KeyO
                | Code::Tab
                | Code::Space
                | Code::Escape
        );
    let system = mods.contains(Modifiers::ALT)
        && matches!(code, Code::F4 | Code::Tab | Code::Space | Code::Escape)
        || mods == Modifiers::SUPER
            && matches!(
                code,
                Code::KeyL
                    | Code::KeyD
                    | Code::KeyR
                    | Code::KeyQ
                    | Code::KeyW
                    | Code::KeyH
                    | Code::KeyM
                    | Code::KeyC
                    | Code::KeyV
                    | Code::KeyX
                    | Code::KeyA
                    | Code::KeyZ
                    | Code::KeyS
                    | Code::KeyF
                    | Code::KeyP
                    | Code::KeyN
                    | Code::KeyO
                    | Code::Tab
                    | Code::Space
            )
        || mods == (Modifiers::CONTROL | Modifiers::SHIFT)
            && matches!(code, Code::Escape | Code::KeyZ | Code::Space)
        || mods == (Modifiers::CONTROL | Modifiers::ALT) && code == Code::Delete;
    ensure!(
        !typing && !edit && !system,
        "该组合会干扰输入、编辑或系统操作，请换用其他快捷键"
    );
    Ok(key)
}
fn stored_key(db: &rusqlite::Connection) -> Result<Option<Shortcut>> {
    Ok(parse_key(&hotkey(db)?).ok())
}
fn register_key(app: &AppHandle, raw: &str) -> Result<()> {
    let text = raw.trim();
    let key = parse_key(text)?;
    let store = app.state::<Store>();
    let manager = app.global_shortcut();
    let old = stored_key(&*store.lock()?)?.filter(|k| manager.is_registered(*k));
    if old == Some(key) {
        return Ok(());
    }
    manager
        .register(key)
        .context("快捷键注册失败，可能已被其他程序占用，请换一个组合")?;
    let result = (|| -> Result<()> {
        if let Some(previous) = old {
            manager.unregister(previous)?;
        }
        db::set(&*store.lock()?, "hotkey", text)
    })();
    if result.is_err() {
        let _ = manager.unregister(key);
        if let Some(previous) = old.filter(|k| !manager.is_registered(*k)) {
            let _ = manager.register(previous);
        }
    }
    result
}
fn pause_text(until: i64, at: i64) -> String {
    if until > at {
        format!("取消暂停提醒（剩余 {} 分钟）", (until - at + 59999) / 60000)
    } else {
        "暂停提醒 1 小时".into()
    }
}
pub fn refresh_pause(app: &AppHandle) -> Result<()> {
    let until = reminders::pause_until(&*app.state::<Store>().lock()?)?;
    app.state::<Controls>()
        .pause
        .set_text(pause_text(until, db::now()))?;
    Ok(())
}
fn save_option(db: &rusqlite::Connection, key: &str, enabled: bool, at: i64) -> Result<()> {
    match key {
        "pause" => db::set(
            db,
            "pause_until",
            &if enabled { at + 3600000 } else { 0 }.to_string(),
        ),
        "silent" | "exit_on_close" | "dnd" => db::set(db, key, if enabled { "1" } else { "0" }),
        _ => anyhow::bail!("未知桌面设置"),
    }
}
fn perform(app: &AppHandle, action: &str, value: &str) -> Result<()> {
    let enabled = value == "1";
    match action {
        "hotkey" => register_key(app, value)?,
        "autostart" => {
            let manager = app.autolaunch();
            let result = if enabled {
                manager.enable()
            } else {
                manager.disable()
            };
            app.state::<Controls>()
                .autostart
                .set_checked(manager.is_enabled()?)?;
            result?;
        }
        "reveal" => {
            show_main(app);
            return Ok(());
        }
        "test" => return reminders::notify(app, &["这是一条测试提醒".into()]),
        "ready" => {
            crate::lifecycle::ready(app, true);
            return Ok(());
        }
        "close_done" | "close_deferred" => {
            crate::lifecycle::reply(app, value.parse()?, action == "close_deferred");
            return Ok(());
        }
        "tray_sync_error" => {
            if let Some(win) = app.get_webview_window("main") {
                if !win.is_visible()? || win.is_minimized()? {
                    show_main(app);
                }
            }
            return Ok(());
        }
        _ => {
            save_option(&*app.state::<Store>().lock()?, action, enabled, db::now())?;
            refresh_pause(app)?;
        }
    }
    app.emit_to("main", "kedado://preferences", ())?;
    Ok(())
}
#[tauri::command]
pub fn desktop_action(app: AppHandle, action: String, value: String) -> Response<()> {
    perform(&app, &action, &value).map_err(error)
}
#[tauri::command]
pub fn desktop_state(app: AppHandle) -> Response<Value> {
    (||->Result<Value>{
 let key=hotkey(&*app.state::<Store>().lock()?)?;
 let registered=parse_key(&key).is_ok_and(|k|app.global_shortcut().is_registered(k));
 Ok(json!({"hotkey":key,"registered":registered,"autostart":app.autolaunch().is_enabled()?,
 "silent":preference(&app,"silent")?!="0","exit_on_close":preference(&app,"exit_on_close")?=="1",
 "dnd":preference(&app,"dnd")?=="1","pause":reminders::pause_until(&*app.state::<Store>().lock()?)?}))
 })().map_err(error)
}
#[tauri::command]
pub fn quick_preferences(state: State<Store>) -> Response<Value> {
    state.lock().and_then(|db|Ok(json!({"hour":db::meta(&db,"hour")?.parse::<u8>().unwrap_or_default(),"theme":db::meta(&db,"theme")?}))).map_err(error)
}
fn validate_quick(kind: &str, v: &Value) -> Result<()> {
    ensure!(
        v["updatedAt"] == 0 && v["id"].as_str().is_some_and(|id| id.len() == 36),
        "仅允许创建新条目"
    );
    let title = v["title"].as_str().unwrap_or_default();
    ensure!(
        !title.trim().is_empty() && title.encode_utf16().count() <= 200,
        "标题需要 1 至 200 个字符"
    );
    let choice =
        |field: &str, allowed: &[&str]| v[field].as_str().is_some_and(|s| allowed.contains(&s));
    let time = |field: &str| {
        v[field]
            .as_str()
            .is_some_and(|s| s.len() == 5 && chrono::NaiveTime::parse_from_str(s, "%H:%M").is_ok())
    };
    match kind {
        "todos" | "dailyTasks" => {
            if kind == "dailyTasks" || !v["dueDate"].is_null() {
                let date = v["dueDate"].as_str().unwrap_or_default();
                ensure!(
                    date.len() == 10 && chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").is_ok(),
                    "无效日期"
                );
            }
            if kind == "todos" {
                ensure!(
                    choice("priority", &["none", "low", "medium", "high"])
                        && choice("status", &["pending", "completed"]),
                    "无效优先级或完成状态"
                );
                ensure!(v["dueTime"].is_null() || time("dueTime"), "无效截止时间");
            } else {
                ensure!(
                    v["reminderTime"].is_null() || time("reminderTime"),
                    "无效提醒时间"
                );
            }
        }
        "specialDays" => {
            ensure!(
                choice("calendarType", &["solar", "lunar"])
                    && choice("type", &["anniversary", "birthday"])
                    && choice("leapMonthPolicy", &["leap_then_normal", "normal_only"]),
                "无效纪念日类型"
            );
            let year = if v["originYear"].is_null() {
                2024
            } else {
                v["originYear"].as_i64().context("无效年份")?
            };
            let month = v["originMonth"].as_u64().unwrap_or_default();
            let day = v["originDay"].as_u64().unwrap_or_default();
            ensure!(
                (1900..=2100).contains(&year)
                    && (1..=12).contains(&month)
                    && (1..=31).contains(&day),
                "无效纪念日日期"
            );
            if v["calendarType"] == "solar" {
                ensure!(
                    v["isLeapMonth"] == false
                        && chrono::NaiveDate::from_ymd_opt(year as i32, month as u32, day as u32)
                            .is_some(),
                    "无效公历日期"
                );
            } else {
                ensure!(day <= 30, "无效农历日期");
            }
            ensure!(time("defaultReminderTime"), "无效提醒时间");
        }
        _ => anyhow::bail!("不支持的快速录入类型"),
    }
    for field in ["reminders", "countdownReminders", "cumulativeReminders"] {
        if let Some(rules) = v[field].as_array() {
            for r in rules {
                let offset = r["offsetValue"].as_u64().context("提醒提前量无效")?;
                ensure!(
                    match r["triggerType"].as_str() {
                        Some("on_time") => offset == 0,
                        Some("before_minutes" | "before_hours") => (1..=36500).contains(&offset),
                        Some("before_days") =>
                            kind != "dailyTasks" && (1..=36500).contains(&offset),
                        _ => false,
                    },
                    "无效提醒规则"
                );
            }
        }
    }
    Ok(())
}
#[tauri::command]
pub fn quick_create(
    app: AppHandle,
    state: State<Store>,
    kind: String,
    item: Value,
) -> Response<()> {
    state
        .lock()
        .and_then(|mut db| {
            validate_quick(&kind, &item)?;
            db::edit(&mut db, &kind, item, "save", "")
        })
        .map_err(error)?;
    let _ = app.emit("kedado://data-changed", ());
    Ok(())
}
fn menu_action(app: &AppHandle, id: &str) -> Result<()> {
    match id {
        "open" => show_main(app),
        "widget" => crate::widget::command(app, "toggle", "")?,
        "reset_widget" => crate::widget::command(app, "reset", "")?,
        "quick" => quick(app)?,
        "sync" => app.emit_to("main", "kedado://sync", ())?,
        "pause" => {
            let paused = reminders::pause_until(&*app.state::<Store>().lock()?)? > db::now();
            perform(app, "pause", if paused { "0" } else { "1" })?;
        }
        "auto" => perform(
            app,
            "autostart",
            if app.autolaunch().is_enabled()? {
                "0"
            } else {
                "1"
            },
        )?,
        "exit" => crate::lifecycle::request(app, true),
        _ => {}
    }
    Ok(())
}
pub fn setup(app: &AppHandle) -> Result<()> {
    let open = MenuItem::with_id(app, "open", "打开主工作台", true, None::<&str>)?;
    let add = MenuItem::with_id(app, "quick", "快速录入", true, None::<&str>)?;
    let sync = MenuItem::with_id(app, "sync", "立即同步", true, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "暂停提醒 1 小时", true, None::<&str>)?;
    let autostart = CheckMenuItem::with_id(
        app,
        "auto",
        "开机自启",
        true,
        app.autolaunch().is_enabled().unwrap_or(false),
        None::<&str>,
    )?;
    let exit = MenuItem::with_id(app, "exit", "退出", true, None::<&str>)?;
    let widget = MenuItem::with_id(app, "widget", "显示 / 隐藏桌面微件", true, None::<&str>)?;
    let reset = MenuItem::with_id(app, "reset_widget", "重置微件位置", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &open, &add, &sync, &widget, &reset, &pause, &autostart, &exit,
        ],
    )?;
    app.manage(Controls { pause, autostart });
    TrayIconBuilder::with_id("kedado")
        .icon(app.default_window_icon().context("没有托盘图标")?.clone())
        .tooltip("刻答清单")
        .menu(&menu)
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| {
            if let Err(e) = menu_action(app, event.id.as_ref()) {
                show_main(app);
                let _ = app.emit_to("main", "kedado://error", e.to_string());
            }
        })
        .on_tray_icon_event(|tray, event| {
            #[cfg(not(target_os = "macos"))]
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(win) = app.get_webview_window("main") {
                    if win.is_visible().unwrap_or(false) && !win.is_minimized().unwrap_or(false) {
                        let _ = win.hide();
                    } else {
                        show_main(app)
                    }
                }
            }
            #[cfg(target_os = "macos")]
            let _ = (tray, event);
        })
        .build(app)?;
    let key = hotkey(&*app.state::<Store>().lock()?)?;
    if let Err(e) = register_key(app, &key) {
        eprintln!("{e}");
    }
    // WebView2 may dispatch IPC while the next window is being constructed.
    // Store, widget wake channel, tray controls and shortcuts must be ready first.
    for config in &app.config().app.windows {
        tauri::WebviewWindowBuilder::from_config(app, config)?.build()?;
    }
    let args: Vec<String> = std::env::args().collect();
    let silent = preference(app, "silent")? != "0";
    let reveal_after_update = consume_reveal_after_update(&*app.state::<Store>().lock()?)?;
    if should_show_on_startup(&args, silent, reveal_after_update) {
        show_main(app)
    }
    reminders::start(app.clone());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn webviews_wait_for_application_setup() -> Result<()> {
        // Tauri creates every window with create=true (including the default)
        // before entering our setup callback, even if visible=false.
        let config: tauri::Config = serde_json::from_str(include_str!("../tauri.conf.json"))?;
        let windows = &config.app.windows;
        for label in ["main", "quick-add", "widget"] {
            assert!(windows.iter().any(|w| w.label == label), "missing {label}");
        }
        for w in windows {
            assert!(
                !w.create,
                "{} can invoke IPC before Store is managed",
                w.label
            );
        }
        Ok(())
    }
    #[test]
    fn options_and_shortcuts() -> Result<()> {
        let db = rusqlite::Connection::open_in_memory()?;
        db::init(&db)?;
        assert_eq!(hotkey(&db)?, DEFAULT_KEY);
        parse_key(DEFAULT_KEY)?;
        assert!(parse_key("K").is_err());
        assert!(parse_key("Ctrl+Bogus").is_err());
        db::set(&db, "hotkey", "Ctrl+Shift+P")?;
        assert_eq!(hotkey(&db)?, "Ctrl+Shift+P");
        save_option(&db, "pause", true, 10)?;
        assert_eq!(reminders::pause_until(&db)?, 3600010);
        assert!(pause_text(3600010, 10).contains("60"));
        save_option(&db, "pause", false, 20)?;
        assert_eq!(reminders::pause_until(&db)?, 0);
        for k in ["exit_on_close", "silent", "dnd"] {
            save_option(&db, k, true, 0)?;
            assert_eq!(db::meta(&db, k)?, "1");
        }
        assert!(save_option(&db, "url", true, 0).is_err());
        Ok(())
    }

    #[test]
    fn unsafe_combinations_and_dirty_key_recovery() -> Result<()> {
        for raw in [
            "Shift+A",
            "Shift+1",
            "Shift+Comma",
            "Ctrl+Space",
            "Shift+Space",
            "Alt+Tab",
            "Alt+F4",
            "Ctrl+KeyV",
            "Alt+Space",
            "Ctrl+Shift+Esc",
            "Super+Q",
            "Super+W",
            "Super+C",
            "Super+V",
            "Super+Space",
            "Super+Tab",
        ] {
            assert!(parse_key(raw).is_err(), "{raw}");
        }
        assert!(parse_key("Super+Alt+K").is_ok());
        for c in "CVXAZYSWF".chars() {
            assert!(parse_key(&format!("Ctrl+{c}")).is_err());
        }
        let db = rusqlite::Connection::open_in_memory()?;
        db::init(&db)?;
        for bad in ["Ctrl+Space", "not a key"] {
            db::set(&db, "hotkey", bad)?;
            assert!(stored_key(&db)?.is_none());
        }
        db::set(&db, "hotkey", DEFAULT_KEY)?;
        assert_eq!(stored_key(&db)?, Some(parse_key(DEFAULT_KEY)?));
        Ok(())
    }
    #[test]
    fn monitor_boundaries_and_second_launch() {
        assert!(contains_cursor(
            -1920,
            0,
            1920,
            1080,
            PhysicalPosition::new(-1.0, 10.0)
        ));
        assert!(!contains_cursor(
            -1920,
            0,
            1920,
            1080,
            PhysicalPosition::new(0.0, 10.0)
        ));
        assert!(contains_cursor(
            0,
            0,
            1920,
            1080,
            PhysicalPosition::new(0.0, 10.0)
        ));
        assert!(!should_reveal(&["kedado".into(), "--autostart".into()]));
        assert!(should_reveal(&["kedado".into()]));
        assert!(!should_show_on_startup(
            &["kedado".into(), "--autostart".into()],
            true,
            false
        ));
        assert!(should_show_on_startup(
            &["kedado".into(), "--autostart".into()],
            true,
            true
        ));
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db::init(&db).unwrap();
        assert!(!consume_reveal_after_update(&db).unwrap());
        db::set(&db, "reveal_after_update", "1").unwrap();
        assert!(consume_reveal_after_update(&db).unwrap());
        assert!(!consume_reveal_after_update(&db).unwrap());
    }
    #[test]
    fn quick_fields_are_checked_at_ipc_boundary() -> Result<()> {
        let wire: Value = serde_json::from_str(include_str!("../../test/sync.json"))?;
        for kind in ["todos", "dailyTasks", "specialDays"] {
            let mut v = wire["changes"][kind][0].clone();
            v["id"] = json!("00000000-0000-4000-8000-000000000001");
            v["updatedAt"] = json!(0);
            validate_quick(kind, &v)?;
            assert!(validate_quick("dailyTaskLogs", &v).is_err());
            let mut bad = v.clone();
            bad["title"] = json!("  ");
            assert!(validate_quick(kind, &bad).is_err());
            bad["title"] = json!("字".repeat(201));
            assert!(validate_quick(kind, &bad).is_err());
            let fields = match kind {
                "todos" => vec![
                    ("status", json!("unknown")),
                    ("priority", json!("urgent")),
                    ("dueDate", json!("2026-02-29")),
                ],
                "specialDays" => vec![
                    ("originDay", json!(31)),
                    ("originMonth", json!(13)),
                    ("calendarType", json!("invalid")),
                    ("type", json!("invalid")),
                ],
                _ => vec![
                    ("dueDate", Value::Null),
                    ("reminderTime", json!("24:00")),
                    ("reminders", json!([{"triggerType":"bad","offsetValue":0}])),
                ],
            };
            for (field, value) in fields {
                let mut bad = v.clone();
                bad[field] = value;
                assert!(validate_quick(kind, &bad).is_err(), "{field}");
            }
        }
        Ok(())
    }
}
