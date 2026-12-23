//! Native capture has no webview frame loop. The UI requests a still, or
//! starts a stream to a private file and eventually receives its path.
#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
use mac as os;
#[cfg(stillcut_mac_fixture)]
pub(crate) use mac::fixture;
#[cfg_attr(all(target_os = "macos", test), allow(dead_code))]
mod camera;
mod countdown;
#[cfg(any(not(target_os = "macos"), test))]
mod encode;
#[cfg(any(windows, test))]
mod loopback;
#[cfg(target_os = "macos")]
mod mac_camera;
#[cfg(any(not(target_os = "macos"), test))]
#[cfg_attr(all(target_os = "macos", test), allow(dead_code))]
mod system;
#[cfg(not(target_os = "macos"))]
use system as os;
mod pointer;
pub(crate) mod replay;
#[cfg(target_os = "macos")]
mod replay_mac;
#[cfg(any(not(target_os = "macos"), test))]
#[cfg_attr(all(target_os = "macos", test), allow(dead_code))]
mod replay_system;
mod session;
mod stitch;
use session::{Anchor, Control, Session, process};

use crate::{
    Cmd,
    files::{Work, private_file},
    friendly, ui,
};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use image::{
    ImageEncoder, RgbaImage,
    codecs::{
        jpeg::JpegEncoder,
        png::{CompressionType, FilterType, PngEncoder},
    },
};
use serde::{Deserialize, Serialize};
use std::{
    io::BufWriter,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum DisplaySession {
    Direct,
    Wayland,
    // Without an explicit session type XCap probes the named socket and
    // otherwise falls back to X11. Require a live socket before enumeration.
    WaylandByName,
}

fn classify_session(session: &str, inherited: bool, named: bool) -> DisplaySession {
    if session.eq_ignore_ascii_case("x11") {
        DisplaySession::Direct
    } else if session.eq_ignore_ascii_case("wayland") || inherited {
        DisplaySession::Wayland
    } else if named {
        DisplaySession::WaylandByName
    } else {
        DisplaySession::Direct
    }
}

fn display_session() -> DisplaySession {
    if !cfg!(target_os = "linux") {
        return DisplaySession::Direct;
    }
    // XCap takes ownership of an inherited WAYLAND_SOCKET and unsets it.
    // Keep the encoder, hotkeys and all later takes on the same backend.
    static SESSION: std::sync::OnceLock<DisplaySession> = std::sync::OnceLock::new();
    *SESSION.get_or_init(|| {
        classify_session(
            &std::env::var("XDG_SESSION_TYPE").unwrap_or_default(),
            std::env::var_os("WAYLAND_SOCKET").is_some(),
            std::env::var_os("WAYLAND_DISPLAY").is_some_and(|s| !s.is_empty()),
        )
    })
}

pub(crate) fn wayland() -> bool {
    display_session() != DisplaySession::Direct
}

const WAYLAND_WINDOW: &str =
    "On Wayland, record a display or an area. For single-window recording, open the web app.";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Capabilities {
    platform: &'static str,
    max_fps: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    refresh_rate: Option<u32>,
    // Software capture reads every source pixel before scaling. These
    // optional values let the launcher estimate Auto without opening a stream.
    #[serde(skip_serializing_if = "Option::is_none")]
    auto_pixel_budget: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    primary_pixels: Option<u64>,
    wayland: bool,
    requires_display_selection: bool,
    supports_window_recording: bool,
    supports_quality: bool,
    supports_camera_overlay: bool,
    supports_mic: bool,
    supports_system_audio: bool,
    supports_pause: bool,
    recording_bar: bool,
    supports_auto_zoom: bool,
    supports_click_points: bool,
    supports_cursor_path: bool,
    supports_cursor_toggle: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Source {
    id: String,
    kind: &'static str,
    name: String,
    width: u32,
    height: u32,
    primary: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    refresh_rate: Option<u32>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Quality {
    Compact,
    #[default]
    Balanced,
    High,
}

// A nominal 59.94 Hz display should allow the 60 fps setting. Zero and
// implausible mode values are common on virtual and variable-rate outputs.
fn refresh_hz(value: f64) -> Option<u32> {
    let hz = value.round();
    (10.0..=1000.0).contains(&hz).then_some(hz as u32)
}

fn recording_fps(request: u32, refresh: Option<u32>, max_fps: u32, height: u32) -> u32 {
    // Auto follows the selected source. Above 1440p keep the encoder at or
    // below 4K60, even when the display itself can update much faster.
    let ceiling = max_fps.min(if height > 1440 { 60 } else { 120 });
    let requested = if request == 0 {
        refresh.unwrap_or(60)
    } else {
        request.max(10)
    };
    requested.min(ceiling).min(refresh.unwrap_or(ceiling))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Target {
    Primary,
    Display(u32),
    Window(u32),
}

impl Target {
    fn parse(id: &str) -> Result<Self> {
        if id == "primary" {
            return Ok(Self::Primary);
        }
        #[cfg(target_os = "macos")]
        match id {
            "picker:display" => return Ok(Self::Display(0)),
            "picker:window" => return Ok(Self::Window(0)),
            _ => {}
        }
        let Some((kind, n)) = id.split_once(':') else {
            bail!("Choose a display or window.")
        };
        let n = n.parse::<u32>().context("Choose a valid source.")?;
        // Zero on macOS is reserved for an explicit, one-use system picker.
        #[cfg(target_os = "macos")]
        ensure!(n != 0, "Choose a valid source.");
        match kind {
            "display" => Ok(Self::Display(n)),
            "window" => Ok(Self::Window(n)),
            _ => bail!("Unknown capture source."),
        }
    }
}

#[derive(Deserialize, Clone, Copy, Debug)]
pub(crate) struct Region {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl Bounds {
    fn crop(self, region: Option<Region>) -> Result<Bounds> {
        let Some(r) = region else { return Ok(self) };
        ensure!(
            r.x >= 0.
                && r.y >= 0.
                && r.width > 0.
                && r.height > 0.
                && r.x + r.width <= 1.000_001
                && r.y + r.height <= 1.000_001,
            "Select an area within the display."
        );
        // Round both edges inward so the surrounding pixels stay private.
        let left = (r.x * self.width as f64 - 1e-6).ceil() as i32;
        let top = (r.y * self.height as f64 - 1e-6).ceil() as i32;
        let width = ((r.x + r.width) * self.width as f64 + 1e-6).floor() as i32 - left;
        let height = ((r.y + r.height) * self.height as f64 + 1e-6).floor() as i32 - top;
        ensure!(width >= 8 && height >= 8, "Choose a larger area.");
        Ok(Self {
            x: self.x + left,
            y: self.y + top,
            width: width as u32,
            height: height as u32,
        })
    }
}

fn video_size(w: u32, h: u32, quality: u32) -> Result<(u32, u32)> {
    ensure!(w >= 8 && h >= 8, "Choose a larger capture area.");
    let (long, short) = (
        3840_f64.min(quality as f64 * 16. / 9.),
        2160_f64.min(quality as f64),
    );
    let (max_w, max_h) = if w >= h { (long, short) } else { (short, long) };
    let scale = (max_w / w as f64).min(max_h / h as f64).min(1.);
    let even = |v: u32| ((v as f64 * scale).round() as u32 & !1).max(2);
    Ok((even(w), even(h)))
}

pub(crate) struct Still {
    pixels: RgbaImage,
    display: Bounds,
    resolved: Target,
}

struct Selection {
    requested: Target,
    resolved: Target,
    display: Bounds,
    frame_path: PathBuf,
    #[cfg(target_os = "macos")]
    picked: Option<mac::Capture>,
}

#[tauri::command]
pub(crate) async fn capture_caps(_app: AppHandle) -> Capabilities {
    let mut caps = os::caps();
    // The isolated smoke test has no access to live display metadata.
    #[cfg(debug_assertions)]
    if _app.try_state::<crate::smoke::Hidden>().is_some() {
        return caps;
    }
    #[cfg(target_os = "macos")]
    {
        caps.refresh_rate = mac::primary_refresh(&_app).await;
    }
    #[cfg(not(target_os = "macos"))]
    {
        (
            caps.refresh_rate,
            caps.primary_pixels,
            caps.requires_display_selection,
        ) = system::primary_timing().await;
    }
    caps
}

#[tauri::command]
pub(crate) async fn capture_sources(
    _app: AppHandle,
    include_windows: Option<bool>,
) -> Cmd<Vec<Source>> {
    let include_windows = include_windows.unwrap_or(true);
    #[cfg(target_os = "macos")]
    let query = {
        let rates = mac::screen_rates(&_app).await;
        move || friendly(mac::sources(&rates, include_windows))
    };
    #[cfg(not(target_os = "macos"))]
    let query = move || friendly(system::sources(include_windows));
    tauri::async_runtime::spawn_blocking(query)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn capture_preview(id: String) -> Cmd<String> {
    tauri::async_runtime::spawn_blocking(move || {
        friendly((|| {
            let Still { pixels, .. } = os::screenshot(Target::parse(&id)?, true)?;
            let mut bytes = Vec::new();
            let image = image::DynamicImage::ImageRgba8(pixels).into_rgb8();
            JpegEncoder::new_with_quality(&mut bytes, 82).encode_image(&image)?;
            Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)))
        })())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Default)]
pub(crate) struct Recorder {
    busy: AtomicBool,
    camera: AtomicBool,
    countdown: countdown::Countdown,
    selection: Mutex<Option<Selection>>,
    session: Mutex<Option<Session>>,
}

impl Recorder {
    // Drop a one-use area grant as soon as the corresponding region UI is
    // cancelled. A late cleanup must never revoke a newer selection.
    pub(crate) fn forget_selection(&self, path: &Path) {
        let mut current = self.selection.lock().unwrap();
        if current.as_ref().is_some_and(|s| s.frame_path == path) {
            *current = None
        }
    }
    pub fn recording(&self) -> bool {
        self.camera.load(Ordering::Acquire) || self.session.lock().unwrap().is_some()
    }
    pub fn active(&self) -> bool {
        self.busy.load(Ordering::Acquire)
    }
    pub fn cancel_countdown(&self) -> bool {
        self.countdown.cancel()
    }
    pub(crate) fn begin(&self) -> Result<Claim<'_>> {
        ensure!(
            !self.busy.swap(true, Ordering::AcqRel),
            "A capture is already in progress."
        );
        Ok(Claim(Some(&self.busy)))
    }
}
pub(crate) struct Claim<'a>(Option<&'a AtomicBool>);
impl Claim<'_> {
    // The corresponding camera or screen stop command now owns the slot.
    fn retain(mut self) {
        self.0 = None;
    }
}
impl Drop for Claim<'_> {
    fn drop(&mut self) {
        if let Some(flag) = self.0 {
            flag.store(false, Ordering::Release);
        }
    }
}

// A camera-only recording uses getUserMedia in the local webview. Keep the
// tray, shortcuts and window close behavior synchronized with the stream.
#[tauri::command]
pub(crate) async fn camera_activity(app: AppHandle, active: bool) -> Cmd<()> {
    let recorder = app.state::<Recorder>();
    if active {
        let claim = friendly(recorder.begin())?;
        if replay::active(&app) {
            return Err("Turn off Instant replay before recording.".into());
        }
        friendly(ui::recording(&app, ui::Recording::Camera))?;
        recorder.camera.store(true, Ordering::Release);
        claim.retain();
    } else if recorder.camera.swap(false, Ordering::AcqRel) {
        let _release = Claim(Some(&recorder.busy));
        friendly(ui::recording(&app, ui::Recording::Idle))?;
    }
    Ok(())
}

fn png(path: &Path, pixels: &RgbaImage) -> Result<()> {
    use std::io::Write;
    let mut dst = BufWriter::with_capacity(128 * 1024, private_file(path)?);
    let encoder = PngEncoder::new_with_quality(&mut dst, CompressionType::Fast, FilterType::Sub);
    encoder.write_image(
        pixels,
        pixels.width(),
        pixels.height(),
        image::ExtendedColorType::Rgba8,
    )?;
    dst.flush()?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn screenshot(
    app: AppHandle,
    recorder: State<'_, Recorder>,
    work: State<'_, Work>,
    id: String,
    overlay: bool,
    recording: Option<bool>,
) -> Cmd<PathBuf> {
    let _claim = friendly(recorder.begin())?;
    *recorder.selection.lock().unwrap() = None;
    let target = friendly(Target::parse(&id))?;
    let path = friendly(work.allocate("png"))?;
    // Present the picker while our launcher is foreground and never before
    // the user's capture action. The grant remains in Rust.
    #[cfg(target_os = "macos")]
    let (still, picked) = mac::take(&app, target, overlay).await?;
    let result = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        let path = path.clone();
        move || -> Result<()> {
            #[cfg(not(target_os = "macos"))]
            let still = {
                ui::hide(&app)?;
                // Allow compositors to retire the app surface before taking the still.
                thread::sleep(std::time::Duration::from_millis(150));
                os::screenshot(target, false)?
            };
            let Still {
                pixels,
                display,
                resolved,
            } = still;
            png(&path, &pixels)?;
            #[cfg(target_os = "macos")]
            app.state::<Work>().remember_screen_png(&path);
            if overlay && !matches!(target, Target::Window(_)) {
                if recording.unwrap_or(true) {
                    *app.state::<Recorder>().selection.lock().unwrap() = Some(Selection {
                        requested: target,
                        resolved,
                        display,
                        frame_path: path.clone(),
                        #[cfg(target_os = "macos")]
                        picked,
                    });
                }
                ui::select(&app, display, &path)?;
            } else {
                ui::restore(&app)?;
            }
            Ok(())
        }
    })
    .await;
    if let Err(e) = result.map_err(anyhow::Error::from).and_then(|r| r) {
        recorder.forget_selection(&path);
        let _ = ui::restore(&app);
        let _ = std::fs::remove_file(&path);
        return Err(format!("{e:#}"));
    }
    Ok(path)
}

#[derive(Serialize)]
pub(crate) struct Mic {
    pub id: String,
    pub name: String,
    pub primary: bool,
}

#[derive(Serialize)]
pub(crate) struct Camera {
    id: String,
    name: String,
    // The device locator is resolved by the native process. The webview
    // only sees a non-persistent ID and never supplies a filename or URL.
    #[serde(skip)]
    input: String,
}

#[tauri::command]
pub(crate) async fn capture_cameras(app: AppHandle) -> Cmd<Vec<Camera>> {
    if !os::caps().supports_camera_overlay {
        return Ok(Vec::new());
    }
    friendly(camera::require_visible(&app))?;
    friendly(camera::list().await)
}

#[tauri::command]
pub(crate) async fn capture_mics() -> Cmd<Vec<Mic>> {
    #[cfg(target_os = "macos")]
    return tauri::async_runtime::spawn_blocking(|| {
        screencapturekit::audio_devices::AudioInputDevice::list()
            .into_iter()
            .map(|m| Mic {
                id: m.id,
                name: m.name,
                primary: m.is_default,
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|e| e.to_string());

    #[cfg(windows)]
    return friendly(system::windows_microphones().await);

    #[cfg(not(any(windows, target_os = "macos")))]
    Ok(Vec::new())
}

struct Options {
    #[cfg(target_os = "macos")]
    picked: Option<mac::Capture>,
    anchor: Option<Anchor>,
    target: Target,
    region: Option<Region>,
    selection: Option<Bounds>,
    mic: bool,
    system: bool,
    #[cfg(windows)]
    output: std::sync::OnceLock<String>,
    mic_id: Option<String>,
    overlay: Option<Camera>,
    #[cfg(target_os = "macos")]
    rates: mac::ScreenRates,
    #[cfg(any(not(target_os = "macos"), test))]
    quality: Quality,
    height: u32,
    fps: u32,
    cursor: bool,
    track_clicks: bool,
    track_cursor: bool,
    max_seconds: u64,
    max_bytes: u64,
}

impl Options {
    fn validate_display(&self, current: Bounds) -> Result<()> {
        if let Some(selected) = self.selection {
            ensure!(
                (selected.width, selected.height) == (current.width, current.height),
                "The display changed. Select the recording area again."
            );
        }
        Ok(())
    }
}

#[derive(Serialize)]
pub(crate) struct ResultFile {
    path: PathBuf,
    duration: f64,
    points: Vec<Click>,
    #[serde(rename = "cursorPath", skip_serializing_if = "Vec::is_empty")]
    cursor_path: Vec<pointer::CursorPoint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    interrupted: Option<&'static str>,
}

#[derive(Serialize)]
struct Click {
    time: f64,
    x: f64,
    y: f64,
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn start_recording(
    app: AppHandle,
    id: String,
    delay: Option<u8>,
    region: Option<Region>,
    mic: bool,
    system_audio: bool,
    fps: Option<u32>,
    quality: Option<Quality>,
    height: u32,
    cursor: bool,
    auto_zoom: Option<bool>,
    track_clicks: Option<bool>,
    track_cursor: Option<bool>,
    microphone_id: Option<String>,
    overlay_camera_id: Option<String>,
    max_seconds: u64,
    max_bytes: u64,
) -> Cmd<()> {
    let recorder = app.state::<Recorder>();
    let claim = friendly(recorder.begin())?;
    if replay::active(&app) {
        return Err("Turn off Instant replay before recording.".into());
    }
    let path = friendly(app.state::<Work>().allocate("mp4"))?;
    let mut target = friendly(Target::parse(&id))?;
    if region.is_some() && matches!(target, Target::Window(_)) {
        return Err("Choose a display to record an area.".into());
    }
    let selection = recorder.selection.lock().unwrap().take();
    let selected_display = if region.is_some() {
        let selection = selection
            .as_ref()
            .filter(|s| s.requested == target)
            .ok_or("Select a recording area first.")?;
        // A cable disconnect or change of primary display after selection
        // must never redirect an area recording to another monitor.
        target = selection.resolved;
        Some(selection.display)
    } else {
        #[cfg(target_os = "macos")]
        {
            target = mac::pin_source(target)?;
        }
        None
    };
    let caps = os::caps();
    if matches!(target, Target::Window(_)) && !caps.supports_window_recording {
        return Err(WAYLAND_WINDOW.into());
    }
    if overlay_camera_id.is_some() && !caps.supports_camera_overlay {
        return Err("Camera overlay is unavailable on this display backend.".into());
    }
    let overlay = if let Some(id) = overlay_camera_id {
        friendly(camera::require_visible(&app))?;
        Some(friendly(camera::resolve(&id).await)?)
    } else {
        None
    };
    if (mic && !caps.supports_mic) || (system_audio && !caps.supports_system_audio) {
        return Err("That audio source isn't available on this platform.".into());
    }
    // A window can move over an unrelated app. Only display and region
    // captures have a fixed recording frame for pointer metadata.
    let display = !matches!(target, Target::Window(_));
    let track_cursor = track_cursor.unwrap_or(false) && display && caps.supports_cursor_path;
    let track_clicks = display
        && ((track_clicks.unwrap_or(false) && caps.supports_click_points)
            || (auto_zoom.unwrap_or(false) && caps.supports_auto_zoom));
    // Resolve DirectShow only after an explicit mic request. Reuse this
    // device on resume so a hotplug can't silently switch microphones.
    #[cfg(windows)]
    let microphone_id = if mic {
        Some(friendly(
            system::windows_microphone(microphone_id.as_deref()).await,
        )?)
    } else {
        None
    };
    // SCRecordingOutput controls H.264 compression internally.
    #[cfg(all(target_os = "macos", not(test)))]
    let _ = quality;
    #[cfg(target_os = "macos")]
    let picked = if region.is_some() {
        // Only reuse the filter from the preview of this selection. In
        // particular, don't re-prompt for a possibly different display.
        selection.and_then(|s| s.picked)
    } else {
        mac::choose(&app, target, false).await?
    };
    #[cfg(target_os = "macos")]
    let show_bar = caps.recording_bar && (picked.is_none() || !display || !ui::has_tray(&app));
    #[cfg(not(target_os = "macos"))]
    let show_bar = caps.recording_bar;
    let seconds = delay.unwrap_or_default().min(10);
    // A scoped display filter cannot exclude our own floating controls.
    // Teach the menu-bar stop action after selection, before any pixels are
    // recorded. A requested delay includes this interval.
    #[cfg(target_os = "macos")]
    let seconds = if picked.is_some() && display {
        seconds.max(2)
    } else {
        seconds
    };
    let opts = Options {
        #[cfg(target_os = "macos")]
        picked,
        anchor: None,
        selection: selected_display,
        mic_id: microphone_id,
        overlay,
        #[cfg(target_os = "macos")]
        rates: mac::screen_rates(&app).await,
        #[cfg(any(not(target_os = "macos"), test))]
        quality: quality.unwrap_or_default(),
        target,
        region,
        mic,
        system: system_audio,
        #[cfg(windows)]
        output: std::sync::OnceLock::new(),
        fps: fps.unwrap_or_default(),
        height: height.clamp(360, 2160),
        // A cursor overlay must not also be baked into the original pixels.
        cursor: cursor && !track_cursor,
        track_cursor,
        track_clicks,
        max_seconds: max_seconds.clamp(1, 14400),
        max_bytes: max_bytes.clamp(1 << 20, 4u64 << 30),
    };
    start_selected(app.clone(), claim, opts, path, seconds, show_bar).await
}

// Keep acquisition separate from the take lifecycle. The isolated test
// bundle supplies a PID-checked NSPanel and runs this same worker protocol.
async fn start_selected(
    app: AppHandle,
    claim: Claim<'_>,
    opts: Options,
    path: PathBuf,
    seconds: u8,
    show_bar: bool,
) -> Cmd<()> {
    let result = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        move || -> Cmd<()> {
            if seconds > 0 {
                friendly(ui::restore(&app))?;
                app.state::<Recorder>().countdown.wait(
                    seconds,
                    std::time::Duration::from_secs(1),
                    |n| {
                        app.emit_to("main", "stillcut-recording-countdown", n)
                            .map_err(|e| e.to_string())
                    },
                )?;
            }
            friendly(ui::hide_for_video(&app))?;
            let (control, rx) = mpsc::channel();
            let (ready, started) = mpsc::channel();
            let host = app.clone();
            let task = thread::Builder::new()
                .name("stillcut-capture".into())
                .spawn(move || process(opts, host, path, rx, ready))
                .map_err(|e| e.to_string())?;
            if let Err(e) = started
                .recv()
                .unwrap_or_else(|_| Err("The recorder could not start.".into()))
            {
                let _ = task.join();
                return Err(e);
            }
            if let Err(e) = ui::recording(&app, ui::Recording::Screen { bar: show_bar }) {
                let _ = Session { control, task }.finish(true);
                return Err(e.to_string());
            }
            *app.state::<Recorder>().session.lock().unwrap() = Some(Session {
                control: control.clone(),
                task,
            });
            let _ = control.send(Control::Attached);
            Ok(())
        }
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|v| v);
    if result.is_err() {
        let _ = ui::recording(&app, ui::Recording::Idle);
        let _ = ui::restore(&app);
    } else {
        // Keep the exclusive claim through finalization or discard.
        claim.retain();
    }
    result
}

#[tauri::command]
pub(crate) async fn cancel_recording_start(recorder: State<'_, Recorder>) -> Cmd<()> {
    recorder.cancel_countdown();
    Ok(())
}

#[tauri::command]
pub(crate) async fn pause_recording(recorder: State<'_, Recorder>, paused: bool) -> Cmd<()> {
    let (reply, result) = tokio::sync::oneshot::channel();
    recorder
        .session
        .lock()
        .unwrap()
        .as_ref()
        .ok_or("No recording is running.")?
        .control
        .send(Control::Pause(paused, reply))
        .map_err(|_| "Recording ended.")?;
    result.await.map_err(|_| "Recording ended.")?
}

async fn finish_recording(app: AppHandle, discard: bool) -> Cmd<Option<ResultFile>> {
    let recorder = app.state::<Recorder>();
    let session = recorder
        .session
        .lock()
        .unwrap()
        .take()
        .ok_or("No recording is running.")?;
    let _release = Claim(Some(&recorder.busy));
    #[cfg(target_os = "macos")]
    ui::finishing(&app);
    let outcome = tauri::async_runtime::spawn_blocking(move || session.finish(discard))
        .await
        .map_err(|e| e.to_string())
        .and_then(|v| v);
    let _ = ui::recording(&app, ui::Recording::Idle);
    if !matches!(&outcome, Ok(Some(_))) || ui::edit_recording(&app).is_err() {
        let _ = ui::restore(&app);
    }
    outcome
}

#[tauri::command]
pub(crate) async fn stop_recording(app: AppHandle) -> Cmd<ResultFile> {
    finish_recording(app, false)
        .await?
        .ok_or_else(|| "Recording was discarded.".into())
}

#[tauri::command]
pub(crate) async fn discard_recording(app: AppHandle) -> Cmd<()> {
    finish_recording(app, true).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linux_session_uses_explicit_type_then_inherited_or_named_socket() {
        use DisplaySession::{Direct, Wayland, WaylandByName};
        assert_eq!(classify_session("X11", true, true), Direct);
        assert_eq!(classify_session("x11", false, true), Direct);
        assert_eq!(classify_session("Wayland", false, false), Wayland);
        assert_eq!(classify_session("wayland", false, true), Wayland);
        assert_eq!(classify_session("", true, false), Wayland);
        assert_eq!(classify_session("tty", true, true), Wayland);
        assert_eq!(classify_session("", false, true), WaylandByName);
        assert_eq!(classify_session("tty", false, false), Direct);
    }

    #[test]
    fn capabilities_distinguish_wayland_window_recording_from_stills() {
        let caps = serde_json::to_value(os::caps()).unwrap();
        assert_eq!(caps["wayland"], wayland());
        assert_eq!(caps["supportsWindowRecording"], !wayland());
        // The metadata query populates this after the in-memory caps check.
        assert_eq!(caps["requiresDisplaySelection"], false);
        if !cfg!(target_os = "linux") {
            assert!(!wayland());
        }
    }

    #[test]
    fn rates_follow_the_selected_screen_and_backend() {
        assert_eq!(refresh_hz(59.94), Some(60));
        assert_eq!(refresh_hz(119.88), Some(120));
        assert_eq!(refresh_hz(0.), None);
        assert_eq!(refresh_hz(f64::NAN), None);
        assert_eq!(refresh_hz(f64::INFINITY), None);
        assert_eq!(recording_fps(0, None, 120, 1080), 60);
        assert_eq!(recording_fps(0, Some(75), 120, 1080), 75);
        assert_eq!(recording_fps(0, Some(165), 120, 1440), 120);
        assert_eq!(recording_fps(120, Some(165), 120, 2160), 60);
        assert_eq!(recording_fps(120, Some(60), 120, 1080), 60);
        assert_eq!(recording_fps(90, Some(120), 120, 1080), 90);
        assert_eq!(recording_fps(24, Some(120), 120, 1080), 24);
        assert_eq!(recording_fps(0, Some(120), 30, 1080), 30);
        assert_eq!(recording_fps(u32::MAX, None, 60, 1080), 60);
    }

    #[test]
    fn recording_quality_uses_only_known_presets() {
        for (input, preset) in [
            ("compact", Quality::Compact),
            ("balanced", Quality::Balanced),
            ("high", Quality::High),
        ] {
            assert_eq!(
                serde_json::from_value::<Quality>(input.into()).unwrap(),
                preset
            );
        }
        assert!(serde_json::from_value::<Quality>("ultra".into()).is_err());
        assert_eq!(Quality::default(), Quality::Balanced);
        let caps = serde_json::to_value(os::caps()).unwrap();
        assert!(matches!(caps["maxFps"].as_u64(), Some(30 | 60 | 120)));
        assert_eq!(caps["supportsQuality"], !cfg!(target_os = "macos"));
        assert!(caps.get("refreshRate").is_none());
    }

    #[test]
    fn size_stays_even_and_proportional() {
        assert_eq!(video_size(3840, 2160, 1080).unwrap(), (1920, 1080));
        assert_eq!(video_size(1170, 2532, 1080).unwrap(), (886, 1920));
        assert_eq!(video_size(1001, 651, 2160).unwrap(), (1000, 650));
        assert_eq!(video_size(1200, 900, 720).unwrap(), (960, 720));
        assert!(video_size(0, 0, 720).is_err());
    }
    #[test]
    fn region_rounds_inward() {
        let desktop = Bounds {
            x: -1920,
            y: 0,
            width: 1920,
            height: 1080,
        };
        let r = Region {
            x: 0.1001,
            y: 0.,
            width: 0.4998,
            height: 0.5,
        };
        let area = desktop.crop(Some(r)).unwrap();
        assert_eq!(area.x, -1727);
        assert_eq!(area.width, 958);
        assert_eq!(area.height, 540);
        for x in [-0.1, 0.6, f64::NAN] {
            assert!(desktop.crop(Some(Region { x, ..r })).is_err());
        }
        assert!(
            desktop
                .crop(Some(Region {
                    height: 0.0001,
                    ..r
                }))
                .is_err()
        );
    }
    #[test]
    fn single_recording_at_once() {
        let recorder = Recorder::default();
        let first = recorder.begin().unwrap();
        assert!(recorder.begin().is_err());
        drop(first);
        assert!(recorder.begin().is_ok());
    }
}
