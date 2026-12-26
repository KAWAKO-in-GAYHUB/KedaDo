use crate::{db, error, Response, Store};
use anyhow::{ensure, Result};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State, WebviewWindow};

fn rgb(value: u32) -> String {
    let [r, g, b, _] = value.to_le_bytes();
    format!("#{r:02x}{g:02x}{b:02x}")
}
#[cfg(windows)]
fn accent() -> Option<String> {
    let key = windows_registry::CURRENT_USER
        .open(r"Software\Microsoft\Windows\DWM")
        .ok()?;
    Some(rgb(key.get_u32("AccentColor").ok()?))
}
#[cfg(not(windows))]
fn accent() -> Option<String> {
    None
}
#[cfg(windows)]
fn supported() -> bool {
    windows_version::OsVersion::current().build >= 22000
}
#[cfg(not(windows))]
fn supported() -> bool {
    false
}

#[cfg(windows)]
fn effect(win: &WebviewWindow, material: &str, mode: &str) -> bool {
    if !supported() {
        return false;
    }
    let dark = match mode {
        "dark" => Some(true),
        "light" => Some(false),
        _ => None,
    };
    let _ = win.set_theme(dark.map(|d| {
        if d {
            tauri::Theme::Dark
        } else {
            tauri::Theme::Light
        }
    }));
    let _ = window_vibrancy::clear_mica(win);
    let _ = window_vibrancy::clear_acrylic(win);
    match material {
        "mica" => window_vibrancy::apply_mica(win, dark).is_ok(),
        "acrylic" => window_vibrancy::apply_acrylic(win, None).is_ok(),
        _ => false,
    }
}
#[cfg(not(windows))]
fn effect(_: &WebviewWindow, _: &str, _: &str) -> bool {
    false
}
fn brightness(mode: String) -> String {
    match mode.as_str() {
        "dark" | "system" => mode,
        _ => "light".into(),
    }
}
#[tauri::command]
pub fn appearance(window: WebviewWindow, state: State<Store>) -> Response<Value> {
    state.lock().and_then(|db|{
 let skin=db::meta(&db,"skin")?;
 let mode=brightness(db::meta(&db,"theme")?);
 let material=db::meta(&db,"material")?;
 drop(db);
 // Wry sets WebView2 alpha to zero for transparent windows. Native backdrops
 // and set_theme can paint over it. The widget paints only its CSS surface.
 let applied=window.label()!="widget" && effect(&window,&material,&mode);
 Ok(json!({"skin":skin,"mode":mode,"material":material,"accent":accent(),"supported":supported(),"applied":applied}))
 }).map_err(error)
}
#[tauri::command]
pub fn set_appearance(
    app: AppHandle,
    state: State<Store>,
    skin: String,
    material: String,
) -> Response<()> {
    (|| -> Result<()> {
        ensure!(
            matches!(skin.as_str(), "minimal" | "material_you" | "soft_journal"),
            "未知皮肤"
        );
        ensure!(
            matches!(material.as_str(), "solid" | "mica" | "acrylic"),
            "未知材质"
        );
        {
            let mut db = state.lock()?;
            let tx = db.transaction()?;
            db::set(&tx, "skin", &skin)?;
            db::set(&tx, "material", &material)?;
            tx.commit()?;
        }
        app.emit("kedado://appearance", ())?;
        Ok(())
    })()
    .map_err(error)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn brightness_defaults_to_light() {
        assert_eq!(brightness(String::new()), "light");
        assert_eq!(brightness("system".into()), "system");
        assert_eq!(brightness("dark".into()), "dark");
    }
    #[test]
    fn abgr_accent() {
        assert_eq!(rgb(0xff563412), "#123456");
        assert_eq!(rgb(0x00020100), "#000102");
    }
}
