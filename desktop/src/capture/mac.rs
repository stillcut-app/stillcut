//! macOS 15+ uses the OS screen compositor, scaler and H.264 writer directly.
//! Only the still and small source preview are ever converted to CPU RGBA.
#[cfg(stillcut_mac_fixture)]
#[path = "../../tests/fixtures/owned_window.rs"]
pub(crate) mod fixture;
use super::{
    Anchor, Bounds, Capabilities, Options, Source, Still, Target, mac_camera, recording_fps,
    refresh_hz, video_size,
};
use anyhow::{Context, Result, bail, ensure};
use image::RgbaImage;
use objc2::MainThreadMarker;
use objc2_app_kit::NSScreen;
use objc2_core_graphics::{
    CGDisplayBounds, CGDisplayCopyDisplayMode, CGDisplayMode, CGMainDisplayID,
};
use objc2_foundation::{NSNumber, NSString};
use screencapturekit::{
    cg::CGRect,
    content_sharing_picker::{
        SCContentSharingPicker as Picker, SCContentSharingPickerConfiguration as PickerConfig,
        SCContentSharingPickerMode as PickerMode, SCPickerEvent, SCPickerFilterOutcome,
        SCPickerSubscription,
    },
    prelude::*,
    recording_output::{
        RecordingCallbacks, SCRecordingOutput, SCRecordingOutputCodec,
        SCRecordingOutputConfiguration, SCRecordingOutputFileType,
    },
    screenshot_manager::{CGImageExt, SCScreenshotManager},
    shareable_content::SCShareableContentInfo,
    stream::SCShareableContentStyle as Style,
};
use std::{
    path::Path,
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant},
};
use tauri::AppHandle;
use tokio::sync::oneshot;

const MAX_FPS: u32 = 120;

pub(super) fn caps() -> Capabilities {
    Capabilities {
        platform: "macos",
        max_fps: MAX_FPS,
        refresh_rate: None,
        auto_pixel_budget: None,
        primary_pixels: None,
        wayland: false,
        requires_display_selection: false,
        supports_window_recording: true,
        supports_quality: false,
        supports_camera_overlay: true,
        supports_mic: true,
        supports_system_audio: true,
        supports_pause: true,
        recording_bar: true,
        supports_auto_zoom: true,
        supports_click_points: true,
        supports_cursor_path: true,
        supports_cursor_toggle: true,
    }
}

struct Screen {
    id: u32,
    bounds: Bounds,
    hz: Option<u32>,
}

#[derive(Default)]
pub(super) struct ScreenRates(Vec<Screen>);

fn mode_rate(id: u32) -> Option<u32> {
    let mode = CGDisplayCopyDisplayMode(id)?;
    refresh_hz(CGDisplayMode::refresh_rate(Some(&mode)))
}

fn overlap(a: Bounds, b: Bounds) -> u64 {
    let extent = |a: i32, width: u32, b: i32, length: u32| {
        let left = i64::from(a.max(b));
        let right = (i64::from(a) + i64::from(width)).min(i64::from(b) + i64::from(length));
        (right - left).max(0) as u64
    };
    extent(a.x, a.width, b.x, b.width) * extent(a.y, a.height, b.y, b.height)
}

impl ScreenRates {
    fn display(&self, id: u32) -> Option<u32> {
        self.0
            .iter()
            .find(|display| display.id == id)
            .and_then(|display| display.hz)
            .or_else(|| mode_rate(id))
    }

    fn window(&self, frame: Bounds) -> Option<u32> {
        // A window can straddle monitors with different refresh rates.
        // ScreenCaptureKit and CoreGraphics use the same top-left origin.
        self.0
            .iter()
            .map(|display| (overlap(frame, display.bounds), display.hz))
            .filter(|(area, _)| *area > 0)
            .max_by_key(|(area, _)| *area)
            .and_then(|(_, hz)| hz)
    }
}

// NSScreen is main-thread only. Pass plain numbers back to the capture
// worker, never AppKit objects. No stream, image, or consent prompt here.
pub(super) async fn screen_rates(app: &AppHandle) -> ScreenRates {
    let (send, receive) = tokio::sync::oneshot::channel();
    if app
        .run_on_main_thread(move || {
            let Some(main) = MainThreadMarker::new() else {
                return;
            };
            // NSScreen.CGDirectDisplayID is macOS 26+. Use the display number
            // from the device description so macOS 15 follows the same path.
            let key = NSString::from_str("NSScreenNumber");
            let data = NSScreen::screens(main)
                .to_vec()
                .into_iter()
                .filter_map(|screen| {
                    let number = screen.deviceDescription().objectForKey(&key)?;
                    let id = number.downcast_ref::<NSNumber>()?.unsignedIntValue();
                    let bounds = CGDisplayBounds(id);
                    // Variable-refresh modes can report zero through CoreGraphics.
                    let hz = mode_rate(id)
                        .or_else(|| refresh_hz(screen.maximumFramesPerSecond() as f64));
                    Some(Screen {
                        id,
                        bounds: Bounds {
                            x: bounds.origin.x.round() as i32,
                            y: bounds.origin.y.round() as i32,
                            width: bounds.size.width.round() as u32,
                            height: bounds.size.height.round() as u32,
                        },
                        hz,
                    })
                })
                .collect();
            let _ = send.send(ScreenRates(data));
        })
        .is_err()
    {
        return ScreenRates::default();
    }
    tokio::time::timeout(Duration::from_secs(1), receive)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default()
}

pub(super) async fn primary_refresh(app: &AppHandle) -> Option<u32> {
    let id = CGMainDisplayID();
    if let Some(rate) = mode_rate(id) {
        return Some(rate);
    }
    screen_rates(app).await.display(id)
}

const PERMISSION: &str = "Use the macOS picker for this capture, or enable Screen & System Audio Recording for this copy of Stillcut and reopen it.";
const PICKER_FAILED: &str =
    "The macOS picker couldn’t open. Close any other screen picker and try again.";
const CANCELLED: &str = "Capture cancelled";

// The Swift bridge for these two operations returns a localized description,
// not the SCStreamError code. Track the failing operation instead of matching
// English error strings or assuming an OS permission was definitely denied.
#[derive(Debug)]
enum ScreenRead {
    Sources,
    Image,
}

impl std::fmt::Display for ScreenRead {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Sources => PERMISSION,
            Self::Image => "macOS couldn’t capture the selected source. Check that it’s still visible and try again.",
        })
    }
}

impl std::error::Error for ScreenRead {}

fn content(visible_only: bool) -> Result<SCShareableContent> {
    // Enumerating every window requires persistent access. Avoid re-prompting
    // from a thumbnail, onboarding or focus change.
    ensure!(crate::permissions::screen_granted(), ScreenRead::Sources);
    SCShareableContent::create()
        .with_on_screen_windows_only(visible_only)
        .with_exclude_desktop_windows(true)
        .get()
        .map_err(|_| {
            crate::permissions::use_screen_picker();
            ScreenRead::Sources.into()
        })
}

pub(super) fn sources(rates: &ScreenRates, include_windows: bool) -> Result<Vec<Source>> {
    let content = content(true)?;
    let snapshot = content
        .snapshot()
        .context("Could not read the open windows.")?;
    let primary = CGMainDisplayID();
    let mut list = Vec::new();
    for screen in snapshot.displays {
        list.push(Source {
            id: format!("display:{}", screen.display_id),
            kind: "display",
            name: format!("Display {}", list.len() + 1),
            width: screen.width.max(0) as u32,
            height: screen.height.max(0) as u32,
            primary: primary == screen.display_id,
            refresh_rate: rates.display(screen.display_id),
        });
    }
    list.sort_by_key(|s| !s.primary);
    if !include_windows {
        return Ok(list);
    }
    for window in snapshot.windows {
        if window.window_layer != 0
            || !window.is_on_screen
            || window.frame.size.width < 64.
            || window.frame.size.height < 48.
        {
            continue;
        }
        let Some(app) = window
            .owning_app_index
            .and_then(|idx| snapshot.applications.get(idx))
        else {
            continue;
        };
        if app.process_id == std::process::id() as i32 {
            continue;
        }
        let label = window.title.as_deref().unwrap_or("").trim();
        let name = if label.is_empty() || label == app.application_name {
            app.application_name.clone()
        } else {
            format!("{} · {}", app.application_name, label)
        };
        list.push(Source {
            id: format!("window:{}", window.window_id),
            kind: "window",
            name,
            width: window.frame.size.width.round() as u32,
            height: window.frame.size.height.round() as u32,
            primary: false,
            refresh_rate: rates.window(bounds(window.frame)),
        });
    }
    Ok(list)
}

fn bounds(frame: CGRect) -> Bounds {
    Bounds {
        x: frame.origin.x.round() as i32,
        y: frame.origin.y.round() as i32,
        width: frame.size.width.round() as u32,
        height: frame.size.height.round() as u32,
    }
}

#[derive(Clone)]
pub(super) struct Capture {
    filter: SCContentFilter,
    bounds: Bounds,
    pixels: (u32, u32),
    target: Target,
    owner: Option<u32>,
    // Keep the system picker active through acquisition, including the handoff
    // from a frozen area preview to recording. Nothing is persisted to disk.
    _picker: Option<Arc<SCPickerSubscription>>,
}

fn picker_configuration(window: bool) -> Result<PickerConfig> {
    let mut config = PickerConfig::new()?;
    config.set_allowed_picker_modes(&[if window {
        PickerMode::SingleWindow
    } else {
        PickerMode::SingleDisplay
    }]);
    config.set_allows_changing_selected_content(false);
    config.set_excluded_bundle_ids(&["app.stillcut.desktop"])?;
    Ok(config)
}

fn display_bounds(id: u32) -> Bounds {
    let rect = CGDisplayBounds(id);
    Bounds {
        x: rect.origin.x.round() as i32,
        y: rect.origin.y.round() as i32,
        width: rect.size.width.round() as u32,
        height: rect.size.height.round() as u32,
    }
}

fn pick_display(
    id: Option<u32>,
    frame: Bounds,
    rates: &ScreenRates,
    region: bool,
) -> Result<(Target, Bounds)> {
    // Before 15.2, filters do not expose display IDs. A single physical
    // display is unambiguous. Never guess based on a matching resolution.
    let screen = match id {
        Some(id) => rates.0.iter().find(|s| s.id == id),
        None if rates.0.len() == 1 => rates.0.first(),
        None => None,
    };
    if let Some(s) = screen {
        ensure!(
            s.bounds.width == frame.width && s.bounds.height == frame.height,
            "The display changed. Choose it again."
        );
        return Ok((Target::Display(s.id), s.bounds));
    }
    ensure!(
        !region,
        "To select an area on this setup, enable Screen & System Audio Recording for Stillcut and reopen it."
    );
    Ok((Target::Display(0), frame))
}

fn picker_style(window: bool) -> Style {
    if window {
        Style::Window
    } else {
        Style::Display
    }
}

fn present_picker(
    window: bool,
    send: oneshot::Sender<crate::Cmd<SCContentFilter>>,
) -> crate::Cmd<Option<SCPickerSubscription>> {
    let config = picker_configuration(window).map_err(|_| PICKER_FAILED)?;
    if !objc2::available!(macos = 15.2) {
        // The observer bridge reads includedDisplays/includedWindows on every
        // event. Those properties are only public on 15.2+. On 15.0–15.1 use
        // the filter-only callback, which also handles its own teardown.
        Picker::show_filter(&config, move |choice| {
            let _ = send.send(match choice {
                SCPickerFilterOutcome::Filter(filter) => Ok(filter),
                SCPickerFilterOutcome::Cancelled => Err(CANCELLED.into()),
                SCPickerFilterOutcome::Error(_) => Err(PICKER_FAILED.into()),
            });
        });
        return Ok(None);
    }
    Picker::set_default_configuration(&config).map_err(|_| PICKER_FAILED)?;
    let send = Mutex::new(Some(send));
    let subscription = Picker::add_observer(move |event| {
        // Ignore updates to a different stream, e.g. an active Instant Replay.
        let selection = match event {
            SCPickerEvent::Updated {
                result,
                stream: None,
            } => Ok(result.filter()),
            SCPickerEvent::Cancelled { stream: None } => Err(CANCELLED.into()),
            SCPickerEvent::Failed(_) => Err(PICKER_FAILED.into()),
            _ => return,
        };
        if let Ok(mut slot) = send.lock()
            && let Some(sender) = slot.take()
        {
            let _ = sender.send(selection);
        }
    })
    .map_err(|_| PICKER_FAILED)?;
    Picker::present_using_style(picker_style(window)).map_err(|_| PICKER_FAILED)?;
    Ok(Some(subscription))
}

fn needs_picker(target: Target, broad_access: impl FnOnce() -> bool) -> bool {
    // An explicitly scoped request need not even query the persistent grant.
    matches!(target, Target::Window(0) | Target::Display(0)) || !broad_access()
}

pub(super) async fn choose(
    app: &AppHandle,
    target: Target,
    overlay: bool,
) -> crate::Cmd<Option<Capture>> {
    if !needs_picker(target, crate::permissions::screen_granted) {
        return Ok(None);
    }
    pick(app, target, overlay).await.map(Some)
}

/// A system-selected filter is scoped to the user's choice. Do not query
/// SCShareableContent to rebuild it, which would require broad screen access.
async fn pick(app: &AppHandle, target: Target, overlay: bool) -> crate::Cmd<Capture> {
    let window = matches!(target, Target::Window(_));
    let (send, receive) = oneshot::channel();
    let (installed, ready) = oneshot::channel();
    // Both the picker singleton and its configuration are main-thread UI.
    // Dispatch explicitly instead of relying on the bridge's worker-thread
    // check for whether the main run loop happens to have a mode right now.
    app.run_on_main_thread(move || {
        let _ = installed.send(present_picker(window, send));
    })
    .map_err(|_| PICKER_FAILED)?;
    let subscription = ready.await.map_err(|_| PICKER_FAILED)??;
    let filter = match tokio::time::timeout(Duration::from_secs(180), receive).await {
        Ok(choice) => choice.map_err(|_| PICKER_FAILED)??,
        Err(_) => {
            if subscription.is_none() {
                Picker::deactivate();
            }
            return Err("The macOS picker timed out. Choose a source again.".into());
        }
    };
    if filter.style().ok() != Some(picker_style(window)) {
        return Err("Choose a single display or window to capture.".into());
    }
    let frame = bounds(filter.content_rect());
    let (target, bounds, owner) = if window {
        let windows = filter.included_windows();
        let focused = windows.first();
        let owner = focused
            .and_then(|w| w.owning_application())
            .map(|a| a.process_id() as u32);
        if owner == Some(std::process::id()) || windows.len() > 1 {
            return Err("Choose one window from another app.".into());
        }
        (
            Target::Window(focused.map_or(0, |w| w.window_id())),
            frame,
            owner,
        )
    } else {
        let displays = filter.included_displays();
        if displays.len() > 1 {
            return Err("Choose a single display to capture.".into());
        }
        let id = displays
            .first()
            .map(|d| d.display_id())
            .filter(|id| *id != 0);
        // Use the display chosen by macOS, even if AppKit is still closing
        // the picker. Only older filters without a display ID need NSScreen.
        let rates = if let Some(id) = id {
            ScreenRates(vec![Screen {
                id,
                bounds: display_bounds(id),
                hz: None,
            }])
        } else {
            screen_rates(app).await
        };
        let (target, rect) = crate::friendly(pick_display(id, frame, &rates, overlay))?;
        (target, rect, None)
    };
    if bounds.width == 0 || bounds.height == 0 {
        return Err("That source is no longer visible. Choose another.".into());
    }
    let scale = filter.point_pixel_scale().clamp(1., 4.);
    let pixels = SCShareableContentInfo::for_filter(&filter)
        .map(|i| i.pixel_size())
        .filter(|(w, h)| *w > 0 && *h > 0)
        .unwrap_or((
            (bounds.width as f32 * scale).round() as u32,
            (bounds.height as f32 * scale).round() as u32,
        ));
    Ok(Capture {
        filter,
        bounds,
        pixels,
        target,
        owner,
        _picker: subscription.map(Arc::new),
    })
}

impl Capture {
    fn resolve(target: Target, picked: Option<&Self>) -> Result<Self> {
        let Some(picked) = picked else {
            return Self::new(target);
        };
        if let Target::Display(id) = picked.target
            && id != 0
        {
            ensure!(
                display_bounds(id) == picked.bounds,
                "The display changed. Choose the recording area again."
            );
        }
        Ok(picked.clone())
    }

    fn new(target: Target) -> Result<Self> {
        // A picker placeholder has no preview. Never enumerate every source
        // just to discover that the placeholder has no concrete display ID.
        ensure!(
            !matches!(target, Target::Window(0) | Target::Display(0)),
            "Choose a source in the macOS picker first."
        );
        // A display filter excludes this app even when the launcher is
        // already hidden and the recording bar has not appeared yet.
        let available = content(matches!(target, Target::Window(_)))?;
        let (filter, rect, target, owner) = match target {
            Target::Window(id) => {
                let window = available
                    .windows()
                    .into_iter()
                    .find(|w| w.window_id() == id && w.is_on_screen())
                    .context("That window is no longer visible. Choose another source.")?;
                let frame = window.frame();
                let owner = window
                    .owning_application()
                    .map(|app| app.process_id() as u32);
                ensure!(
                    owner.is_some() && owner != Some(std::process::id()),
                    "Choose an open window from another app."
                );
                let filter = SCContentFilter::create().with_window(&window).build()?;
                (filter, frame, target, owner)
            }
            Target::Display(_) | Target::Primary => {
                let id = match target {
                    Target::Display(id) => id,
                    _ => CGMainDisplayID(),
                };
                let display = available
                    .displays()
                    .into_iter()
                    .find(|d| d.display_id() == id)
                    .context("That display is disconnected. Select another one.")?;
                let frame = display.frame();
                let apps = available.applications();
                let own = apps
                    .iter()
                    .filter(|a| a.process_id() == std::process::id() as i32)
                    .collect::<Vec<_>>();
                let filter = SCContentFilter::create()
                    .with_display(&display)
                    .with_excluding_applications(&own, &[])
                    .with_include_menu_bar(true)
                    .build()?;
                (filter, frame, Target::Display(id), None)
            }
        };
        let bounds = bounds(rect);
        let pixels = SCShareableContentInfo::for_filter(&filter)
            .map(|i| i.pixel_size())
            .filter(|(w, h)| *w > 0 && *h > 0)
            .unwrap_or((bounds.width, bounds.height));
        ensure!(
            pixels.0 > 0 && pixels.1 > 0 && bounds.width > 0 && bounds.height > 0,
            "That source is no longer visible."
        );
        Ok(Self {
            filter,
            bounds,
            pixels,
            target,
            owner,
            _picker: None,
        })
    }
}

pub(super) fn screenshot(target: Target, preview: bool) -> Result<Still> {
    still(Capture::new(target)?, preview)
}

fn recover_with_picker(scoped: bool, error: &anyhow::Error) -> bool {
    !scoped && error.is::<ScreenRead>()
}

/// Only this explicit capture action can recover by presenting a picker.
/// A failed preview, a closed window, and a local PNG error must never do so.
pub(super) async fn take(
    app: &AppHandle,
    target: Target,
    overlay: bool,
) -> crate::Cmd<(Still, Option<Capture>)> {
    let mut picked = choose(app, target, overlay).await?;
    loop {
        let scoped = picked.is_some();
        let result = tauri::async_runtime::spawn_blocking({
            let app = app.clone();
            move || -> Result<_> {
                crate::ui::hide(&app)?;
                let hidden = Instant::now();
                // Resolve in parallel with the compositor retiring our window.
                // Scoped captures must also wait for the macOS picker to fade.
                let source = Capture::resolve(target, picked.as_ref())?;
                let delay = Duration::from_millis(if scoped { 125 } else { 35 });
                if let Some(wait) = delay.checked_sub(hidden.elapsed()) {
                    std::thread::sleep(wait);
                }
                Ok((still(source, false)?, picked))
            }
        })
        .await
        .map_err(anyhow::Error::from)
        .and_then(|r| r);
        match result {
            Ok(frame) => return Ok(frame),
            Err(error) => {
                let _ = crate::ui::restore(app);
                if !recover_with_picker(scoped, &error) {
                    return Err(format!("{error:#}"));
                }
                // Stale broad grant. Never re-request it or retry a scoped
                // choice (including a cancellation) on the user's behalf.
                crate::permissions::use_screen_picker();
                picked = Some(pick(app, target, overlay).await?);
            }
        }
    }
}

fn still(source: Capture, preview: bool) -> Result<Still> {
    let (w, h) = source.pixels;
    let scale = if preview {
        (480.0 / f64::from(w)).min(320.0 / f64::from(h)).min(1.0)
    } else {
        1.
    };
    let (w, h) = (
        (w as f64 * scale).round().max(1.) as u32,
        (h as f64 * scale).round().max(1.) as u32,
    );
    ensure!(
        w as u64 * h as u64 <= 64_000_000,
        "Select a smaller window."
    );
    let config = SCStreamConfiguration::new()
        .with_width(w)
        .with_height(h)
        .with_shows_cursor(false)
        .with_ignores_shadows_single_window(true)?;
    let image = SCScreenshotManager::capture_image(&source.filter, &config)
        .map_err(|_| ScreenRead::Image)?;
    let pixels = RgbaImage::from_raw(
        image.width() as u32,
        image.height() as u32,
        image.rgba_data()?,
    )
    .context("The screenshot format was not readable.")?;
    Ok(Still {
        pixels,
        display: source.bounds,
        resolved: source.target,
    })
}

pub(super) type Terminal = mpsc::Receiver<Result<(), String>>;

/// Prepare the exact same filtered, permission-checked stream for recordings
/// and instant replay. A replay keeps this stream for its entire lifetime.
pub(super) struct Prepared {
    pub(super) stream: SCStream,
    anchor: Anchor,
    frame: Bounds,
    display: Bounds,
    size: (u32, u32),
    fps: u32,
}

pub(super) struct Driver {
    pub(super) anchor: Anchor,
    pub(super) started: std::time::Instant,
    stream: SCStream,
    output: SCRecordingOutput,
    camera: Option<mac_camera::Recording>,
    terminal: Terminal,
    status: Option<Result<(), String>>,
    frame: Bounds,
    display: Bounds,
}

impl Prepared {
    pub(super) fn new(opts: &Options) -> Result<Self> {
        if opts.mic {
            crate::permissions::authorize_microphone()?;
        }
        let src = Capture::resolve(opts.target, opts.picked.as_ref())?;
        opts.validate_display(src.bounds)?;
        let frame = src.bounds.crop(opts.region)?;
        let (sw, sh) = src.pixels;
        let width = (sw as f64 * frame.width as f64 / src.bounds.width as f64).round() as u32;
        let height = (sh as f64 * frame.height as f64 / src.bounds.height as f64).round() as u32;
        let (w, h) = video_size(width, height, opts.height)?;
        let anchor = Anchor::check(opts, src.target, src.owner, w, h)?;
        let refresh = match src.target {
            Target::Display(0) => None,
            Target::Display(id) => opts.rates.display(id),
            Target::Window(_) => opts.rates.window(src.bounds),
            Target::Primary => opts.rates.display(CGMainDisplayID()),
        };
        let ceiling = if opts.overlay.is_some() { 60 } else { MAX_FPS };
        let fps = recording_fps(opts.fps, refresh, ceiling, opts.height);
        let mut cfg = SCStreamConfiguration::new()
            .with_width(w)
            .with_height(h)
            // This sets minimumFrameInterval to CMTime(1, fps). The macOS
            // writer receives only real updates delivered by the compositor.
            .with_fps(fps)
            .with_pixel_format(PixelFormat::YCbCr_420v)
            .with_scales_to_fit(true)
            .with_queue_depth(if fps > 60 { 6 } else { 4 })
            .with_shows_cursor(opts.cursor)
            .with_ignores_shadows_single_window(true)?
            .with_captures_audio(opts.system)
            .with_captures_microphone(opts.mic)?
            .with_excludes_current_process_audio(true)
            .with_sample_rate(48000)
            .with_channel_count(2);
        if opts.mic
            && let Some(id) = opts.mic_id.as_deref().filter(|v| !v.is_empty())
        {
            ensure!(
                screencapturekit::audio_devices::AudioInputDevice::list()
                    .iter()
                    .any(|m| m.id == id),
                "That microphone is disconnected. Choose another device."
            );
            cfg = cfg.with_microphone_capture_device_id(id)?;
        }
        if opts.region.is_some() {
            cfg = cfg.with_source_rect(CGRect::new(
                (frame.x - src.bounds.x) as f64,
                (frame.y - src.bounds.y) as f64,
                frame.width as f64,
                frame.height as f64,
            ));
        }
        let stream = SCStream::new(&src.filter, &cfg)?;
        Ok(Self {
            stream,
            anchor,
            frame,
            display: src.bounds,
            size: (w, h),
            fps,
        })
    }

    pub(super) fn output(
        path: &Path,
        callbacks: RecordingCallbacks,
    ) -> Result<(SCRecordingOutput, Terminal)> {
        let record = SCRecordingOutputConfiguration::new()?
            .with_output_url(path)?
            .with_video_codec(SCRecordingOutputCodec::H264)
            .with_output_file_type(SCRecordingOutputFileType::MP4);
        let (tx, terminal) = mpsc::channel();
        let fail = tx.clone();
        let delegate = callbacks
            .on_finish(move || {
                let _ = tx.send(Ok(()));
            })
            .on_fail(move |e| {
                let _ = fail.send(Err(e));
            });
        let output = SCRecordingOutput::new_with_delegate(&record, delegate)
            .context("The Mac screen recorder is unavailable.")?;
        Ok((output, terminal))
    }
}

impl Driver {
    pub fn start(opts: &Options, path: &Path) -> Result<Self> {
        let Prepared {
            stream,
            anchor,
            frame,
            display,
            size: (w, h),
            fps,
        } = Prepared::new(opts)?;
        let (output, terminal) = Prepared::output(path, RecordingCallbacks::new())?;
        stream.add_recording_output(&output)?;
        // Warm up the exact selected camera, but write no camera frames
        // until ScreenCaptureKit has successfully started this segment.
        let camera = opts
            .overlay
            .as_ref()
            .map(|device| mac_camera::Recording::prepare(device, path, w, h, fps))
            .transpose()?;
        stream.start_capture().context("Recording could not start. Check your macOS recording permissions or lower the resolution.")?;
        let recording = Self {
            anchor,
            started: std::time::Instant::now(),
            stream,
            output,
            camera,
            terminal,
            status: None,
            frame,
            display,
        };
        if let Some(camera) = &recording.camera
            && let Err(error) = camera.arm()
        {
            recording.discard();
            return Err(error);
        }
        Ok(recording)
    }

    pub fn pointer_frame(&self) -> Option<Bounds> {
        let Target::Display(id) = self.anchor.target else {
            return None;
        };
        // ScreenCaptureKit follows a display when its desktop origin moves.
        // Never sample the former location if the layout changed mid-take.
        (id != 0 && display_bounds(id) == self.display).then_some(self.frame)
    }

    pub fn ended(&mut self) -> bool {
        if self.status.is_none() {
            self.status = self.terminal.try_recv().ok();
        }
        self.status.is_some()
            || self
                .camera
                .as_ref()
                .is_some_and(mac_camera::Recording::ended)
    }

    pub fn file_size(&self, path: &Path) -> u64 {
        // On some systems the URL grows before the delegate updates its
        // byte count. Either signal can trigger a safe finalization.
        let reported = self.output.recorded_file_size().max(0) as u64;
        std::fs::metadata(path)
            .map_or(reported, |file| file.len().max(reported))
            .saturating_add(self.camera.as_ref().map_or(0, mac_camera::Recording::bytes))
    }

    pub fn discard(self) {
        // Stop the OS stream and detach its output before unlinking the file.
        // Discard needs no duration or successful movie finalization.
        if let Some(camera) = &self.camera {
            camera.disarm();
        }
        let _ = self.stream.stop_capture();
        drop(self.camera);
        let _ = self.stream.remove_recording_output(&self.output);
    }

    pub fn finish(self) -> Result<(f64, Option<mac_camera::Clip>)> {
        // ScreenCaptureKit flushes the MP4 after stopCapture completes.
        // Do not hand the URL to the webview until the delegate confirms it.
        let camera_ok = !self
            .camera
            .as_ref()
            .is_some_and(mac_camera::Recording::ended);
        if let Some(camera) = &self.camera {
            camera.disarm();
        }
        let stopped = self.stream.stop_capture();
        let clip = self
            .camera
            .filter(|_| camera_ok)
            .and_then(mac_camera::Recording::finish);
        let status = self
            .status
            .or_else(|| self.terminal.recv_timeout(Duration::from_secs(15)).ok());
        let duration = self
            .output
            .recorded_duration()
            .as_seconds()
            .unwrap_or_default();
        let _ = self.stream.remove_recording_output(&self.output);
        match status {
            Some(Ok(())) => Ok((duration, clip)),
            Some(Err(e)) => bail!("macOS couldn’t finish the recording. {e}"),
            None => {
                stopped?;
                bail!("macOS didn’t finalize this recording in time.");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picker_is_explicit_or_a_fallback_for_missing_broad_access() {
        for target in [Target::Primary, Target::Display(13), Target::Window(42)] {
            assert!(!needs_picker(target, || true));
            assert!(needs_picker(target, || false));
        }
        for target in [Target::Window(0), Target::Display(0)] {
            assert!(needs_picker(target, || panic!("unexpected preflight")));
        }
        assert_eq!(picker_style(true), Style::Window);
        assert_eq!(picker_style(false), Style::Display);
    }

    #[test]
    fn a_stale_grant_recovers_once_but_other_failures_never_present_ui() {
        for operation in [ScreenRead::Sources, ScreenRead::Image] {
            let failure = anyhow::Error::from(operation).context("capture");
            assert!(recover_with_picker(false, &failure));
            assert!(!recover_with_picker(true, &failure));
        }
        for message in [
            CANCELLED,
            PICKER_FAILED,
            "Window closed",
            "Disk full",
            PERMISSION,
        ] {
            // Text matching is unsafe: localized messages can describe several
            // unrelated operations, including the user's explicit cancellation.
            let failure = anyhow::anyhow!(message);
            assert!(!recover_with_picker(false, &failure));
            assert!(!recover_with_picker(true, &failure));
        }
    }

    #[test]
    fn picker_is_scoped_and_never_guesses_between_identical_monitors() {
        let frame = Bounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        let left = Bounds { x: -1920, ..frame };
        let mut rates = ScreenRates(vec![Screen {
            id: 7,
            bounds: left,
            hz: Some(60),
        }]);
        assert_eq!(
            pick_display(None, frame, &rates, true).unwrap(),
            (Target::Display(7), left)
        );
        rates.0.push(Screen {
            id: 8,
            bounds: frame,
            hz: Some(120),
        });
        assert!(pick_display(None, frame, &rates, true).is_err());
        assert!(pick_display(Some(9), frame, &rates, true).is_err());
        assert_eq!(
            pick_display(None, frame, &rates, false).unwrap().0,
            Target::Display(0)
        );
        assert_eq!(
            pick_display(Some(7), frame, &rates, true).unwrap(),
            (Target::Display(7), left)
        );
        assert!(
            pick_display(
                Some(7),
                Bounds {
                    width: 1280,
                    ..frame
                },
                &rates,
                true
            )
            .is_err()
        );
        for (window, mode) in [
            (false, PickerMode::SingleDisplay),
            (true, PickerMode::SingleWindow),
        ] {
            let config = picker_configuration(window).unwrap();
            assert_eq!(config.allowed_picker_modes(), vec![mode]);
            assert!(!config.allows_changing_selected_content());
            assert!(
                config
                    .excluded_bundle_ids()
                    .iter()
                    .any(|id| id == "app.stillcut.desktop")
            );
        }
    }

    #[test]
    fn windows_follow_the_screen_with_the_most_visible_area() {
        let display = |id, x, hz| Screen {
            id,
            bounds: Bounds {
                x,
                y: 0,
                width: 1920,
                height: 1080,
            },
            hz: Some(hz),
        };
        let rates = ScreenRates(vec![display(7, -1920, 60), display(9, 0, 120)]);
        let window = |x| Bounds {
            x,
            y: 100,
            width: 800,
            height: 600,
        };
        assert_eq!(rates.window(window(-700)), Some(60));
        assert_eq!(rates.window(window(-210)), Some(120));
        assert_eq!(rates.window(window(2100)), None);
        assert_eq!(rates.display(7), Some(60));
        assert_eq!(rates.display(9), Some(120));
    }

    #[test]
    fn configuration_uses_requested_minimum_frame_interval() {
        for fps in [15, 24, 30, 60, 90, 120] {
            let config = SCStreamConfiguration::new().with_fps(fps);
            assert_eq!(config.fps(), fps);
        }
    }
}
