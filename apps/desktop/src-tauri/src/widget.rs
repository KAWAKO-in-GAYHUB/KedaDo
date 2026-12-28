use crate::{db, error, Response, Store};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as V};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewWindow};

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(default)]
struct Options {
    visible: bool,
    mode: String,
    view: String,
    locked: bool,
    opacity: u8,
    reset: i64,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            visible: false,
            mode: "topmost".into(),
            view: "list".into(),
            locked: false,
            opacity: if cfg!(target_os = "macos") { 80 } else { 95 },
            reset: 0,
        }
    }
}
fn opacity_step(value: u8) -> u8 {
    (value.clamp(35, 100) + 2) / 5 * 5
}
fn options(db: &rusqlite::Connection) -> Result<Options> {
    let mut opts: Options =
        serde_json::from_str(&db::meta(db, "widget_options")?).unwrap_or_default();
    opts.opacity = opacity_step(opts.opacity);
    Ok(opts)
}
#[tauri::command]
pub fn widget_options(state: State<Store>) -> Response<V> {
    state
        .lock()
        .and_then(|db| Ok(json!(options(&db)?)))
        .map_err(error)
}
#[tauri::command]
pub fn widget_read(state: State<Store>) -> Response<V> {
    state
        .lock()
        .and_then(|db| {
            let mut data = db::snapshot(&db)?;
            if let Some(fields) = data.as_object_mut() {
                fields.retain(|k, _| {
                    matches!(
                        k.as_str(),
                        "hour"
                            | "dailyTasks"
                            | "dailyTaskLogs"
                            | "todos"
                            | "specialDays"
                            | "holidays"
                    )
                });
            }
            Ok(data)
        })
        .map_err(error)
}
fn valid_transition(today: chrono::NaiveDate, target: &str, next: &str) -> bool {
    let Ok(date) = target.parse::<chrono::NaiveDate>() else {
        return false;
    };
    if date.to_string() != target || date > today {
        return false;
    }
    let expected = if date < today {
        Some(today)
    } else {
        today.succ_opt()
    };
    expected.is_some_and(|d| d.to_string() == next)
}
#[tauri::command]
pub fn widget_check(
    app: AppHandle,
    state: State<Store>,
    kind: String,
    id: String,
    version: i64,
    target: String,
    next: String,
) -> Response<()> {
    state
        .lock()
        .and_then(|mut db| {
            let table = match kind.as_str() {
                "dailyTasks" => "daily_tasks",
                "todos" => "todos",
                _ => anyhow::bail!("微件仅支持打卡和完成待办"),
            };
            let mut item = db::rows(&db, table, "id=?1 AND deleted_at IS NULL", &id)?
                .pop()
                .context("条目已删除")?;
            ensure!(item["updatedAt"] == version, "条目已更新，请重试");
            let action = if kind == "dailyTasks" {
                let hour = db::meta(&db, "hour")?
                    .parse::<u8>()
                    .ok()
                    .filter(|h| *h < 24)
                    .unwrap_or(0);
                let today =
                    crate::reminders::logical_date(chrono::Local::now().naive_local(), hour.into());
                ensure!(
                    item["dueDate"] == target && valid_transition(today, &target, &next),
                    "打卡日期无效，请刷新微件后重试"
                );
                item["dueDate"] = json!(next);
                "check"
            } else {
                "toggle"
            };
            db::edit(&mut db, &kind, item, action, &target)
        })
        .map_err(error)?;
    let _ = app.emit("kedado://data-changed", ());
    Ok(())
}
#[tauri::command]
pub fn widget_action(app: AppHandle, action: String, value: String) -> Response<()> {
    command(&app, &action, &value).map_err(error)
}
pub fn command(app: &AppHandle, action: &str, value: &str) -> Result<()> {
    let state = app.state::<Store>();
    let db = state.lock()?;
    let mut opts = options(&db)?;
    match action {
        "drag" => {
            ensure!(!opts.locked, "位置已锁定");
            drop(db);
            app.get_webview_window("widget")
                .context("微件未加载")?
                .start_dragging()?;
            return Ok(());
        }
        "toggle" => opts.visible = !opts.visible,
        "hide" => opts.visible = false,
        "reset" => {
            opts.reset = db::now();
            opts.visible = true;
        }
        "view" if matches!(value, "list" | "month") => opts.view = value.into(),
        "mode" if matches!(value, "topmost" | "desktop" | "edge_dock") => opts.mode = value.into(),
        "lock" => opts.locked = value == "1",
        "opacity" => opts.opacity = opacity_step(value.parse()?),
        _ => anyhow::bail!("微件配置无效"),
    }
    db::set(&db, "widget_options", &serde_json::to_string(&opts)?)?;
    drop(db);
    // A queued wake already covers subsequent changes: poll reads the latest snapshot.
    let _ = app.state::<WidgetWake>().0.try_send(());
    app.emit("kedado://widget-options", ())?;
    Ok(())
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
struct Rect {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}
impl Rect {
    fn contains(self, r: Rect) -> bool {
        r.w > 0
            && r.h > 0
            && r.x >= self.x
            && r.y >= self.y
            && r.x.saturating_add(r.w) <= self.x + self.w
            && r.y.saturating_add(r.h) <= self.y + self.h
    }
    fn home(self, scale: f64) -> Self {
        let factor = scale.clamp(1.0, 4.0);
        let w = ((380. * factor) as i32).min(self.w);
        let h = ((490. * factor) as i32).min(self.h);
        let margin_x = (32.0 * factor).round() as i32;
        let margin_y = (40.0 * factor).round() as i32;
        Self {
            x: self.x + (self.w - w - margin_x).max(0),
            y: self.y + (self.h - h).min(margin_y),
            w,
            h,
        }
    }
    fn hover(self, p: PhysicalPosition<f64>) -> bool {
        p.x >= self.x as f64
            && p.x < (self.x + self.w) as f64
            && p.y >= self.y as f64
            && p.y < (self.y + self.h) as f64
    }
    #[cfg(test)]
    fn edge(self, screen: Rect) -> Option<Rect> {
        self.edge_with_scale(screen, 1.0)
    }
    fn edge_with_scale(self, screen: Rect, scale: f64) -> Option<Rect> {
        let factor = scale.clamp(1.0, 4.0);
        let snap = if cfg!(target_os = "macos") {
            (22.0 * factor).round() as i32
        } else {
            (16.0 * factor).round() as i32
        };
        let strip = if cfg!(target_os = "macos") {
            (12.0 * factor).round() as i32
        } else {
            (9.0 * factor).round() as i32
        };
        if self.x - screen.x <= snap {
            return Some(Rect {
                x: screen.x,
                w: strip,
                ..self
            });
        }
        if screen.x + screen.w - self.x - self.w <= snap {
            return Some(Rect {
                x: screen.x + screen.w - strip,
                w: strip,
                ..self
            });
        }
        if self.y - screen.y <= snap {
            return Some(Rect {
                y: screen.y,
                h: strip,
                ..self
            });
        }
        None
    }
    fn snap_to_edge(self, screen: Rect, scale: f64) -> Rect {
        let factor = scale.clamp(1.0, 4.0);
        let snap = if cfg!(target_os = "macos") {
            (22.0 * factor).round() as i32
        } else {
            (16.0 * factor).round() as i32
        };
        if self.x - screen.x <= snap {
            return Rect {
                x: screen.x,
                ..self
            };
        }
        if screen.x + screen.w - self.x - self.w <= snap {
            return Rect {
                x: screen.x + screen.w - self.w,
                ..self
            };
        }
        if self.y - screen.y <= snap {
            return Rect {
                y: screen.y,
                ..self
            };
        }
        self
    }
}
fn fit(r: Rect, screens: &[Rect], home: Rect) -> Rect {
    // Do arithmetic in i64, including for stale or malformed stored coordinates.
    let overlap = |a: i32, len: i32, b: i32, size: i32| {
        let (a, b) = (i64::from(a), i64::from(b));
        ((a + i64::from(len)).min(b + i64::from(size)) - a.max(b)).max(0)
    };
    let Some((_, s)) = screens
        .iter()
        .map(|s| {
            let area = overlap(r.x, r.w, s.x, s.w) * overlap(r.y, r.h, s.y, s.h);
            (area, s)
        })
        .filter(|(area, _)| *area > 0)
        .max_by_key(|(area, _)| *area)
    else {
        return home;
    };
    let w = r.w.min(s.w);
    let h = r.h.min(s.h);
    Rect {
        x: r.x.clamp(s.x, s.x.saturating_add(s.w - w)),
        y: r.y.clamp(s.y, s.y.saturating_add(s.h - h)),
        w,
        h,
    }
}
fn area(m: &tauri::Monitor) -> Rect {
    let a = m.work_area();
    Rect {
        x: a.position.x,
        y: a.position.y,
        w: a.size.width as i32,
        h: a.size.height as i32,
    }
}
fn place(w: &WebviewWindow, r: Rect) -> Result<()> {
    // Establish the destination DPI before applying the saved physical size.
    w.set_position(PhysicalPosition::new(r.x, r.y))?;
    w.set_size(PhysicalSize::new(r.w as u32, r.h as u32))?;
    Ok(())
}
fn bounds(w: &WebviewWindow) -> Result<Rect> {
    let p = w.outer_position()?;
    let s = w.outer_size()?;
    Ok(Rect {
        x: p.x,
        y: p.y,
        w: s.width as i32,
        h: s.height as i32,
    })
}
#[cfg(any(target_os = "macos", test))]
fn macos_cursor_to_physical(
    mouse_x: f64,
    mouse_y: f64,
    primary_phys_h: u32,
    scale: f64,
) -> PhysicalPosition<f64> {
    let factor = scale.clamp(1.0, 4.0);
    let logical_h = primary_phys_h as f64 / factor;
    PhysicalPosition::new(mouse_x * factor, (logical_h - mouse_y) * factor)
}

#[cfg(target_os = "macos")]
fn cursor_position(w: &WebviewWindow, primary: &tauri::Monitor) -> Result<PhysicalPosition<f64>> {
    // Work around tao 0.38's macOS Retina cursor_position bug where physical
    // display height is mixed with logical NSEvent::mouseLocation() Y, and run
    // AppKit's NSEvent::mouseLocation() on the main thread.
    let scale = primary.scale_factor();
    let phys_h = primary.size().height;
    let (tx, rx) = mpsc::sync_channel(1);
    w.run_on_main_thread(move || {
        let pt = objc2_app_kit::NSEvent::mouseLocation();
        let _ = tx.send((pt.x, pt.y));
    })?;
    let (mx, my) = rx.recv().context("无法读取光标位置")?;
    Ok(macos_cursor_to_physical(mx, my, phys_h, scale))
}
#[cfg(not(target_os = "macos"))]
fn cursor_position(w: &WebviewWindow, _primary: &tauri::Monitor) -> Result<PhysicalPosition<f64>> {
    Ok(w.app_handle().cursor_position()?)
}

#[cfg(target_os = "macos")]
fn configure_macos_window(w: &WebviewWindow, mode: &str) {
    let floating = mode != "desktop";
    let handle = w.clone();
    let _ = w.run_on_main_thread(move || {
        use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};
        let Ok(ptr) = handle.ns_window() else {
            return;
        };
        if ptr.is_null() {
            return;
        }
        let ns_window = unsafe { &*(ptr as *const NSWindow) };
        let mut behavior = NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle;
        if floating {
            behavior |= NSWindowCollectionBehavior::FullScreenAuxiliary;
        }
        ns_window.setCollectionBehavior(behavior);
    });
}
#[cfg(not(target_os = "macos"))]
fn configure_macos_window(_w: &WebviewWindow, _mode: &str) {}

struct Tracker {
    previous: Option<Options>,
    saved: Option<Rect>,
    observed: Option<Rect>,
    changed: Instant,
    hidden: bool,
    away: Instant,
}
impl Tracker {
    fn poll(&mut self, app: &AppHandle) -> Result<()> {
        let store = app.state::<Store>();
        let opts = options(&*store.lock()?)?;
        if !opts.visible && self.previous.as_ref() == Some(&opts) {
            return Ok(());
        }
        let w = app.get_webview_window("widget").context("微件窗口不可用")?;
        let reset = self
            .previous
            .as_ref()
            .is_some_and(|o| o.reset != opts.reset);
        let opening = self.previous.as_ref().is_none_or(|o| !o.visible) || reset;
        if !opts.visible {
            if self.previous.as_ref().is_some_and(|o| o.visible) && !w.is_minimized()? {
                let rect = bounds(&w)?;
                if let Some(primary) = w.primary_monitor()? {
                    let screens: Vec<_> = w.available_monitors()?.iter().map(area).collect();
                    let rect = fit(rect, &screens, area(&primary).home(primary.scale_factor()));
                    db::set(
                        &*store.lock()?,
                        "widget_rect",
                        &serde_json::to_string(&rect)?,
                    )?;
                }
            }
            w.hide()?;
            self.hidden = false;
            self.previous = Some(opts);
            return Ok(());
        }
        let primary = w.primary_monitor()?.context("主屏不可用")?;
        let home = area(&primary).home(primary.scale_factor());
        let monitors = w.available_monitors()?;
        let screens: Vec<_> = monitors.iter().map(area).collect();
        let screen_scales: Vec<_> = monitors
            .iter()
            .map(|m| (area(m), m.scale_factor()))
            .collect();
        if opening {
            let saved =
                serde_json::from_str(&db::meta(&*store.lock()?, "widget_rect")?).unwrap_or(home);
            let rect = if reset {
                home
            } else {
                fit(saved, &screens, home)
            };
            place(&w, rect)?;
            self.observed = Some(rect);
            self.changed = Instant::now();
            self.saved = Some(saved);
            self.away = Instant::now();
            self.hidden = false;
            w.show()?;
        }
        if self
            .previous
            .as_ref()
            .is_none_or(|old| old.mode != opts.mode)
            || opening
        {
            w.set_always_on_top(false)?;
            w.set_always_on_bottom(opts.mode == "desktop")?;
            if opts.mode != "desktop" {
                w.set_always_on_top(true)?;
            }
            configure_macos_window(&w, &opts.mode);
            if self.hidden {
                w.show()?;
                self.hidden = false;
            }
            self.away = Instant::now();
        }
        self.previous = Some(opts.clone());
        if w.is_minimized()? {
            return Ok(());
        }
        let r = bounds(&w)?;
        if self.observed != Some(r) {
            self.observed = Some(r);
            self.changed = Instant::now();
            self.away = Instant::now();
        }
        if self.changed.elapsed() < Duration::from_millis(550) {
            return Ok(());
        }
        let mut safe = fit(r, &screens, home);
        let active_screen = screen_scales
            .iter()
            .copied()
            .find(|(s, _)| s.contains(safe))
            .or_else(|| {
                screen_scales
                    .iter()
                    .copied()
                    .max_by_key(|(s, _)| {
                        let ox = ((i64::from(safe.x) + i64::from(safe.w))
                            .min(i64::from(s.x) + i64::from(s.w))
                            - i64::from(safe.x).max(i64::from(s.x)))
                        .max(0);
                        let oy = ((i64::from(safe.y) + i64::from(safe.h))
                            .min(i64::from(s.y) + i64::from(s.h))
                            - i64::from(safe.y).max(i64::from(s.y)))
                        .max(0);
                        ox * oy
                    })
            });
        if opts.mode == "edge_dock" {
            if let Some((s, scale)) = active_screen {
                safe = safe.snap_to_edge(s, scale);
            }
        }
        if safe != r {
            place(&w, safe)?;
            self.hidden = false;
            w.show()?;
            self.away = Instant::now();
        }
        if self.saved != Some(safe) {
            db::set(
                &*store.lock()?,
                "widget_rect",
                &serde_json::to_string(&safe)?,
            )?;
            self.saved = Some(safe);
        }
        if opts.mode == "edge_dock" {
            let edge = active_screen.and_then(|(s, scale)| safe.edge_with_scale(s, scale));
            let cursor = cursor_position(&w, &primary)?;
            if self.hidden {
                if edge.is_none_or(|strip| strip.hover(cursor)) {
                    w.show()?;
                    self.hidden = false;
                    self.away = Instant::now();
                }
            } else if safe.hover(cursor) {
                self.away = Instant::now();
            } else if edge.is_some() && self.away.elapsed() > Duration::from_millis(950) {
                w.hide()?;
                self.hidden = true;
            }
        }
        Ok(())
    }
}
struct WidgetWake(SyncSender<()>);
// A manually hidden widget waits indefinitely. Edge docking still needs cursor checks.
fn wait_for_change(rx: &Receiver<()>, visible: bool, docked: bool) -> bool {
    if !visible {
        return rx.recv().is_ok();
    }
    !matches!(
        rx.recv_timeout(Duration::from_millis(if docked { 110 } else { 280 })),
        Err(RecvTimeoutError::Disconnected)
    )
}
pub fn prepare(app: &AppHandle) -> Receiver<()> {
    let (tx, rx) = mpsc::sync_channel(1);
    app.manage(WidgetWake(tx));
    rx
}
pub fn start(app: AppHandle, rx: Receiver<()>) {
    std::thread::spawn(move || {
        let mut tracker = Tracker {
            previous: None,
            saved: None,
            observed: None,
            changed: Instant::now(),
            hidden: false,
            away: Instant::now(),
        };
        loop {
            let visible = match tracker.poll(&app) {
                Ok(()) => tracker.previous.as_ref().is_some_and(|o| o.visible),
                Err(e) => {
                    eprintln!("微件窗口调整失败: {e}");
                    true
                }
            };
            if !wait_for_change(&rx, visible, tracker.hidden) {
                break;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn multi_monitor_bounds_and_docking() {
        let primary = Rect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1040,
        };
        let left = Rect {
            x: -1280,
            y: 0,
            w: 1280,
            h: 960,
        };
        let r = Rect {
            x: -1280,
            y: 100,
            w: 360,
            h: 460,
        };
        let home = primary.home(1.);
        assert_eq!(fit(r, &[primary, left], home), r);
        assert_eq!(fit(r, &[primary], home), home);
        assert!(primary.contains(home));
        assert_eq!(fit(Rect { x: i32::MAX, ..r }, &[primary], home), home);
        assert!(r
            .edge(left)
            .unwrap()
            .hover(PhysicalPosition::new(-1279., 250.)));
        assert!(Rect { x: 1560, ..r }.edge(primary).is_some());
        assert!(Rect { x: 100, y: 0, ..r }.edge(primary).is_some());
        assert!(home.edge(primary).is_none());
        let snapped = Rect { x: 10, y: 100, w: 360, h: 460 }.snap_to_edge(primary, 1.0);
        assert_eq!(snapped.x, 0);
        assert!(snapped.edge_with_scale(primary, 1.0).is_some());
        // High-DPI / Retina home positions must never auto-snap or auto-hide on first open.
        for scale in [1.0, 1.5, 2.0] {
            let hidpi = Rect {
                x: 0,
                y: 0,
                w: (1512.0 * scale) as i32,
                h: (945.0 * scale) as i32,
            };
            let h = hidpi.home(scale);
            assert!(h.edge_with_scale(hidpi, scale).is_none(), "scale={scale}");
            assert_eq!(h.snap_to_edge(hidpi, scale), h, "scale={scale}");
        }
        // Right & top edge snapping + macOS Retina cursor Y-flip math.
        let right_near = Rect { x: 1550, y: 120, w: 360, h: 460 };
        assert_eq!(right_near.snap_to_edge(primary, 1.0).x, 1560);
        let top_near = Rect { x: 500, y: 10, w: 360, h: 460 };
        assert_eq!(top_near.snap_to_edge(primary, 1.0).y, 0);
        let c = macos_cursor_to_physical(756.0, 491.0, 1964, 2.0);
        assert_eq!((c.x, c.y), (1512.0, 982.0));
        assert_eq!(
            Options::default().opacity,
            if cfg!(target_os = "macos") { 80 } else { 95 }
        );
    }

    #[test]
    fn clamp_edges_and_largest_intersection() {
        let s = Rect {
            x: 0,
            y: 0,
            w: 1000,
            h: 800,
        };
        let home = s.home(1.);
        for (x, y, sx, sy) in [
            (-1, 100, 0, 100),
            (641, 100, 640, 100),
            (100, -1, 100, 0),
            (100, 341, 100, 340),
        ] {
            let r = Rect {
                x,
                y,
                w: 360,
                h: 460,
            };
            assert_eq!(fit(r, &[s], home), Rect { x: sx, y: sy, ..r });
        }
        let left = Rect { x: -1000, ..s };
        let crossing = Rect {
            x: -350,
            y: 100,
            w: 360,
            h: 460,
        };
        assert_eq!(
            fit(crossing, &[left, s], home),
            Rect {
                x: -360,
                ..crossing
            }
        );
        assert_eq!(fit(crossing, &[s], home), Rect { x: 0, ..crossing });
        assert_eq!(
            fit(
                Rect {
                    x: -360,
                    ..crossing
                },
                &[s],
                home
            ),
            home
        );
        assert_eq!(
            fit(
                Rect {
                    x: -5,
                    y: -1,
                    w: 1200,
                    h: 1000
                },
                &[s],
                home
            ),
            s
        );
    }
    #[test]
    fn hidden_wait_preserves_early_wake_and_blocks_until_command() {
        let (tx, rx) = mpsc::sync_channel(1);
        tx.try_send(()).unwrap();
        assert!(wait_for_change(&rx, false, false));
        let (done, check) = mpsc::channel();
        let thread =
            std::thread::spawn(move || done.send(wait_for_change(&rx, false, false)).unwrap());
        assert_eq!(
            check.recv_timeout(Duration::from_millis(350)),
            Err(RecvTimeoutError::Timeout)
        );
        tx.try_send(()).unwrap();
        assert!(check.recv_timeout(Duration::from_secs(2)).unwrap());
        thread.join().unwrap();
    }
    #[test]
    fn daily_transition_respects_rollover() {
        let date = chrono::NaiveDate::from_ymd_opt(2028, 3, 1).unwrap();
        let before = crate::reminders::logical_date(date.and_hms_opt(3, 59, 59).unwrap(), 4);
        let after = crate::reminders::logical_date(date.and_hms_opt(4, 0, 0).unwrap(), 4);
        assert!(valid_transition(before, "2028-02-29", "2028-03-01"));
        assert!(valid_transition(before, "2028-02-20", "2028-02-29"));
        assert!(!valid_transition(before, "2028-03-01", "2028-03-02"));
        assert!(!valid_transition(before, "2028-02-20", "2028-03-01"));
        assert!(!valid_transition(before, "2028-02-29", "2028-03-02"));
        assert!(!valid_transition(before, "2028-02-30", "2028-03-01"));
        assert!(valid_transition(after, "2028-03-01", "2028-03-02"));
        assert!(!valid_transition(after, "2028-03-01", "2028-03-01"));
    }
    #[test]
    fn opacity_supports_legacy_values() {
        for (raw, expected) in [
            (0, 35),
            (35, 35),
            (37, 35),
            (38, 40),
            (96, 95),
            (99, 100),
            (255, 100),
        ] {
            assert_eq!(opacity_step(raw), expected);
        }
    }
}
