//! Native still capture with XCap, and a single FFmpeg process per video.
//! Windows GDI and X11 send their frames straight to the encoder. On Wayland,
//! only the selected compositor stream is allowed, through a bounded receiver.
use super::{
    Anchor, Bounds, Capabilities, Options, Source, Still, Target,
    encode::{Encoder, Encoding, program},
    recording_fps, refresh_hz, video_size, wayland,
};
use anyhow::{Context, Result, bail, ensure};
use std::{
    io::Write,
    path::Path,
    process::Command,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::RecvTimeoutError,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use xcap::{Monitor, Window};

const FULL_HD: u32 = 1920 * 1080;
const DIRECT_MAX_PIXELS: u64 = 2560 * 1440;
const CHOOSE_DISPLAY: &str = "Choose a display first. Wayland has no unique main display.";

fn pixels(area: Bounds) -> u64 {
    u64::from(area.width) * u64::from(area.height)
}

// A conservative starting point for GDI/X11 readback, scaling and software
// H.264. Count one 1080p30 stream per two available logical processors. No
// polling or benchmarking while idle. A manual setting overrides this estimate.
fn auto_pixel_budget(processors: usize) -> u32 {
    processors.clamp(1, 16) as u32 * FULL_HD * 15
}

fn direct_fps(
    requested: u32,
    refresh: Option<u32>,
    height: u32,
    area: Bounds,
    backend: u32,
    budget: u32,
) -> u32 {
    let input = pixels(area);
    // At 1440p120 the raw 32-bit grab alone is 1.77 GB/s. A smaller output
    // doesn't reduce this cost, but selecting a smaller area does.
    let mut ceiling = if refresh.is_none() || input > DIRECT_MAX_PIXELS {
        backend.min(60)
    } else {
        backend
    };
    if requested == 0 {
        let steps = u64::from(budget) / input.max(u64::from(FULL_HD)) / 30;
        ceiling = ceiling.min((steps.clamp(1, 4) * 30) as u32);
    }
    recording_fps(requested, refresh, ceiling, height)
}

pub(super) fn caps() -> Capabilities {
    let direct = !wayland();
    let local = cfg!(windows)
        || (cfg!(target_os = "linux")
            && direct
            && x11_display().is_ok_and(|d| d.starts_with(':') || d.starts_with("unix:")));
    Capabilities {
        platform: std::env::consts::OS,
        // Avoid high-rate raw transfers over remote X11 connections.
        max_fps: if !direct {
            30
        } else if local {
            120
        } else {
            60
        },
        refresh_rate: None,
        auto_pixel_budget: direct
            .then(|| auto_pixel_budget(thread::available_parallelism().map_or(4, |n| n.get()))),
        primary_pixels: None,
        wayland: !direct,
        requires_display_selection: false,
        supports_window_recording: direct,
        supports_quality: true,
        supports_camera_overlay: local,
        supports_mic: true,
        // Advertise the backend without inspecting devices before opt-in.
        supports_system_audio: true,
        supports_pause: true,
        recording_bar: false,
        supports_auto_zoom: local,
        supports_click_points: local,
        supports_cursor_path: local,
        supports_cursor_toggle: direct,
    }
}

fn refresh(monitor: &Monitor) -> Option<u32> {
    refresh_hz(f64::from(monitor.frequency().ok()?))
}

// Wayland does not require compositors to designate a primary display.
// Never infer one from list order, position, resolution or device name.
fn primary_index<T>(
    displays: &[T],
    strict: bool,
    primary: impl Fn(&T) -> Option<bool>,
) -> Option<usize> {
    match displays.len() {
        0 => return None,
        1 => return Some(0),
        _ => {}
    }
    if !strict {
        return Some(
            displays
                .iter()
                .position(|m| primary(m) == Some(true))
                .unwrap_or(0),
        );
    }
    let mut selected = None;
    for (index, display) in displays.iter().enumerate() {
        if primary(display)? && selected.replace(index).is_some() {
            return None;
        }
    }
    selected
}

fn primary(displays: &[Monitor]) -> Option<usize> {
    primary_index(displays, wayland(), |m| m.is_primary().ok())
}

// Only needed when WAYLAND_DISPLAY is the sole session hint. XCap could
// otherwise enumerate an unrelated X server after the compositor exits.
fn verify_backend() -> Result<()> {
    #[cfg(target_os = "linux")]
    if super::display_session() == super::DisplaySession::WaylandByName {
        const UNAVAILABLE: &str =
            "The Wayland display is unavailable. Restart Stillcut in your desktop session.";
        let mut path =
            std::path::PathBuf::from(std::env::var_os("WAYLAND_DISPLAY").context(UNAVAILABLE)?);
        if path.is_relative() {
            let runtime = std::env::var_os("XDG_RUNTIME_DIR").context(UNAVAILABLE)?;
            path = Path::new(&runtime).join(path);
        }
        std::os::unix::net::UnixStream::connect(path).context(UNAVAILABLE)?;
    }
    Ok(())
}

fn monitors() -> Result<Vec<Monitor>> {
    verify_backend()?;
    Ok(Monitor::all()?)
}

pub(super) async fn primary_timing() -> (Option<u32>, Option<u64>, bool) {
    // The X11 query can block while connecting to the display server.
    // No image or compositor stream is requested for this metadata.
    tauri::async_runtime::spawn_blocking(|| {
        let displays = monitors().ok()?;
        let Some(index) = primary(&displays) else {
            return Some((None, None, displays.len() > 1));
        };
        let monitor = &displays[index];
        let size = if wayland() {
            None
        } else {
            screen_bounds(monitor).ok().map(pixels)
        };
        Some((refresh(monitor), size, false))
    })
    .await
    .ok()
    .flatten()
    .unwrap_or_default()
}

fn display(target: Target) -> Result<Monitor> {
    let mut displays = monitors()?;
    if target == Target::Primary && !displays.is_empty() {
        let index = primary(&displays).context(CHOOSE_DISPLAY)?;
        return Ok(displays.swap_remove(index));
    }
    displays
        .into_iter()
        .find(|m| match target {
            Target::Display(id) => m.id().is_ok_and(|v| v == id),
            _ => false,
        })
        .context("That display is disconnected. Choose another source.")
}

fn window(id: u32) -> Result<Window> {
    verify_backend()?;
    Window::all()?
        .into_iter()
        .find(|w| w.id().is_ok_and(|v| v == id) && !w.is_minimized().unwrap_or(false))
        .context("That window is no longer visible.")
}

fn screen_bounds(m: &Monitor) -> Result<Bounds> {
    let scale = if cfg!(windows) {
        1.0
    } else {
        m.scale_factor().unwrap_or(1.).max(1.) as f64
    };
    Ok(Bounds {
        x: (m.x()? as f64 * scale).round() as i32,
        y: (m.y()? as f64 * scale).round() as i32,
        width: (m.width()? as f64 * scale).round() as u32,
        height: (m.height()? as f64 * scale).round() as u32,
    })
}

pub(super) fn sources(include_windows: bool) -> Result<Vec<Source>> {
    let mut list = Vec::new();
    let displays = monitors()?;
    let main = primary(&displays);
    let mut monitors = Vec::new();
    for (index, m) in displays.into_iter().enumerate() {
        let bounds = screen_bounds(&m)?;
        let id = m.id()?;
        let refresh_rate = refresh(&m);
        monitors.push((id, refresh_rate));
        list.push(Source {
            id: format!("display:{id}"),
            kind: "display",
            name: m
                .friendly_name()
                .ok()
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| format!("Display {}", list.len() + 1)),
            width: bounds.width,
            height: bounds.height,
            primary: main == Some(index),
            refresh_rate,
        });
    }
    list.sort_by_key(|s| !s.primary);
    if !include_windows {
        return Ok(list);
    }
    verify_backend()?;
    let window_capture = !wayland();
    for w in Window::all().unwrap_or_default() {
        if w.pid().is_ok_and(|v| v == std::process::id()) || w.is_minimized().unwrap_or_default() {
            continue;
        }
        let (Ok(id), Ok(width), Ok(height)) = (w.id(), w.width(), w.height()) else {
            continue;
        };
        if width < 64 || height < 48 {
            continue;
        }
        let name = w
            .title()
            .ok()
            .filter(|v| !v.trim().is_empty())
            .or_else(|| w.app_name().ok())
            .unwrap_or_default();
        if !name.trim().is_empty() {
            // Avoid an extra per-window monitor lookup on single screens.
            let refresh_rate = match monitors.as_slice() {
                [(_, rate)] => *rate,
                _ if window_capture => w
                    .current_monitor()
                    .and_then(|m| m.id())
                    .ok()
                    .and_then(|id| monitors.iter().find(|m| m.0 == id).and_then(|m| m.1)),
                _ => None,
            };
            list.push(Source {
                id: format!("window:{id}"),
                kind: "window",
                name,
                width,
                height,
                primary: false,
                refresh_rate,
            });
        }
    }
    Ok(list)
}

pub(super) fn screenshot(target: Target, preview: bool) -> Result<Still> {
    let (pixels, display, resolved) = match target {
        Target::Window(id) => (window(id)?.capture_image()?, Bounds::default(), target),
        _ => {
            let m = display(target)?;
            let bounds = screen_bounds(&m)?;
            (m.capture_image()?, bounds, Target::Display(m.id()?))
        }
    };
    let pixels = if preview {
        let image = image::DynamicImage::ImageRgba8(pixels);
        image.thumbnail(480, 320).into_rgba8()
    } else {
        pixels
    };
    Ok(Still {
        pixels,
        display,
        resolved,
    })
}

fn x11_display() -> Result<String> {
    let display = std::env::var("DISPLAY").context("No X11 display is available.")?;
    ensure!(
        !display.is_empty()
            && !display.starts_with('-')
            && display
                .bytes()
                .all(|v| v.is_ascii_alphanumeric() || b".-_:".contains(&v)),
        "Invalid display name."
    );
    Ok(display)
}

fn direct_input(cmd: &mut Command, fps: u32, cursor: bool) {
    let cursor = if cursor { "1" } else { "0" };
    let input = if cfg!(windows) { "gdigrab" } else { "x11grab" };
    // Let FFmpeg schedule the screen input. FFmpeg 9 accepts the old
    // -thread_queue_size switch only on an output.
    cmd.args([
        "-f",
        input,
        "-framerate",
        &fps.to_string(),
        "-draw_mouse",
        cursor,
    ]);
}

fn direct_video(cmd: &mut Command, opts: &Options) -> Result<(Bounds, Target, Option<u32>, u32)> {
    let caps = caps();
    let mut ceiling = caps.max_fps;
    let mut budget = caps.auto_pixel_budget.unwrap_or_default();
    if opts.overlay.is_some() {
        ceiling = ceiling.min(60);
        budget /= 2;
    }
    let rate = |area, hz| direct_fps(opts.fps, hz, opts.height, area, ceiling, budget);
    match opts.target {
        Target::Window(id) => {
            let target = window(id)?;
            let owner = target.pid().ok();
            ensure!(
                owner != Some(std::process::id()),
                "Choose a window from another app."
            );
            let area = Bounds {
                width: target.width()?,
                height: target.height()?,
                ..Default::default()
            };
            let fps = rate(
                area,
                target.current_monitor().ok().as_ref().and_then(refresh),
            );
            direct_input(cmd, fps, opts.cursor);
            if cfg!(windows) {
                cmd.args(["-i", &format!("hwnd={id}")]);
            } else {
                cmd.args(["-window_id", &id.to_string(), "-i", &x11_display()?]);
            }
            Ok((area, opts.target, owner, fps))
        }
        source => {
            let monitor = display(source)?;
            let current = screen_bounds(&monitor)?;
            opts.validate_display(current)?;
            let area = current.crop(opts.region)?;
            let fps = rate(area, refresh(&monitor));
            direct_input(cmd, fps, opts.cursor);
            cmd.args(["-video_size", &format!("{}x{}", area.width, area.height)]);
            if cfg!(windows) {
                cmd.args([
                    "-offset_x",
                    &area.x.to_string(),
                    "-offset_y",
                    &area.y.to_string(),
                    "-i",
                    "desktop",
                ]);
            } else {
                cmd.args(["-i", &format!("{}+{},{}", x11_display()?, area.x, area.y)]);
            }
            Ok((area, Target::Display(monitor.id()?), None, fps))
        }
    }
}

fn configured_device(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .filter(|name| !name.trim().is_empty())
}

#[cfg(any(windows, test))]
fn directshow_mics(output: &str, loopback: Option<&str>) -> Vec<super::Mic> {
    let mut mics = Vec::<super::Mic>::new();
    let mut lines = output.lines().peekable();
    while let Some(line) = lines.next() {
        let Some((_, name)) = line
            .trim_end()
            .strip_suffix("\" (audio)")
            .and_then(|line| line.split_once('"'))
        else {
            continue;
        };
        let label = name.to_lowercase();
        if label.trim().is_empty()
            || [
                "stereo mix",
                "virtual-audio-capturer",
                "loopback",
                "what u hear",
            ]
            .iter()
            .any(|needle| label.contains(needle))
        {
            continue;
        }
        // Prefer DirectShow's alternative device name. Two microphones can
        // have identical friendly labels. A colon separates dshow inputs.
        let id = lines
            .peek()
            .and_then(|line| line.trim_end().split_once("Alternative name \""))
            .and_then(|(_, alias)| alias.strip_suffix('"'))
            .filter(|alias| alias.starts_with("@device_"))
            .unwrap_or(name);
        if id.contains([':', '\0', '\r', '\n'])
            || loopback.is_some_and(|d| d == id || d.eq_ignore_ascii_case(name))
            || mics.iter().any(|m| m.id == id)
        {
            continue;
        }
        mics.push(super::Mic {
            id: id.into(),
            name: name.into(),
            primary: mics.is_empty(),
        });
    }
    mics
}

#[cfg(any(windows, test))]
fn select_microphone(mics: Vec<super::Mic>, selected: Option<&str>) -> Result<String> {
    match selected.filter(|id| !id.is_empty()) {
        Some(id) => mics
            .into_iter()
            .find(|m| m.id == id)
            .map(|m| m.id)
            .context("The selected microphone is unavailable. Choose another microphone."),
        None => {
            mics.into_iter().next().map(|m| m.id).context(
                "No DirectShow microphone is available. Connect a microphone or turn it off.",
            )
        }
    }
}

#[cfg(windows)]
pub(super) async fn windows_inputs() -> Result<String> {
    // This metadata-only command exits with a nonzero status even on success.
    // Keep driver discovery off the main thread and bound a stalled device.
    static DISCOVERY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = DISCOVERY.lock().await;
    let mut cmd = tokio::process::Command::from(program());
    cmd.args([
        "-loglevel",
        "info",
        "-list_devices",
        "true",
        "-f",
        "dshow",
        "-i",
        "dummy",
    ])
    .stdin(std::process::Stdio::null())
    .kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(6), cmd.output())
        .await
        .context("Device discovery timed out. Check the device and try again.")?
        .context(super::encode::ENCODER_HELP)?;
    Ok(String::from_utf8_lossy(&output.stderr).into_owned())
}

#[cfg(windows)]
pub(super) async fn windows_microphones() -> Result<Vec<super::Mic>> {
    Ok(directshow_mics(
        &windows_inputs().await?,
        configured_device("STILLCUT_SYSTEM_AUDIO_DEVICE").as_deref(),
    ))
}

#[cfg(windows)]
pub(super) async fn windows_microphone(selected: Option<&str>) -> Result<String> {
    if selected.is_none_or(str::is_empty)
        && let Some(device) = configured_device("STILLCUT_MIC_DEVICE")
    {
        return Ok(device);
    }
    select_microphone(windows_microphones().await?, selected)
}

fn audio(cmd: &mut Command, opts: &Options, loopback: bool) -> Result<u8> {
    let mut count = u8::from(loopback);
    for (enabled, key, default) in [
        (opts.mic, "STILLCUT_MIC_DEVICE", "default"),
        (
            opts.system && !loopback,
            "STILLCUT_SYSTEM_AUDIO_DEVICE",
            "@DEFAULT_MONITOR@",
        ),
    ] {
        if !enabled {
            continue;
        }
        if cfg!(windows) {
            let selected = if key == "STILLCUT_MIC_DEVICE" {
                opts.mic_id.clone()
            } else {
                configured_device(key)
            };
            let selected = selected.context(
                "No DirectShow audio input is available. Turn off audio or select a device.",
            )?;
            ensure!(
                !selected.contains([':', '\0', '\n', '\r']),
                "Choose a single DirectShow audio device."
            );
            cmd.args(["-f", "dshow", "-i", &format!("audio={selected}")]);
        } else {
            let selected = configured_device(key).unwrap_or_else(|| default.into());
            cmd.args(["-f", "pulse", "-i", &selected]);
        }
        count += 1;
    }
    Ok(count)
}

struct Pump {
    recorder: xcap::VideoRecorder,
    done: Arc<AtomicBool>,
    task: JoinHandle<()>,
}

// On an unchanged Wayland desktop the compositor may stop sending frames.
// One final sample gives a static scene its elapsed duration. With live audio,
// cap the muxer's shortest-stream buffering with a hold once per second.
// Replay also needs a frame to rotate segments on an idle desktop.
fn hold_frame(since: Duration, interval: Duration, periodic: bool, stopping: bool) -> bool {
    (stopping && since >= interval) || (periodic && since >= Duration::from_secs(1))
}

fn pipe_frames(
    mut input: impl Write,
    mut latest: xcap::Frame,
    mut receive: impl FnMut(Duration) -> std::result::Result<xcap::Frame, RecvTimeoutError>,
    done: &AtomicBool,
    interval: Duration,
    periodic: bool,
) {
    let (width, height) = (latest.width, latest.height);
    let mut last = Instant::now();
    let mut updated = true;
    loop {
        let stopping = done.load(Ordering::Acquire);
        if updated || hold_frame(last.elapsed(), interval, periodic, stopping) {
            if latest.width != width
                || latest.height != height
                || latest.raw.len() != width as usize * height as usize * 4
            {
                return;
            }
            last = Instant::now();
            if input.write_all(&latest.raw).is_err() {
                return;
            }
        }
        if stopping {
            return;
        }
        if let Some(wait) = interval.checked_sub(last.elapsed()) {
            thread::park_timeout(wait);
        }
        updated = false;
        if !done.load(Ordering::Acquire) {
            match receive(Duration::from_millis(80)) {
                Ok(next) => {
                    latest = next;
                    updated = true;
                }
                // PipeWire errors and revoked portal streams close XCap's
                // frame queue. Drop stdin immediately, never hold the last
                // image, retry the portal or switch to another display.
                Err(RecvTimeoutError::Disconnected) => return,
                Err(RecvTimeoutError::Timeout) => {}
            }
        }
    }
}

// XCap converts portal responses to strings. Preserve cancellation and
// monitor mismatch as distinct outcomes. Never retry a declined stream.
fn stream_error(error: impl std::fmt::Display) -> anyhow::Error {
    let reason = error.to_string().to_ascii_lowercase();
    let message = if reason.contains("cancelled") || reason.contains("canceled") {
        "Screen sharing was canceled."
    } else if reason.contains("different monitor") || reason.contains("disconnected or moved") {
        "The display changed. Select the same display in Stillcut and the screen picker."
    } else if reason.contains("cannot verify the selected monitor") {
        "The desktop did not identify the selected display. Try the web recorder or a local X11 session."
    } else {
        "Screen sharing could not start. Check PipeWire and your desktop’s screen sharing service, or use the web recorder."
    };
    anyhow::anyhow!(message)
}

impl Pump {
    fn start(opts: &Options, path: &Path, replay: bool) -> Result<(Encoder, Self, Anchor)> {
        if matches!(opts.target, Target::Window(_)) {
            bail!(super::WAYLAND_WINDOW);
        }
        let m = display(opts.target)?;
        opts.validate_display(screen_bounds(&m)?)?;
        let (recorder, rx) = m.video_recorder().map_err(stream_error)?;
        recorder.start().map_err(stream_error)?;
        let initial = rx
            .recv_timeout(Duration::from_secs(15))
            .context("The compositor didn't return a frame. Check screen sharing permission.")?;
        let (sw, sh) = (initial.width, initial.height);
        let area = Bounds {
            width: sw,
            height: sh,
            ..Default::default()
        }
        .crop(opts.region)?;
        let (width, height) = video_size(area.width, area.height, opts.height)?;
        let anchor = Anchor::check(opts, Target::Display(m.id()?), None, width, height)?;
        let fps = recording_fps(opts.fps, refresh(&m), 30, opts.height);
        let mut cmd = program();
        cmd.args([
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "-video_size",
            &format!("{sw}x{sh}"),
            "-framerate",
            &fps.to_string(),
            "-use_wallclock_as_timestamps",
            "1",
            "-i",
            "pipe:0",
        ]);
        let sources = audio(&mut cmd, opts, false)?;
        let filter = format!(
            "crop={}:{}:{}:{},scale={width}:{height}:flags=bilinear",
            area.width, area.height, area.x, area.y
        );
        let mut encoding = Encoding::for_capture(width, height, fps, opts.quality);
        encoding.replay = replay;
        let mut encoder = Encoder::spawn(&mut cmd, path, &filter, sources, true, encoding)?;
        let input = encoder.input()?;
        let done = Arc::new(AtomicBool::new(false));
        let flag = done.clone();
        let task = thread::spawn(move || {
            pipe_frames(
                input,
                initial,
                |wait| rx.recv_timeout(wait),
                &flag,
                Duration::from_secs_f64(1. / f64::from(fps)),
                sources > 0 || replay,
            );
        });
        Ok((
            encoder,
            Self {
                recorder,
                done,
                task,
            },
            anchor,
        ))
    }

    fn finish(self) {
        self.done.store(true, Ordering::Release);
        self.task.thread().unpark();
        let _ = self.recorder.stop();
        // encoder.finish() owns the timeout if a backend stops reading the pipe.
        if self.task.is_finished() {
            let _ = self.task.join();
        }
    }
}

pub(super) struct Driver {
    pub(super) anchor: Anchor,
    encoder: Encoder,
    pump: Option<Pump>,
    #[cfg(windows)]
    output: Option<super::loopback::Output>,
    frame: Option<Bounds>,
    pub(super) started: std::time::Instant,
}
impl Driver {
    pub fn start(opts: &Options, path: &Path) -> Result<Self> {
        Self::open(opts, path, false)
    }

    pub(super) fn start_replay(opts: &Options, dir: &Path) -> Result<Self> {
        ensure!(
            !matches!(opts.target, Target::Window(_))
                && opts.region.is_none()
                && opts.selection.is_none()
                && opts.overlay.is_none(),
            "Choose a full display without a camera overlay for Instant Replay."
        );
        Self::open(opts, dir, true)
    }

    fn open(opts: &Options, path: &Path, replay: bool) -> Result<Self> {
        ensure!(
            opts.overlay.is_none() || caps().supports_camera_overlay,
            "Camera overlay needs Windows or a local X11 display."
        );
        #[cfg(windows)]
        let mut output = None;
        let (mut encoder, pump, anchor, frame) = if wayland() {
            let (encoder, pump, anchor) = Pump::start(opts, path, replay)?;
            (encoder, Some(pump), anchor, None)
        } else {
            let mut cmd = program();
            let (b, target, owner, fps) = direct_video(&mut cmd, opts)?;
            let (w, h) = video_size(b.width, b.height, opts.height)?;
            let anchor = Anchor::check(opts, target, owner, w, h)?;
            // WASAPI is always the first audio input. A user-configured
            // DirectShow source is an explicit override, never a fallback.
            #[cfg(windows)]
            if opts.system && configured_device("STILLCUT_SYSTEM_AUDIO_DEVICE").is_none() {
                let source = super::loopback::Output::prepare(&opts.output)?;
                source.input(&mut cmd);
                output = Some(source);
            }
            #[cfg(windows)]
            let loopback = output.is_some();
            #[cfg(not(windows))]
            let loopback = false;
            let count = audio(&mut cmd, opts, loopback)?;
            let filter = format!(
                "scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bilinear,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2"
            );
            let mut encoding = Encoding::for_capture(w, h, fps, opts.quality);
            encoding.loopback = loopback;
            encoding.replay = replay;
            if let Some(device) = &opts.overlay {
                encoding.overlay = Some(super::camera::Overlay::new(w, h)?);
                super::camera::append_input(&mut cmd, device)?;
            }
            (
                Encoder::spawn(&mut cmd, path, &filter, count, false, encoding)?,
                None,
                anchor,
                matches!(target, Target::Display(_)).then_some(b),
            )
        };
        // The encoder is already consuming frames during its readiness check.
        let started = std::time::Instant::now();
        #[cfg(windows)]
        if let Some(source) = &mut output {
            source.attach(encoder.input()?)?;
        }
        if let Err(error) = encoder.ready() {
            // In particular, do not leave a Wayland receiver polling an idle
            // stream after FFmpeg startup fails or times out.
            drop(encoder);
            if let Some(pump) = pump {
                pump.finish();
            }
            return Err(error);
        }
        ensure!(
            !replay || !pump.as_ref().is_some_and(|p| p.task.is_finished()),
            "Screen sharing stopped during startup. Check Wayland sharing permissions."
        );
        #[cfg(windows)]
        ensure!(
            !output.as_ref().is_some_and(|source| source.ended()),
            "System audio stopped during startup. Check the Windows playback device."
        );
        Ok(Self {
            encoder,
            pump,
            #[cfg(windows)]
            output,
            anchor,
            frame,
            started,
        })
    }
    pub fn ended(&mut self) -> bool {
        #[cfg(windows)]
        if self.output.as_ref().is_some_and(|source| source.ended()) {
            return true;
        }
        self.encoder.ended() || self.pump.as_ref().is_some_and(|p| p.task.is_finished())
    }

    pub(super) fn media_seconds(&self) -> f64 {
        self.encoder.media_seconds()
    }

    // GDI and X11 capture fixed coordinates. Stop if that rectangle no
    // longer describes the selected display. Wayland binds the stream to
    // its source and the pump already stops on disconnection or size change.
    pub(super) fn validate_replay_display(&self) -> Result<()> {
        if let Some(frame) = self.frame {
            ensure!(
                frame == screen_bounds(&display(self.anchor.target)?)?,
                "The display layout changed. Select a display to restart Instant Replay."
            );
        }
        Ok(())
    }
    pub fn pointer_frame(&self) -> Option<Bounds> {
        self.frame
    }
    pub fn file_size(&self, path: &Path) -> u64 {
        std::fs::metadata(path).map(|m| m.len()).unwrap_or_default()
    }
    pub fn discard(self) {
        #[cfg(windows)]
        let mut output = self.output;
        #[cfg(windows)]
        if let Some(source) = &mut output {
            source.stop()
        }
        // Encoder::drop stops and waits for this child without asking FFmpeg
        // to rewrite a large MP4 for fast-start playback. Close the recording
        // inputs before waiting for a possible portal shutdown acknowledgement.
        drop(self.encoder);
        if let Some(pump) = self.pump {
            pump.finish();
        }
        #[cfg(windows)]
        if let Some(source) = output {
            source.join();
        }
    }
    pub fn finish(self) -> Result<(f64, bool)> {
        #[cfg(windows)]
        let mut output = self.output;
        #[cfg(windows)]
        if let Some(source) = &mut output {
            source.stop()
        }
        if let Some(pump) = self.pump {
            pump.finish();
        }
        let result = self.encoder.finish();
        #[cfg(windows)]
        let interrupted = output.is_some_and(|source| !source.join());
        #[cfg(not(windows))]
        let interrupted = false;
        result?;
        Ok((0., interrupted))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wayland_stream_errors_distinguish_the_user_and_the_portal() {
        let repair = stream_error("Portal request didn't succeed with no information");
        assert!(repair.to_string().contains("PipeWire"));
        let canceled = stream_error("Portal request was cancelled");
        assert_eq!(canceled.to_string(), "Screen sharing was canceled.");
        let changed = stream_error("Portal selected a different monitor");
        assert!(changed.to_string().contains("same display"));
        let unknown = stream_error("Cannot verify the selected monitor: missing position");
        assert!(unknown.to_string().contains("did not identify"));
    }

    #[test]
    fn wayland_never_assumes_the_first_of_several_displays() {
        let pick = |flags: &[Option<bool>]| primary_index(flags, true, |flag| *flag);
        assert_eq!(pick(&[]), None);
        assert_eq!(pick(&[None]), Some(0));
        assert_eq!(pick(&[Some(false)]), Some(0));
        assert_eq!(pick(&[Some(false), Some(true)]), Some(1));
        assert_eq!(pick(&[Some(true), Some(false)]), Some(0));
        assert_eq!(pick(&[Some(false), Some(false)]), None);
        assert_eq!(pick(&[None, None]), None);
        assert_eq!(pick(&[Some(true), None]), None);
        assert_eq!(pick(&[Some(true), Some(true)]), None);
        assert_eq!(primary_index(&[false, false], false, |v| Some(*v)), Some(0));
        assert_eq!(primary_index(&[false, true], false, |v| Some(*v)), Some(1));
    }

    #[test]
    fn direct_rates_follow_grab_size_refresh_and_cpu_budget() {
        let rate = |request, hz, width, height, output, processors| {
            direct_fps(
                request,
                hz,
                output,
                Bounds {
                    width,
                    height,
                    ..Default::default()
                },
                120,
                auto_pixel_budget(processors),
            )
        };
        // Auto leaves room on smaller systems. A manual target bypasses
        // that estimate, but never the display or grab-size constraints.
        for (cpu, expected) in [(1, 30), (4, 60), (6, 90), (8, 120), (64, 120)] {
            assert_eq!(rate(0, Some(144), 1920, 1080, 1080, cpu), expected);
        }
        assert_eq!(rate(120, Some(144), 1920, 1080, 1080, 4), 120);
        assert_eq!(rate(120, Some(75), 1080, 1920, 1080, 16), 75);
        assert_eq!(rate(120, None, 1280, 720, 720, 16), 60);
        assert_eq!(rate(120, Some(165), 2560, 1440, 1440, 16), 120);
        assert_eq!(rate(120, Some(165), 2560, 1440, 2160, 16), 60);
        assert_eq!(rate(120, Some(165), 3840, 2160, 1080, 16), 60);
        assert_eq!(rate(0, Some(165), 3840, 2160, 1080, 8), 30);
        let screen = Bounds {
            width: 3840,
            height: 2160,
            ..Default::default()
        };
        let area = screen
            .crop(Some(super::super::Region {
                x: 0.25,
                y: 0.25,
                width: 0.5,
                height: 0.5,
            }))
            .unwrap();
        assert_eq!(
            direct_fps(0, Some(165), 1080, area, 120, auto_pixel_budget(8)),
            120
        );
        assert_eq!(
            direct_fps(120, Some(165), 1080, area, 60, auto_pixel_budget(8)),
            60
        );
    }

    #[test]
    fn high_rates_are_input_requests_only() {
        let mut cmd = program();
        direct_input(&mut cmd, 120, false);
        let args: Vec<_> = cmd.get_args().filter_map(|s| s.to_str()).collect();
        assert!(args.windows(2).any(|p| p == ["-framerate", "120"]));
        assert!(args.windows(2).any(|p| p == ["-draw_mouse", "0"]));
        assert!(!args.contains(&"-thread_queue_size"));
        assert!(!args.contains(&"-r"));
    }

    #[test]
    fn static_wayland_frames_only_mark_elapsed_holds() {
        let period = Duration::from_secs_f64(1. / 30.);
        assert!(!hold_frame(Duration::from_secs(5), period, false, false));
        assert!(!hold_frame(Duration::from_millis(100), period, true, false));
        assert!(hold_frame(Duration::from_secs(1), period, true, false));
        assert!(!hold_frame(Duration::from_millis(5), period, false, true));
        assert!(hold_frame(Duration::from_millis(100), period, false, true));
    }

    #[test]
    fn wayland_replay_stops_on_revocation_even_after_an_idle_timeout() {
        let mut stream = [
            Err(RecvTimeoutError::Timeout),
            Ok(xcap::Frame::new(1, 1, vec![2; 4])),
            Err(RecvTimeoutError::Disconnected),
        ]
        .into_iter();
        let mut written = Vec::new();
        pipe_frames(
            &mut written,
            xcap::Frame::new(1, 1, vec![1; 4]),
            |_| {
                stream
                    .next()
                    .expect("a disconnected stream must not be retried")
            },
            &AtomicBool::new(false),
            Duration::ZERO,
            true,
        );
        assert_eq!(stream.len(), 0);
        assert_eq!(written, [1, 1, 1, 1, 2, 2, 2, 2]);
    }

    #[test]
    fn audio_device_parsing() {
        let text = r#"[dshow] "Stereo Mix" (audio)
[dshow] "Laptop camera" (video)
[dshow] "USB microphone (headset)" (audio)
[dshow]   Alternative name "@device_cm_headset"
[dshow] "USB microphone (headset)" (audio)
[dshow]   Alternative name "@device_cm_other"
[dshow] "Stream out" (audio)
[dshow]   Alternative name "@device_cm_output"
[dshow] "Invalid:video=Camera" (audio)
[dshow] "Line in" (audio)"#;
        let inputs = || directshow_mics(text, Some("@device_cm_output"));
        let mics = inputs();
        assert_eq!(mics.len(), 3);
        assert_eq!(mics[0].name, "USB microphone (headset)");
        assert!(mics[0].primary);
        assert!(!mics[1].primary);
        assert_eq!(
            select_microphone(inputs(), None).unwrap(),
            "@device_cm_headset"
        );
        assert_eq!(
            select_microphone(inputs(), Some("@device_cm_other")).unwrap(),
            "@device_cm_other"
        );
        assert_eq!(
            select_microphone(inputs(), Some("Line in")).unwrap(),
            "Line in"
        );
        assert!(select_microphone(inputs(), Some("removed")).is_err());
        assert!(select_microphone(inputs(), Some("Invalid:video=Camera")).is_err());
        assert!(select_microphone(vec![], None).is_err());
    }
}
