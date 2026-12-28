use crate::{db, error, Response, Store};
use anyhow::{ensure, Result};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State, WebviewWindow};

#[cfg(any(windows, test))]
fn rgb(value: u32) -> String {
    let [r, g, b, _] = value.to_le_bytes();
    format!("#{r:02x}{g:02x}{b:02x}")
}
#[cfg(any(target_os = "macos", test))]
fn skin_radius(skin: &str) -> f64 {
    match skin {
        "material_you" => 18.0,
        "soft_journal" => 16.0,
        _ => 12.0,
    }
}
#[cfg(any(target_os = "macos", test))]
fn rgb_f64(r: f64, g: f64, b: f64) -> String {
    let ch = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    format!("#{:02x}{:02x}{:02x}", ch(r), ch(g), ch(b))
}
#[cfg(target_os = "macos")]
fn on_main_thread<T: Send + 'static>(
    win: &WebviewWindow,
    f: impl FnOnce(WebviewWindow) -> T + Send + 'static,
) -> Option<T> {
    if objc2_foundation::MainThreadMarker::new().is_some() {
        return Some(f(win.clone()));
    }
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let handle = win.clone();
    if win
        .run_on_main_thread(move || {
            let _ = tx.send(f(handle));
        })
        .is_err()
    {
        return None;
    }
    rx.recv().ok()
}
#[cfg(windows)]
fn accent(_win: &WebviewWindow) -> Option<String> {
    let key = windows_registry::CURRENT_USER
        .open(r"Software\Microsoft\Windows\DWM")
        .ok()?;
    Some(rgb(key.get_u32("AccentColor").ok()?))
}
#[cfg(target_os = "macos")]
fn accent(win: &WebviewWindow) -> Option<String> {
    on_main_thread(win, |_| {
        let color = objc2_app_kit::NSColor::controlAccentColor();
        let space = objc2_app_kit::NSColorSpace::sRGBColorSpace();
        let srgb = color.colorUsingColorSpace(&space)?;
        Some(rgb_f64(
            srgb.redComponent(),
            srgb.greenComponent(),
            srgb.blueComponent(),
        ))
    })
    .flatten()
}
#[cfg(not(any(windows, target_os = "macos")))]
fn accent(_win: &WebviewWindow) -> Option<String> {
    None
}
#[cfg(windows)]
fn supported() -> bool {
    windows_version::OsVersion::current().build >= 22000
}
#[cfg(target_os = "macos")]
fn supported() -> bool {
    true
}
#[cfg(not(any(windows, target_os = "macos")))]
fn supported() -> bool {
    false
}

#[cfg(windows)]
fn effect(win: &WebviewWindow, material: &str, mode: &str, _skin: &str) -> bool {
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
#[cfg(target_os = "macos")]
fn effect(win: &WebviewWindow, material: &str, mode: &str, skin: &str) -> bool {
    let material = material.to_owned();
    let mode = mode.to_owned();
    let skin = skin.to_owned();
    on_main_thread(win, move |w| {
        use window_vibrancy::{NSVisualEffectMaterial, NSVisualEffectState};
        let theme = match mode.as_str() {
            "dark" => Some(tauri::Theme::Dark),
            "light" => Some(tauri::Theme::Light),
            _ => None,
        };
        let _ = w.set_theme(theme);
        let _ = window_vibrancy::clear_vibrancy(&w);
        let is_widget = w.label() == "widget";
        let is_floating = is_widget || w.label() == "quick-add";
        let radius = is_floating.then(|| skin_radius(&skin));
        let target = match material.as_str() {
            "mica" => Some(NSVisualEffectMaterial::UnderWindowBackground),
            "acrylic" => Some(NSVisualEffectMaterial::Popover),
            // On macOS, keep subtle native vibrancy behind the widget surface so
            // lowering the opacity slider always reveals frosted glass beneath it.
            _ if is_widget => Some(NSVisualEffectMaterial::Popover),
            _ => None,
        };
        match target {
            Some(m) => window_vibrancy::apply_vibrancy(
                &w,
                m,
                Some(NSVisualEffectState::Active),
                radius,
            )
            .is_ok(),
            None => false,
        }
    })
    .unwrap_or(false)
}
#[cfg(not(any(windows, target_os = "macos")))]
fn effect(_: &WebviewWindow, _: &str, _: &str, _: &str) -> bool {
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
    state
        .lock()
        .and_then(|db| {
            let skin = db::meta(&db, "skin")?;
            let mode = brightness(db::meta(&db, "theme")?);
            let material = db::meta(&db, "material")?;
            drop(db);
            // Wry sets WebView2 alpha to zero for transparent windows on Windows.
            // Native DWM backdrops and set_theme can paint over it, so Windows keeps
            // the widget on its pure CSS surface while macOS layers NSVisualEffectView.
            let allow_effect = cfg!(target_os = "macos") || window.label() != "widget";
            let applied = allow_effect && effect(&window, &material, &mode, &skin);
            Ok(json!({
                "skin": skin,
                "mode": mode,
                "material": material,
                "accent": accent(&window),
                "supported": supported(),
                "applied": applied,
                "platform": std::env::consts::OS
            }))
        })
        .map_err(error)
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
    #[test]
    fn macos_radius_and_srgb_formatting() {
        assert_eq!(skin_radius("minimal"), 12.0);
        assert_eq!(skin_radius("soft_journal"), 16.0);
        assert_eq!(skin_radius("material_you"), 18.0);
        assert_eq!(rgb_f64(0.0, 0.5, 1.0), "#0080ff");
        assert_eq!(rgb_f64(-0.2, 1.5, 0.0), "#00ff00");
    }
}
