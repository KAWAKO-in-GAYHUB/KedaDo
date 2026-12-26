use super::{main_action, parse, xml, Item, Verb};
use crate::{db, desktop, lifecycle, reminders, Store};
use anyhow::{ensure, Result};
use std::{
    cell::RefCell,
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};
use windows::{
    core::{IInspectable, Interface, HSTRING},
    Data::Xml::Dom::XmlDocument,
    Foundation::TypedEventHandler,
    Win32::{
        Foundation::RPC_E_CHANGED_MODE,
        System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
    },
    UI::Notifications::{
        NotificationSetting, ToastActivatedEventArgs, ToastFailedEventArgs, ToastNotification,
        ToastNotificationManager,
    },
};

// The unpackaged debug build has no Start menu identity. Use the same development
// identity as tauri-winrt-notification. M4's NSIS shortcut must register the exact
// tauri.conf.json identifier (com.kedado.desktop); never use the dev ID in release.
fn app_id(app: &AppHandle) -> &str {
    if cfg!(debug_assertions) {
        r"{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe"
    } else {
        &app.config().identifier
    }
}

struct Apartment(bool);
impl Apartment {
    fn init() -> windows::core::Result<Self> {
        // SAFETY: balance successful initializations on this same thread. Tauri's UI
        // thread may already be STA, in which case we must not uninitialize it.
        match unsafe { RoInitialize(RO_INIT_MULTITHREADED) } {
            Ok(()) => Ok(Self(true)),
            Err(e) if e.code() == RPC_E_CHANGED_MODE => Ok(Self(false)),
            Err(e) => Err(e),
        }
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        if self.0 {
            unsafe { RoUninitialize() }
        }
    }
}
// Fields are dropped in declaration order. Release all WinRT objects before RoUninitialize.
struct ThreadState {
    live: RefCell<VecDeque<(Instant, ToastNotification)>>,
    _apartment: Apartment,
}
thread_local! {
 static STATE:windows::core::Result<ThreadState>=Apartment::init().map(|apartment|ThreadState{live:RefCell::default(),_apartment:apartment});
}
fn document(text: &str) -> Result<XmlDocument> {
    STATE.with(|a| a.as_ref().map(|_| ()).map_err(Clone::clone))?;
    let doc = XmlDocument::new()?;
    doc.LoadXml(&HSTRING::from(text))?;
    Ok(doc)
}
#[cfg(test)]
pub(super) fn validate_xml(text: &str) -> Result<()> {
    let doc = document(text)?;
    let _toast = ToastNotification::CreateToastNotification(&doc)?;
    Ok(())
}
fn activate(app: &AppHandle, args: &str, items: &[Item]) -> Result<()> {
    let Some(verb) = parse(args, items) else {
        return Ok(());
    };
    if verb == Verb::Snooze {
        let store = app.state::<Store>();
        let mut db = store.lock()?;
        reminders::snooze(&mut db, items, db::now())?;
    } else {
        if verb == Verb::Details {
            desktop::show_main(app);
        }
        lifecycle::dispatch(app, main_action(verb, items));
    }
    Ok(())
}

pub fn show(app: &AppHandle, title: &str, body: &str, items: &[Item]) -> Result<()> {
    let doc = document(&xml(title, body, items))?;
    let notifier =
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id(app)))?;
    ensure!(
        notifier.Setting()? == NotificationSetting::Enabled,
        "Windows 通知未启用"
    );
    let toast = ToastNotification::CreateToastNotification(&doc)?;
    let handled = Arc::new(AtomicBool::new(false));
    let activated = handled.clone();
    let owner = app.clone();
    let snapshot = items.to_vec();
    toast.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(
        move |_, value| {
            if activated.swap(true, Ordering::AcqRel) {
                return Ok(());
            }
            let args = value
                .as_ref()
                .and_then(|v| v.cast::<ToastActivatedEventArgs>().ok())
                .and_then(|a| a.Arguments().ok())
                .map(|a| a.to_string())
                .unwrap_or_default();
            if let Err(e) = activate(&owner, &args, &snapshot) {
                desktop::show_main(&owner);
                let _ = owner.emit_to("main", "kedado://error", format!("通知操作失败：{e}"));
            }
            Ok(())
        },
    ))?;
    let failed = handled.clone();
    let fallback = app.clone();
    let title = title.to_owned();
    let body = body.to_owned();
    toast.Failed(
        &TypedEventHandler::<ToastNotification, ToastFailedEventArgs>::new(move |_, _| {
            if !failed.swap(true, Ordering::AcqRel) {
                if let Err(e) = reminders::plain_notification(&fallback, &title, &body) {
                    eprintln!("通知降级失败: {e}");
                }
            }
            Ok(())
        }),
    )?;
    if let Err(e) = notifier.Show(&toast) {
        if !handled.swap(true, Ordering::AcqRel) {
            return Err(e.into());
        }
        return Ok(());
    }
    STATE.with(|state| {
        let Ok(state) = state else { return };
        let mut live = state.live.borrow_mut();
        while live.len() >= 128
            || live
                .front()
                .is_some_and(|(at, _)| at.elapsed() > Duration::from_secs(7 * 86400))
        {
            live.pop_front();
        }
        live.push_back((Instant::now(), toast));
    });
    Ok(())
}
