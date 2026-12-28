#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod db;
mod desktop;
mod lifecycle;
mod reminders;
mod toast;
use tauri::{Manager, WindowEvent};
mod appearance;
mod mcp;
mod sync;
mod update;
mod widget;
use rusqlite::Connection;
use serde_json::Value;
use std::sync::{Mutex, MutexGuard};
use tauri::Emitter;
use tauri::State;
struct Store {
    db: Mutex<Connection>,
    busy: tauri::async_runtime::Mutex<()>,
}
impl Store {
    fn lock(&self) -> anyhow::Result<MutexGuard<'_, Connection>> {
        self.db.lock().map_err(|_| anyhow::anyhow!("数据库不可用"))
    }
}
type Response<T> = Result<T, String>;
fn error(e: anyhow::Error) -> String {
    e.to_string()
}
#[tauri::command]
fn read(state: State<Store>) -> Response<Value> {
    state.lock().and_then(|db| db::snapshot(&db)).map_err(error)
}
#[tauri::command]
fn mutate(
    app: tauri::AppHandle,
    state: State<Store>,
    kind: String,
    item: Value,
    action: String,
    target: String,
) -> Response<()> {
    state
        .lock()
        .and_then(|mut db| db::edit(&mut db, &kind, item, &action, &target))
        .map_err(error)?;
    let _ = app.emit_to("widget", "kedado://data-changed", ());
    Ok(())
}
#[tauri::command]
fn settings(app: tauri::AppHandle, state: State<Store>, theme: String, hour: u8) -> Response<()> {
    state
        .lock()
        .and_then(|mut db| {
            anyhow::ensure!(hour < 24, "换日时间无效");
            let tx = db.transaction()?;
            db::set(&tx, "theme", &theme)?;
            db::set(&tx, "hour", &hour.to_string())?;
            tx.commit()?;
            Ok(())
        })
        .map_err(error)?;
    let _ = app.emit("kedado://appearance", ());
    let _ = app.emit_to("widget", "kedado://data-changed", ());
    Ok(())
}
#[tauri::command]
fn configure(state: State<Store>, url: String, key: String, migrate: bool) -> Response<()> {
    state
        .lock()
        .and_then(|mut db| sync::configure(&mut db, &url, &key, migrate))
        .map_err(error)
}
#[tauri::command]
async fn synchronize(
    app: tauri::AppHandle,
    state: State<'_, Store>,
    probe: bool,
    today: String,
) -> Response<String> {
    let result = sync::run(&state, probe, today).await.map_err(error);
    if !probe {
        let _ = app.emit_to("widget", "kedado://data-changed", ());
    }
    result
}
fn main() -> anyhow::Result<()> {
    tauri::Builder::default()
        .manage(mcp::Preview::default())
        .manage(lifecycle::Lifecycle::default())
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if desktop::should_reveal(&args) {
                desktop::show_main(app)
            }
        }))
        .on_page_load(|webview, payload| {
            if webview.label() == "main"
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
            {
                lifecycle::ready(webview.app_handle(), false);
            }
        })
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .arg("--autostart")
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _, event| {
                    if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        if let Err(e) = desktop::quick(app) {
                            eprintln!("{e}");
                        }
                    }
                })
                .build(),
        )
        .setup(|app| {
            let dir = dirs::data_dir()
                .ok_or_else(|| anyhow::anyhow!("找不到应用数据目录"))?
                .join("KedaDo");
            std::fs::create_dir_all(&dir)?;
            let db = Connection::open(dir.join("kedado.db"))?;
            db::init(&db)?;
            app.manage(Store {
                db: Mutex::new(db),
                busy: Default::default(),
            });
            let widget_rx = widget::prepare(app.handle());
            desktop::setup(app.handle())?;
            widget::start(app.handle().clone(), widget_rx);
            Ok(())
        })
        .on_window_event(|win, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                if win.label() == "main" {
                    lifecycle::request(win.app_handle(), false);
                } else if win.label() == "widget" {
                    let _ = widget::command(win.app_handle(), "hide", "");
                } else {
                    let _ = win.hide();
                }
            }
            WindowEvent::Focused(false) if win.label() == "quick-add" => {
                let _ = win.hide();
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            read,
            mutate,
            settings,
            configure,
            synchronize,
            desktop::desktop_state,
            desktop::desktop_action,
            desktop::quick_preferences,
            desktop::quick_create,
            reminders::sync_reminders,
            mcp::mcp_clients,
            mcp::mcp_preview,
            mcp::mcp_write,
            mcp::mcp_copy,
            mcp::mcp_diagnose,
            widget::widget_options,
            widget::widget_action,
            widget::widget_read,
            widget::widget_check,
            appearance::appearance,
            appearance::set_appearance,
            update::app_version,
            update::check_update,
            update::install_update,
            update::open_release_url
        ])
        .build(tauri::generate_context!())?
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen {
                has_visible_windows,
                ..
            } = event
            {
                if !has_visible_windows {
                    desktop::show_main(app);
                }
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
    Ok(())
}
