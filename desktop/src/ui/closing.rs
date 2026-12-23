//! Native close and quit requests can arrive between an edit and the
//! debounced autosave. Keep the webview alive through the local transaction.
use super::{Mode, Shell, can_hide_to_tray, focus, main};
use crate::{Cmd, capture::Recorder, friendly};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Intent {
    Close,
    Quit,
}

#[derive(Default)]
pub(super) struct Gate {
    serial: u32,
    pending: Option<(Instant, Intent)>,
}

impl Gate {
    // Coalesce impatient clicks. A quit supersedes a pending close. After a
    // renderer reload a fresh request can replace an unanswered ticket.
    fn begin(&mut self, now: Instant, intent: Intent) -> Option<u32> {
        if let Some((started, active)) = &mut self.pending
            && now.duration_since(*started) < Duration::from_secs(12)
        {
            if intent == Intent::Quit {
                *active = intent;
            }
            return None;
        }
        self.serial = self.serial.wrapping_add(1);
        self.pending = Some((now, intent));
        Some(self.serial)
    }

    fn finish(&mut self, ticket: u32) -> Option<Intent> {
        if ticket != self.serial {
            return None;
        }
        self.pending.take().map(|(_, intent)| intent)
    }

    pub(super) fn cancel(&mut self) {
        self.pending = None;
    }
}

pub(crate) fn defer(app: &AppHandle, intent: Intent) -> bool {
    let shell = app.state::<Shell>();
    if *shell.mode.lock().unwrap() != Mode::Editor || main(app).is_err() {
        return false;
    }
    let request = shell.close.lock().unwrap().begin(Instant::now(), intent);
    if let Some(ticket) = request
        && app
            .emit_to("main", "stillcut-action", format!("close/{ticket}"))
            .is_err()
    {
        shell.close.lock().unwrap().finish(ticket);
        if let Ok(window) = main(app) {
            let _ = focus(&window);
        }
    }
    true
}

#[cfg(debug_assertions)]
pub(crate) fn pending(app: &AppHandle) -> bool {
    app.state::<Shell>().close.lock().unwrap().pending.is_some()
}

#[tauri::command]
pub(crate) fn finish_close(app: AppHandle, ticket: u32, saved: bool) -> Cmd<()> {
    let shell = app.state::<Shell>();
    let action = shell.close.lock().unwrap().finish(ticket);
    let Some(action) = action else { return Ok(()) };
    if *shell.mode.lock().unwrap() != Mode::Editor || app.state::<Recorder>().active() {
        return Ok(());
    }
    #[cfg(debug_assertions)]
    if app.try_state::<crate::smoke::Hidden>().is_some() {
        // The isolated test host checks storage before proceeding with the
        // next interaction. Never reveal or destroy its private test window.
        return Ok(());
    }
    let window = friendly(main(&app))?;
    if !saved {
        return friendly(focus(&window));
    }
    if action == Intent::Close && can_hide_to_tray(&app) {
        return window.hide().map_err(|e| e.to_string());
    }
    // A programmatic exit, or destroying the last window, may itself
    // generate ExitRequested. The acknowledged editor has already flushed.
    *shell.mode.lock().unwrap() = Mode::Initial;
    if action == Intent::Quit {
        app.exit(0);
    } else if let Err(e) = window.destroy() {
        *shell.mode.lock().unwrap() = Mode::Editor;
        return Err(e.to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_current_request_can_close_a_window() {
        let now = Instant::now();
        let mut gate = Gate::default();
        assert_eq!(gate.finish(0), None);
        let id = gate.begin(now, Intent::Close).unwrap();
        assert_eq!(gate.begin(now, Intent::Close), None);
        assert_eq!(gate.begin(now, Intent::Quit), None);
        assert_eq!(gate.finish(id + 1), None);
        assert_eq!(gate.finish(id), Some(Intent::Quit));
        assert_eq!(gate.finish(id), None);
        let old = gate.begin(now, Intent::Quit).unwrap();
        let new = gate
            .begin(now + Duration::from_secs(13), Intent::Close)
            .unwrap();
        assert_eq!(gate.finish(old), None);
        assert_eq!(gate.finish(new), Some(Intent::Close));
        let id = gate.begin(now, Intent::Close).unwrap();
        gate.cancel();
        assert_eq!(gate.finish(id), None);
    }
}
