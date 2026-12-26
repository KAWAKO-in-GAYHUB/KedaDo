use crate::toast::MainAction;
use crate::{desktop, Store};
use std::{collections::VecDeque, sync::Mutex};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Default)]
struct CloseState {
    ready: bool,
    actions: VecDeque<MainAction>,
    delivering: bool,
    serial: u64,
    pending: Option<Request>,
}
struct Request {
    id: u64,
    exit: bool,
    waiting: bool,
}
impl CloseState {
    fn begin(&mut self, exit: bool) -> Option<u64> {
        self.serial += 1;
        self.pending = None;
        if !self.ready {
            return None;
        }
        self.pending = Some(Request {
            id: self.serial,
            exit,
            waiting: true,
        });
        Some(self.serial)
    }
    fn defer(&mut self, id: u64) -> bool {
        if let Some(req) = self.pending.as_mut().filter(|req| req.id == id) {
            req.waiting = false;
            return true;
        }
        false
    }
    fn finish(&mut self, id: u64, timeout: bool) -> Option<bool> {
        let request = self.pending.as_ref()?;
        if request.id != id || (timeout && !request.waiting) {
            return None;
        }
        self.pending.take().map(|r| r.exit)
    }
}
#[derive(Default)]
pub struct Lifecycle(Mutex<CloseState>);
fn update<T>(app: &AppHandle, f: impl FnOnce(&mut CloseState) -> T) -> T {
    let state = app.state::<Lifecycle>();
    let mut guard = state.0.lock().unwrap_or_else(|e| e.into_inner());
    f(&mut guard)
}
fn execute(app: &AppHandle, exit: bool) {
    let direct = exit
        || app.try_state::<Store>().is_some_and(|store| {
            store
                .lock()
                .and_then(|db| crate::db::meta(&db, "exit_on_close"))
                .is_ok_and(|v| v == "1")
        });
    if direct {
        app.exit(0)
    } else if let Some(win) = app.get_webview_window("main") {
        let _ = win.hide();
    }
}
fn resolve(app: &AppHandle, id: u64, timeout: bool) {
    if let Some(exit) = update(app, |s| s.finish(id, timeout)) {
        execute(app, exit);
    }
}
pub fn request(app: &AppHandle, exit: bool) {
    let Some(id) = update(app, |s| s.begin(exit)) else {
        return execute(app, exit);
    };
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(2));
        resolve(&handle, id, true)
    });
    if app.emit_to("main", "kedado://close", id).is_err() {
        resolve(app, id, true);
    }
}
impl CloseState {
    fn next_action(&mut self) -> Option<MainAction> {
        if !self.ready || self.delivering {
            return None;
        }
        let next = self.actions.pop_front()?;
        self.delivering = true;
        Some(next)
    }
    fn sent(&mut self, retry: Option<MainAction>) {
        self.delivering = false;
        if let Some(action) = retry {
            self.actions.push_front(action);
            self.ready = false;
        }
    }
}
fn replay(app: &AppHandle) {
    while let Some(action) = update(app, CloseState::next_action) {
        let result = app.emit_to("main", "kedado://toast-action", &action);
        update(app, |s| s.sent(result.err().map(|_| action)));
    }
}
pub fn ready(app: &AppHandle, ready: bool) {
    update(app, |s| s.ready = ready);
    if ready {
        replay(app);
    }
}
#[cfg(target_os = "windows")]
pub fn dispatch(app: &AppHandle, action: MainAction) {
    update(app, |s| s.actions.push_back(action));
    replay(app);
}
pub fn reply(app: &AppHandle, id: u64, defer: bool) {
    if defer {
        if update(app, |s| s.defer(id)) {
            desktop::show_main(app);
        }
    } else {
        resolve(app, id, false)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fallback_and_stale_replies() {
        let mut s = CloseState::default();
        assert_eq!(s.begin(false), None);
        assert_eq!(s.begin(true), None);
        s.ready = true;
        let first = s.begin(false).unwrap();
        let second = s.begin(true).unwrap();
        assert_eq!(s.finish(first, true), None);
        assert_eq!(s.finish(second, true), Some(true));
        assert_eq!(s.finish(second, false), None);
        let third = s.begin(false).unwrap();
        assert_eq!(s.finish(third, false), Some(false));
        assert_eq!(s.finish(third, true), None);
    }
    #[test]
    fn failed_draft_defers_until_user_discards() {
        let mut s = CloseState {
            ready: true,
            ..Default::default()
        };
        let id = s.begin(true).unwrap();
        s.defer(id);
        assert_eq!(s.finish(id, true), None);
        assert_eq!(s.finish(id, false), Some(true));
    }

    #[test]
    fn toast_actions_wait_for_ready_and_replay_in_order() {
        let mut state = CloseState::default();
        for action in ["complete", "details"] {
            state.actions.push_back(MainAction {
                action,
                target: None,
            });
        }
        assert!(state.next_action().is_none());
        state.ready = true;
        let action = state.next_action().unwrap();
        assert_eq!(action.action, "complete");
        assert!(state.next_action().is_none());
        state.sent(Some(action));
        assert!(state.next_action().is_none());
        state.ready = true;
        assert_eq!(state.next_action().unwrap().action, "complete");
        state.sent(None);
        assert_eq!(state.next_action().unwrap().action, "details");
        state.sent(None);
        assert!(state.next_action().is_none());
    }
}
