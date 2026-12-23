use crate::{
    Cmd,
    capture::{Bounds, Recorder, replay},
    friendly,
};
use anyhow::{Context, Result, bail};
use std::sync::Mutex;
#[cfg(target_os = "macos")]
use tauri::LogicalPosition;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, Wry,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
};

pub(crate) mod closing;
pub(crate) mod shortcuts;
#[cfg(target_os = "macos")]
pub(crate) mod titlebar;

#[derive(Clone, Copy, PartialEq, Default)]
enum Mode {
    #[default]
    Initial,
    Launcher,
    Workspace,
    Editor,
    Selection,
    Recording,
}

#[derive(Default)]
pub(crate) struct Shell {
    mode: Mutex<Mode>,
    close: Mutex<closing::Gate>,
    placements: Mutex<[Option<Placement>; 3]>,
    #[cfg(target_os = "macos")]
    controls: titlebar::Controls,
    #[cfg(target_os = "macos")]
    pending_frame: Mutex<Option<std::path::PathBuf>>,
}

#[derive(Clone, Copy)]
struct Placement {
    position: PhysicalPosition<i32>,
    size: LogicalSize<f64>,
}

impl Mode {
    fn placement(self) -> Option<usize> {
        match self {
            Mode::Launcher => Some(0),
            Mode::Workspace => Some(1),
            Mode::Editor => Some(2),
            _ => None,
        }
    }
}

impl Shell {
    // Keep a dragged launcher and a resized editor where the user left them.
    // Never retain an overlay size or move the app onto a disconnected monitor.
    fn remember(&self, win: &WebviewWindow, mode: Mode) {
        if let Some(index) = mode.placement()
            && !win.is_maximized().unwrap_or(true)
            && !win.is_minimized().unwrap_or(true)
            && !win.is_fullscreen().unwrap_or(true)
            && let (Ok(position), Ok(size), Ok(scale)) =
                (win.outer_position(), win.inner_size(), win.scale_factor())
        {
            self.placements.lock().unwrap()[index] = Some(Placement {
                position,
                size: size.to_logical(scale),
            });
        }
    }
    fn placement(&self, mode: Mode) -> Option<Placement> {
        self.placements.lock().unwrap()[mode.placement()?]
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Recording {
    Idle,
    Camera,
    Screen { bar: bool },
}

struct TrayControls {
    record: MenuItem<Wry>,
    replay: MenuItem<Wry>,
    toggle_replay: MenuItem<Wry>,
    shot: MenuItem<Wry>,
    library: MenuItem<Wry>,
    settings: MenuItem<Wry>,
    quit: MenuItem<Wry>,
    #[cfg(target_os = "macos")]
    live: LiveMenu,
}

#[cfg(target_os = "macos")]
struct LiveMenu {
    idle_menu: Menu<Wry>,
    menu: Menu<Wry>,
    pause: MenuItem<Wry>,
    state: Mutex<Recording>,
}

fn main(app: &AppHandle) -> Result<WebviewWindow> {
    app.get_webview_window("main")
        .context("Stillcut’s window is unavailable.")
}

fn focus(window: &WebviewWindow) -> Result<()> {
    if window.is_minimized()? {
        window.unminimize()?;
    }
    if !window.is_visible()? {
        window.show()?;
    }
    window.set_focus()?;
    Ok(())
}

pub fn hide(app: &AppHandle) -> Result<()> {
    main(app)?.hide()?;
    Ok(())
}

pub fn has_tray(app: &AppHandle) -> bool {
    app.try_state::<TrayControls>().is_some()
}

pub fn can_hide_to_tray(app: &AppHandle) -> bool {
    // GTK can create an indicator even when the desktop has no tray host.
    // Wayland may also have no global shortcut to restore a hidden window.
    !cfg!(target_os = "linux") && has_tray(app)
}

pub fn selecting(app: &AppHandle) -> bool {
    *app.state::<Shell>().mode.lock().unwrap() == Mode::Selection
}

// Only the installed, idle launcher offers a restart after a Settings change.
// Never interrupt a pending screen selection, take, replay buffer or editor.
#[tauri::command]
pub(crate) fn reopen_for_access(app: AppHandle) -> Cmd<()> {
    if !cfg!(target_os = "macos")
        || !std::env::current_exe().is_ok_and(|exe| {
            exe.ends_with("Contents/MacOS/stillcut-desktop")
                && !exe.starts_with("/Volumes")
                && !exe.iter().any(|part| part == "AppTranslocation")
        })
    {
        return Err("Open Stillcut from Applications.".into());
    }
    if *app.state::<Shell>().mode.lock().unwrap() != Mode::Launcher
        || app.state::<Recorder>().active()
        || replay::active(&app)
    {
        return Err("Finish your capture and turn off replay before reopening.".into());
    }
    app.request_restart();
    Ok(())
}

pub fn controls_excluded(app: &AppHandle) -> bool {
    #[cfg(target_os = "macos")]
    if let Some(items) = app.try_state::<TrayControls>() {
        return *items.live.state.lock().unwrap() == Recording::Screen { bar: true };
    }
    let _ = app;
    false
}

pub fn regular_window(app: &AppHandle) -> bool {
    app.state::<Shell>()
        .mode
        .lock()
        .is_ok_and(|mode| mode.placement().is_some())
}

/// Run on the capture worker, never on the event loop. Wait for the
/// compositor before opening a stream, including when resuming a take.
pub fn hide_for_video(app: &AppHandle) -> Result<()> {
    #[cfg(stillcut_mac_fixture)]
    if app.try_state::<crate::smoke::Hidden>().is_some() {
        return hide(app);
    }
    // Wayland compositors may ignore set_minimized, even after reporting a
    // loss of keyboard focus. Unmap before PipeWire opens. Another launch
    // routes to action("show") on this instance and restores the controls.
    if can_hide_to_tray(app) || crate::capture::wayland() {
        hide(app)?;
        if !cfg!(target_os = "macos") && selecting(app) {
            normal(app, Mode::Launcher, false)?;
        }
    } else {
        // Keep the controls reachable from the taskbar or window switcher.
        normal(app, Mode::Launcher, true)?;
        main(app)?.minimize()?;
    }
    let delay = if cfg!(target_os = "macos") { 35 } else { 160 };
    std::thread::sleep(std::time::Duration::from_millis(delay));
    Ok(())
}

pub fn restore(app: &AppHandle) -> Result<()> {
    normal(app, Mode::Launcher, true)
}

pub fn edit_recording(app: &AppHandle) -> Result<()> {
    // Reveal the correct surface even when Stop came from the system menu
    // and the webview is hidden. React's next layout("editor") is idempotent.
    normal(app, Mode::Editor, true)
}

fn normal(app: &AppHandle, mode: Mode, show: bool) -> Result<()> {
    #[cfg(debug_assertions)]
    let show = show && app.try_state::<crate::smoke::Hidden>().is_none();
    let win = main(app)?;
    let shell = app.state::<Shell>();
    #[cfg(target_os = "macos")]
    shell.pending_frame.lock().unwrap().take();
    let prev = *shell.mode.lock().unwrap();
    if prev != mode {
        shell.close.lock().unwrap().cancel();
        shell.remember(&win, prev);
        // Wayland owns top-level window placement. Resizing a floating
        // launcher in place can leave half the editor beyond the output.
        // Remap the sized surface so the compositor places it afresh.
        #[cfg(target_os = "linux")]
        let remap = show && crate::capture::wayland() && win.is_visible()?;
        if matches!(prev, Mode::Recording | Mode::Selection) {
            if prev == Mode::Selection {
                #[cfg(target_os = "macos")]
                {
                    let _ = win.set_simple_fullscreen(false);
                }
                #[cfg(not(target_os = "macos"))]
                {
                    let _ = win.set_fullscreen(false);
                }
            }
            let _ = win.set_visible_on_all_workspaces(false);
            win.set_always_on_top(false)?;
            win.set_decorations(true)?;
            #[cfg(target_os = "macos")]
            win.set_title_bar_style(tauri::TitleBarStyle::Overlay)?;
            win.set_resizable(true)?;
            let _ = win.set_shadow(true);
        }
        let (w, h, min_w, min_h): (f64, f64, f64, f64) = match mode {
            Mode::Workspace => (1170., 780., 720., 480.),
            Mode::Editor => (1440., 920., 820., 540.),
            _ => (420., 536., 360., 430.),
        };
        let previous = shell.placement(mode).and_then(|saved| {
            let monitor = win.available_monitors().ok()?.into_iter().find(|monitor| {
                let area = monitor.work_area();
                let x = i64::from(saved.position.x) - i64::from(area.position.x);
                let y = i64::from(saved.position.y) - i64::from(area.position.y);
                x >= 0
                    && y >= 0
                    && x + 120 <= i64::from(area.size.width)
                    && y + 60 <= i64::from(area.size.height)
            })?;
            Some((saved, monitor))
        });
        let (w, h, area) = if let Some((saved, monitor)) = &previous {
            (
                saved.size.width.max(min_w),
                saved.size.height.max(min_h),
                Some(monitor.clone()),
            )
        } else {
            (w, h, win.current_monitor()?.or(win.primary_monitor()?))
        };
        let (w, h) = if let Some(display) = area {
            let logical: LogicalSize<f64> =
                display.work_area().size.to_logical(display.scale_factor());
            (
                w.min((logical.width - 24.).max(320.)),
                h.min((logical.height - 48.).max(300.)),
            )
        } else {
            (w, h)
        };
        if win.is_maximized()? {
            win.unmaximize()?;
        }
        win.set_min_size(Some(LogicalSize::new(min_w.min(w), min_h.min(h))))?;
        #[cfg(target_os = "linux")]
        if remap {
            win.hide()?;
        }
        let resize = win.set_size(LogicalSize::new(w, h));
        #[cfg(target_os = "linux")]
        if remap {
            win.show()?;
        }
        resize?;
        let can_place = !crate::capture::wayland();
        if let Some((saved, monitor)) = previous.filter(|_| can_place) {
            let area = monitor.work_area();
            let extent: PhysicalSize<u32> =
                LogicalSize::new(w, h).to_physical(monitor.scale_factor());
            let x = saved
                .position
                .x
                .min(area.position.x + area.size.width.saturating_sub(extent.width) as i32);
            let y = saved
                .position
                .y
                .min(area.position.y + area.size.height.saturating_sub(extent.height) as i32);
            win.set_position(PhysicalPosition::new(x, y))?;
        } else if can_place {
            win.center()?;
        }
        *shell.mode.lock().unwrap() = mode;
    }
    if show {
        focus(&win)?;
    }
    #[cfg(target_os = "macos")]
    titlebar::schedule(app);
    Ok(())
}

#[tauri::command]
pub(crate) async fn layout(app: AppHandle, mode: String) -> Cmd<()> {
    if app.state::<Recorder>().recording() {
        return Ok(());
    }
    let mode = match mode.as_str() {
        "launcher" => Mode::Launcher,
        "workspace" => Mode::Workspace,
        "editor" => Mode::Editor,
        _ => return Err("Unknown layout.".into()),
    };
    friendly(normal(&app, mode, true))
}

fn frameless(app: &AppHandle, mode: Mode) -> Result<WebviewWindow> {
    app.state::<Shell>().close.lock().unwrap().cancel();
    let win = main(app)?;
    let shell = app.state::<Shell>();
    let prev = *shell.mode.lock().unwrap();
    shell.remember(&win, prev);
    *shell.mode.lock().unwrap() = mode;
    if prev == Mode::Selection {
        #[cfg(target_os = "macos")]
        {
            let _ = win.set_simple_fullscreen(false);
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = win.set_fullscreen(false);
        }
    }
    if win.is_maximized()? {
        win.unmaximize()?;
    }
    win.set_min_size(None::<LogicalSize<f64>>)?;
    // GTK pins a non-resizable Wayland surface to the old launcher size
    // even after the compositor grants a fullscreen configure event.
    // Let GTK accept that event so the picker covers the whole display.
    win.set_resizable(mode == Mode::Selection && crate::capture::wayland())?;
    win.set_decorations(false)?;
    win.set_always_on_top(true)?;
    let _ = win.set_shadow(mode == Mode::Recording);
    Ok(win)
}

// A hidden Mac webview can decode the PNG while its new frame is laid out.
// Reveal the picker once that image is ready, not a full-screen flash of the
// launcher. A late decode from an earlier capture must not reveal a new one.
#[cfg(target_os = "macos")]
fn present_frame(app: &AppHandle, path: &std::path::Path) -> Result<()> {
    let shell = app.state::<Shell>();
    let pending = shell.pending_frame.lock().unwrap().take_if(|p| p == path);
    if pending.is_some() && selecting(app) {
        let win = main(app)?;
        focus(&win)?;
        win.set_simple_fullscreen(true)?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub(crate) async fn frame_ready(app: AppHandle, path: std::path::PathBuf) -> Cmd<()> {
    friendly(present_frame(&app, &path))
}

pub(crate) fn select(app: &AppHandle, display: Bounds, _frame: &std::path::Path) -> Result<()> {
    let win = frameless(app, Mode::Selection)?;
    #[cfg(target_os = "macos")]
    {
        win.set_size(LogicalSize::new(display.width, display.height))?;
        win.set_position(LogicalPosition::new(display.x, display.y))?;
        let frame = _frame.to_owned();
        *app.state::<Shell>().pending_frame.lock().unwrap() = Some(frame.clone());
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            // Do not strand an invisible app if the webview is throttled by
            // macOS. The normal decoded-image path has no fixed wait.
            tokio::time::sleep(std::time::Duration::from_millis(650)).await;
            if present_frame(&app, &frame).is_err() {
                let _ = restore(&app);
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        win.set_size(PhysicalSize::new(display.width, display.height))?;
        win.set_position(PhysicalPosition::new(display.x, display.y))?;
        focus(&win)?;
        win.set_fullscreen(true)?;
    }
    Ok(())
}

fn show_bar(app: &AppHandle) -> Result<()> {
    let win = frameless(app, Mode::Recording)?;
    let _ = win.set_visible_on_all_workspaces(true);
    win.set_size(LogicalSize::new(286., 56.))?;
    if let Some(display) = win.current_monitor()?.or(win.primary_monitor()?) {
        let area = display.work_area();
        let size: PhysicalSize<u32> =
            LogicalSize::new(286., 80.).to_physical(display.scale_factor());
        let x = area.position.x + area.size.width.saturating_sub(size.width) as i32 / 2;
        let y = area.position.y + area.size.height.saturating_sub(size.height) as i32;
        win.set_position(PhysicalPosition::new(x, y))?;
    } else {
        win.center()?;
    }
    win.show()?;
    Ok(())
}

pub(crate) fn recording(app: &AppHandle, state: Recording) -> Result<()> {
    let active = state != Recording::Idle;
    if let Some(items) = app.try_state::<TrayControls>() {
        #[cfg(target_os = "macos")]
        {
            *items.live.state.lock().unwrap() = state;
            if let Some(tray) = app.tray_by_id("stillcut") {
                if matches!(state, Recording::Screen { .. }) {
                    items.live.pause.set_text("Pause recording")?;
                    tray.set_menu(Some(items.live.menu.clone()))?;
                } else {
                    tray.set_menu(Some(items.live.idle_menu.clone()))?;
                }
            }
        }
        items.record.set_text(if active {
            "Stop recording"
        } else {
            "Record screen"
        })?;
        for entry in [&items.shot, &items.library, &items.settings, &items.quit] {
            let _ = entry.set_enabled(!active);
        }
        let _ = items.toggle_replay.set_enabled(!active);
    }
    if let Some(tray) = app.tray_by_id("stillcut") {
        let _ = tray.set_tooltip(Some(if active {
            "Stillcut is recording"
        } else {
            "Stillcut"
        }));
        #[cfg(target_os = "macos")]
        let _ = tray.set_title(Some(match state {
            Recording::Idle => "",
            Recording::Camera => "●",
            Recording::Screen { .. } => "● 00:00",
        }));
    }
    if state == (Recording::Screen { bar: true }) {
        show_bar(app)?;
    }
    Ok(())
}

#[cfg(any(test, target_os = "macos"))]
fn clock_title(seconds: u64, paused: bool) -> String {
    let mark = if paused { "Ⅱ" } else { "●" };
    let (minutes, seconds) = (seconds / 60, seconds % 60);
    if minutes < 60 {
        format!("{mark} {minutes:02}:{seconds:02}")
    } else {
        format!("{mark} {}:{:02}:{seconds:02}", minutes / 60, minutes % 60)
    }
}

#[cfg(target_os = "macos")]
pub fn finishing(app: &AppHandle) {
    // Segment joining and camera composition may outlive the stream.
    // Keep feedback in the menu bar without showing any recording controls.
    if let Some(tray) = app.tray_by_id("stillcut") {
        let _ = tray.set_title(Some("Finishing…"));
        let _ = tray.set_tooltip(Some("Finishing recording"));
    }
}

#[cfg(target_os = "macos")]
pub fn recording_progress(app: &AppHandle, seconds: u64, paused: bool, changed: bool) {
    // Never block pointer sampling or the stream watchdog on AppKit.
    let host = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(items) = host.try_state::<TrayControls>() else {
            return;
        };
        if !matches!(*items.live.state.lock().unwrap(), Recording::Screen { .. })
            || !host.state::<Recorder>().recording()
        {
            return;
        }
        if changed {
            let _ = items.live.pause.set_text(if paused {
                "Resume recording"
            } else {
                "Pause recording"
            });
        }
        if let Some(tray) = host.tray_by_id("stillcut") {
            let _ = tray.set_title(Some(clock_title(seconds, paused)));
        }
    });
}

pub(crate) fn replaying(app: &AppHandle, seconds: Option<u32>) -> Result<()> {
    let active = seconds.is_some();
    if let Some(items) = app.try_state::<TrayControls>() {
        items.toggle_replay.set_text(if active {
            "Turn off Instant replay"
        } else {
            "Instant replay…"
        })?;
        items.replay.set_enabled(active)?;
        items.record.set_enabled(!active)?;
        if let Some(length) = seconds {
            items
                .replay
                .set_text(format!("Save last {length} seconds"))?;
        } else {
            items.replay.set_text("Save replay")?;
        }
    }
    if let Some(tray) = app.tray_by_id("stillcut") {
        let _ = tray.set_tooltip(Some(if active {
            "Stillcut · Instant replay is on"
        } else {
            "Stillcut"
        }));
        #[cfg(target_os = "macos")]
        let _ = tray.set_title(Some(if active { "↺" } else { "" }));
    }
    Ok(())
}

pub(crate) fn action(app: &AppHandle, requested: &str) {
    let Some(recorder) = app.try_state::<Recorder>() else {
        return;
    };
    if matches!(requested, "record" | "stop") && recorder.cancel_countdown() {
        return;
    }
    let recording = recorder.recording();
    if replay::active(app) {
        match requested {
            "replay" => return replay::shortcut(app),
            "toggle-replay" => {
                replay::stop(app, false);
                return;
            }
            _ => {}
        }
    }
    let action = match requested {
        "record" | "stop" if recording => "stop",
        "pause" if recording => "pause",
        "show" if recording || selecting(app) => {
            #[cfg(target_os = "macos")]
            if recording
                && app.try_state::<TrayControls>().is_some_and(|items| {
                    *items.live.state.lock().unwrap() == (Recording::Screen { bar: false })
                })
                && app
                    .state::<Shell>()
                    .mode
                    .lock()
                    .is_ok_and(|m| *m != Mode::Recording)
            {
                let _ = show_bar(app);
            }
            if let Ok(win) = main(app) {
                let _ = focus(&win);
            }
            return;
        }
        _ if recorder.active() => return,
        "quit" => {
            app.exit(0);
            return;
        }
        "show" | "record" | "stop" | "screenshot" | "display" | "replay" | "toggle-replay"
        | "library" | "settings" => requested,
        _ => return,
    };
    // A global area shortcut can capture the foreground app without first
    // stealing focus or briefly flashing the hidden launcher.
    let quick_shot = matches!(action, "screenshot" | "display")
        && *app.state::<Shell>().mode.lock().unwrap() == Mode::Launcher;
    if !matches!(action, "stop" | "pause")
        && !quick_shot
        && let Ok(win) = main(app)
    {
        let _ = focus(&win);
    }
    let _ = app.emit("stillcut-action", action);
}

pub(crate) fn install(app: &AppHandle) -> Result<()> {
    #[cfg(target_os = "macos")]
    titlebar::install(app)?;
    shortcuts::install(app);
    let label = |id: &str, title: &str| MenuItem::with_id(app, id, title, true, None::<&str>);
    let show = label("show", "Open Stillcut")?;
    let shot = label("screenshot", "Take screenshot")?;
    let record = label("record", "Record screen")?;
    let replay = label("replay", "Save replay")?;
    replay.set_enabled(false)?;
    let toggle_replay = label("toggle-replay", "Instant replay…")?;
    let library = label("library", "Library")?;
    let settings = label("settings", "Settings")?;
    let quit = label("quit", "Quit Stillcut")?;
    let first = PredefinedMenuItem::separator(app)?;
    let second = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(
        app,
        &[
            &show,
            &first,
            &shot,
            &record,
            &toggle_replay,
            &replay,
            &library,
            &settings,
            &second,
            &quit,
        ],
    )?;
    #[cfg(target_os = "macos")]
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/TrayTemplate.png"))?;
    #[cfg(not(target_os = "macos"))]
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/32x32.png"))?;
    let tray = TrayIconBuilder::with_id("stillcut");
    #[cfg(target_os = "macos")]
    let tray = tray.icon_templated(icon);
    #[cfg(not(target_os = "macos"))]
    let tray = tray.icon(icon);
    let tray = tray
        .tooltip("Stillcut")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| action(app, event.id.as_ref()))
        .build(app);
    if let Err(e) = tray {
        if !cfg!(target_os = "linux") {
            bail!("Cannot create Stillcut tray controls: {e}");
        }
        eprintln!("No tray available. Use the Stillcut window and shortcuts.");
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    let live = {
        let stop = label("stop", "Stop recording")?;
        let pause = label("pause", "Pause recording")?;
        let open = label("show", "Show recording controls")?;
        LiveMenu {
            idle_menu: menu,
            menu: Menu::with_items(app, &[&stop, &pause, &open])?,
            pause,
            state: Mutex::new(Recording::Idle),
        }
    };
    app.manage(TrayControls {
        #[cfg(target_os = "macos")]
        live,
        record,
        replay,
        toggle_replay,
        shot,
        library,
        settings,
        quit,
    });
    Ok(())
}

#[cfg(test)]
#[test]
fn recording_menu_clock_has_stable_width_and_never_wraps_at_the_hour() {
    assert_eq!(clock_title(0, false), "● 00:00");
    assert_eq!(clock_title(123, true), "Ⅱ 02:03");
    assert_eq!(clock_title(3599, false), "● 59:59");
    assert_eq!(clock_title(3600, false), "● 1:00:00");
    assert_eq!(clock_title(14400, true), "Ⅱ 4:00:00");
}
