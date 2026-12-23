//! macOS 15+ uses the OS screen compositor, scaler and H.264 writer directly.
//! Only the still and small source preview are ever converted to CPU RGBA.
#[cfg(stillcut_mac_fixture)]
#[path = "../../tests/fixtures/owned_window.rs"]
pub(crate) mod fixture;
mod one_frame;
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
    error::{SCError, SCStreamErrorCode},
    prelude::*,
    recording_output::{
        RecordingCallbacks, SCRecordingOutput, SCRecordingOutputCodec,
        SCRecordingOutputConfiguration, SCRecordingOutputFileType,
    },
    screenshot_manager::{CGImageExt, SCScreenshotManager},
    shareable_content::SCShareableContentInfo,
    stream::{SCShareableContentStyle as Style, delegate_trait::StreamCallbacks},
};
use std::{
    path::Path,
    sync::{Arc, Mutex, OnceLock, mpsc},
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

const PERMISSION: &str = "Screen access is unavailable for this copy of Stillcut.";
const PICKER_FAILED: &str =
    "The macOS picker couldn’t open. Close any other screen picker and try again.";
const CANCELLED: &str = "Capture cancelled";

// A failed preflight identifies the running copy, not the switch for any
// previous installation. It is never a request to show the system picker.
fn require_screen_access() -> Result<()> {
    ensure!(crate::permissions::screen_granted(), PERMISSION);
    Ok(())
}

fn content(visible_only: bool) -> Result<SCShareableContent> {
    // Enumerating every window requires persistent access. Avoid re-prompting
    // from a thumbnail, onboarding or focus change.
    require_screen_access()?;
    SCShareableContent::create()
        .with_on_screen_windows_only(visible_only)
        .with_exclude_desktop_windows(true)
        .get()
        .map_err(|_| anyhow::anyhow!(PERMISSION))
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
    ensure!(
        frame.width > 0 && frame.height > 0,
        "That display is no longer visible. Choose another."
    );
    // Before 15.2, filters do not expose display IDs. A single physical
    // display is unambiguous. Never guess based on a matching resolution.
    let screen = match id {
        Some(id) => rates.0.iter().find(|s| s.id == id),
        None if rates.0.len() == 1 => rates.0.first(),
        None => None,
    };
    if let Some(s) = screen {
        ensure!(
            s.bounds.width > 0 && s.bounds.height > 0,
            "That display is disconnected. Choose another."
        );
        if s.bounds.width == frame.width && s.bounds.height == frame.height {
            return Ok((Target::Display(s.id), s.bounds));
        }
        ensure!(
            !region,
            "The display changed. Choose the recording area again."
        );
        // A whole-source recording needs only the approved filter. Its
        // drawable area can differ from the nominal desktop size. Keep its
        // exact extent and disable pointer metadata instead of guessing at
        // global coordinates or rebuilding the filter with broader access.
        return Ok((Target::Display(0), frame));
    }
    ensure!(
        id.is_none(),
        "That display is disconnected. Choose another."
    );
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

type PickerReply = oneshot::Sender<crate::Cmd<SCContentFilter>>;

fn picker_event(reply: &Mutex<Option<PickerReply>>, event: SCPickerEvent) {
    // The singleton can also send updates for an unrelated active stream
    // (e.g. Instant Replay). Never let one consume this new selection.
    if matches!(
        event,
        SCPickerEvent::Updated {
            stream: Some(_),
            ..
        } | SCPickerEvent::Cancelled { stream: Some(_) }
    ) {
        return;
    }
    // Claim exactly one response before retaining a filter. A duplicate
    // approval after Cancel must not start recording or change the source.
    let Some(sender) = reply.lock().ok().and_then(|mut slot| slot.take()) else {
        return;
    };
    if sender.is_closed() {
        return;
    }
    let _ = sender.send(match event {
        SCPickerEvent::Updated { result, .. } => Ok(result.filter()),
        SCPickerEvent::Cancelled { .. } => Err(CANCELLED.into()),
        SCPickerEvent::Failed(_) => Err(PICKER_FAILED.into()),
    });
}

fn present_picker(window: bool, send: PickerReply) -> crate::Cmd<Option<SCPickerSubscription>> {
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
    let subscription =
        Picker::add_observer(move |event| picker_event(&send, event)).map_err(|_| PICKER_FAILED)?;
    Picker::present_using_style(picker_style(window)).map_err(|_| PICKER_FAILED)?;
    Ok(Some(subscription))
}

fn needs_picker(target: Target, broad_access: impl FnOnce() -> bool) -> crate::Cmd<bool> {
    match target {
        Target::Window(0) | Target::Display(0) => Ok(true),
        _ if broad_access() => Ok(false),
        _ => Err(PERMISSION.into()),
    }
}

// Resolve “main display” before we hide the launcher, wait for a camera,
// count down, or rotate replay segments. Losing the selected display must
// never redirect an in-flight request to a different one. Zero is reserved
// for an explicitly requested picker and cannot be a fallback here.
fn resolve_primary(target: Target, primary: impl FnOnce() -> u32) -> crate::Cmd<Target> {
    if target != Target::Primary {
        return Ok(target);
    }
    match primary() {
        0 => Err("The main display is disconnected. Select another one.".into()),
        id => Ok(Target::Display(id)),
    }
}

pub(super) fn pin_source(target: Target) -> crate::Cmd<Target> {
    resolve_primary(target, || CGMainDisplayID())
}

pub(super) async fn choose(
    app: &AppHandle,
    target: Target,
    overlay: bool,
) -> crate::Cmd<Option<Capture>> {
    if !needs_picker(target, crate::permissions::screen_granted)? {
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
        if !installed.is_closed() && !send.is_closed() {
            let _ = installed.send(present_picker(window, send));
        }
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
    // Both lookups are confined to the same approved filter. Do not query
    // the global list if its geometry is unavailable.
    let info = SCShareableContentInfo::for_filter(&filter)
        .map(|info| (bounds(info.content_rect()), info.pixel_size()));
    let mut frame = bounds(filter.content_rect());
    if (frame.width == 0 || frame.height == 0)
        && let Some((extent, _)) = info
    {
        frame = extent;
    }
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
    let pixels = info
        .map(|(_, size)| size)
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
    still(Capture::new(target)?, preview, false)
}

/// Direct capture never changes the user's target or opens another UI on
/// failure. Only an explicit picker request may acquire a scoped filter.
pub(super) async fn take(
    app: &AppHandle,
    target: Target,
    overlay: bool,
) -> crate::Cmd<(Still, Option<Capture>)> {
    let target = pin_source(target).inspect_err(|_| {
        let _ = crate::ui::restore(app);
    })?;
    let picked = choose(app, target, overlay).await.inspect_err(|_| {
        // A global screenshot shortcut leaves the launcher in the background.
        // Surface the recovery panel even when preflight failed before hide().
        let _ = crate::ui::restore(app);
    })?;
    let scoped = picked.is_some();
    let result = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        move || -> Result<_> {
            crate::ui::hide(&app)?;
            let hidden = Instant::now();
            let source = Capture::resolve(target, picked.as_ref())?;
            let delay = Duration::from_millis(if scoped { 125 } else { 35 });
            if let Some(wait) = delay.checked_sub(hidden.elapsed()) {
                std::thread::sleep(wait);
            }
            Ok((still(source, false, scoped)?, picked))
        }
    })
    .await
    .map_err(anyhow::Error::from)
    .and_then(|r| r);
    if result.is_err() {
        let _ = crate::ui::restore(app);
    }
    crate::friendly(result)
}

fn still(source: Capture, preview: bool, scoped: bool) -> Result<Still> {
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
    // A one-time picker grant authorizes a stream. On some macOS versions
    // SCScreenshotManager checks the app-wide grant again and rejects that
    // same filter. Use a single silent frame, keeping the grant for area video.
    let stream_frame = || {
        one_frame::read(&source.filter, &config).map_err(|error| {
            match error
                .downcast_ref::<SCError>()
                .and_then(SCError::stream_error_code)
            {
                Some(SCStreamErrorCode::UserStopped) => anyhow::anyhow!(CANCELLED),
                Some(SCStreamErrorCode::UserDeclined) => anyhow::anyhow!(PERMISSION),
                _ if !scoped && !crate::permissions::screen_granted() => {
                    anyhow::anyhow!(PERMISSION)
                }
                _ => error.context("Couldn’t read a frame from this source"),
            }
        })
    };
    let pixels = if scoped {
        stream_frame()?
    } else {
        match SCScreenshotManager::capture_image(&source.filter, &config) {
            Ok(image) => RgbaImage::from_raw(
                image.width() as u32,
                image.height() as u32,
                image.rgba_data()?,
            )
            .context("The screenshot format was not readable.")?,
            Err(_) if preview => bail!("Preview unavailable."),
            Err(_) => {
                // This bridge returns a localized ScreenshotError, without
                // a typed SCStreamErrorCode. Check the actual grant again
                // before trying one silent frame of the exact same filter.
                require_screen_access()?;
                stream_frame()?
            }
        }
    };
    Ok(Still {
        pixels,
        display: source.bounds,
        resolved: source.target,
    })
}

pub(super) type Terminal = mpsc::Receiver<Result<(), String>>;

#[derive(Debug)]
struct WriterStart {
    time: Instant,
    sealed: bool,
}

const NEED_SPACE: &str =
    "There isn’t enough free space to record. Free up disk space and try again.";
const STORAGE_STOP: &str =
    "macOS stopped recording because disk space is low. Review the saved clip before sharing.";

fn stream_notice(error: Option<&SCError>, sealed: bool) -> Result<Option<&'static str>> {
    if error.and_then(SCError::stream_error_code) != Some(SCStreamErrorCode::InsufficientStorage) {
        // A failure can arrive after the final watchdog poll, during Stop.
        // Even a playable file needs review if the stream ended unexpectedly.
        return Ok((sealed && error.is_some()).then_some(super::session::SOURCE_STOPPED));
    }
    // Only the writer's successful terminal callback can promise a saved clip.
    ensure!(sealed, NEED_SPACE);
    Ok(Some(STORAGE_STOP))
}

pub(super) fn stream_error_message(error: &SCError) -> String {
    use SCStreamErrorCode::*;
    match error.stream_error_code() {
        Some(UserStopped) => CANCELLED.into(),
        Some(UserDeclined) => PERMISSION.into(),
        Some(FailedToStartMicrophoneCapture) => "macOS couldn’t start the microphone. Check Microphone access or record without it.".into(),
        Some(FailedToStartAudioCapture) => "macOS couldn’t start system audio. Check Screen & System Audio Recording access or turn off system audio.".into(),
        Some(NoCaptureSource | NoDisplayList | NoWindowList) => "The selected source is no longer available. Choose another window or display.".into(),
        Some(InsufficientStorage) => NEED_SPACE.into(),
        _ => "macOS couldn’t record this source. Choose another source or try a lower frame rate.".into(),
    }
}

// Starting the stream and starting its MP4 writer are distinct events.
// Never tell the launcher that recording is active just because the stream
// started. A writer can fail, or the system can stop sharing, in between.
fn wait_for_writer(
    begun: &mpsc::Receiver<Instant>,
    terminal: &Terminal,
    stream_error: &OnceLock<SCError>,
    limit: Duration,
) -> Result<WriterStart> {
    let wait = Instant::now();
    let mut started = None;
    loop {
        started = started.or_else(|| begun.try_recv().ok());
        match terminal.try_recv() {
            Ok(Err(message)) => {
                stream_notice(stream_error.get(), false)?;
                bail!("macOS couldn’t start writing this recording. {message}")
            }
            Ok(Ok(())) => {
                // A very quick stop from Control Center can seal the file
                // before the stream's start completion reaches this worker.
                // Preserve it for review through the normal interrupted path.
                let Some(time) = started.or_else(|| begun.try_recv().ok()) else {
                    stream_notice(stream_error.get(), false)?;
                    bail!("The recording ended before it started. Choose the source again.");
                };
                return Ok(WriterStart { time, sealed: true });
            }
            Err(mpsc::TryRecvError::Disconnected) => bail!("The macOS recorder disconnected."),
            Err(mpsc::TryRecvError::Empty) => {}
        }
        if let Some(time) = started {
            return Ok(WriterStart {
                time,
                sealed: false,
            });
        }
        if let Some(reason) = stream_error.get() {
            bail!("{}", stream_error_message(reason));
        }
        let remaining = limit.saturating_sub(wait.elapsed());
        ensure!(
            !remaining.is_zero(),
            "macOS didn’t start writing video. Check that the source is visible, then try a lower resolution or frame rate."
        );
        // Sleep on the actual writer callback. The short timeout also bounds
        // error detection on the independent stream and terminal channels.
        match begun.recv_timeout(remaining.min(Duration::from_millis(32))) {
            Ok(time) => started = Some(time),
            Err(mpsc::RecvTimeoutError::Disconnected) => bail!("The macOS recorder disconnected."),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
    }
}

// On an OS-initiated stop the bridge has already marked the stream inactive,
// so stop_capture() does nothing. Detach first to give the writer a chance to
// finish. For a regular Stop leave the writer attached until it confirms the
// file is ready. In either case honor a terminal callback during removal.
fn seal_writer(
    status: Option<Result<(), String>>,
    terminal: &Terminal,
    externally_stopped: bool,
    detach: impl FnOnce(),
    limit: Duration,
) -> Option<Result<(), String>> {
    let status = if externally_stopped {
        status
    } else {
        status.or_else(|| terminal.recv_timeout(limit).ok())
    };
    detach();
    status.or_else(|| {
        let remaining = if externally_stopped {
            limit
        } else {
            Duration::ZERO
        };
        terminal.recv_timeout(remaining).ok()
    })
}

/// Prepare the exact same filtered, permission-checked stream for recordings
/// and instant replay. A replay keeps this stream for its entire lifetime.
pub(super) struct Prepared {
    pub(super) stream: SCStream,
    pub(super) stream_error: Arc<OnceLock<SCError>>,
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
    stream_error: Arc<OnceLock<SCError>>,
    output: SCRecordingOutput,
    camera: Option<mac_camera::Recording>,
    terminal: Terminal,
    status: Option<Result<(), String>>,
    frame: Bounds,
    display: Bounds,
}

pub(super) struct FinishedSegment {
    pub(super) duration: f64,
    pub(super) camera: Option<mac_camera::Clip>,
    pub(super) notice: Option<&'static str>,
}

impl Prepared {
    pub(super) fn new(opts: &Options) -> Result<Self> {
        if opts.mic {
            crate::permissions::authorize_microphone()?;
        }
        let src = Capture::resolve(opts.target, opts.picked.as_ref())?;
        ensure!(
            opts.region.is_none() || src.target != Target::Display(0),
            "The display changed. Choose the recording area again."
        );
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
        let stream_error = Arc::new(OnceLock::new());
        let failure = Arc::clone(&stream_error);
        let delegate = StreamCallbacks::new().on_error(move |error| {
            let _ = failure.set(error);
        });
        let stream = SCStream::new_with_delegate(&src.filter, &cfg, delegate)?;
        Ok(Self {
            stream,
            stream_error,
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
            stream_error,
            anchor,
            frame,
            display,
            size: (w, h),
            fps,
        } = Prepared::new(opts)?;
        let (ready, begun) = mpsc::channel();
        let callbacks = RecordingCallbacks::new().on_start(move || {
            let _ = ready.send(Instant::now());
        });
        let (output, terminal) = Prepared::output(path, callbacks)?;
        stream
            .add_recording_output(&output)
            .context("macOS couldn’t attach the MP4 recorder to this source.")?;
        // Warm up the exact selected camera, but write no camera frames
        // until ScreenCaptureKit has successfully started this segment.
        let camera = opts
            .overlay
            .as_ref()
            .map(|device| mac_camera::Recording::prepare(device, path, w, h, fps))
            .transpose()?;
        let mut recording = Self {
            anchor,
            started: Instant::now(),
            stream,
            stream_error,
            output,
            camera,
            terminal,
            status: None,
            frame,
            display,
        };
        if let Err(error) = recording.stream.start_capture() {
            let reason = recording
                .stream_error
                .get()
                .map(stream_error_message)
                .unwrap_or_else(|| stream_error_message(&error));
            recording.discard();
            bail!("{reason}");
        }
        if let Some(camera) = &recording.camera
            && let Err(error) = camera.arm()
        {
            recording.discard();
            return Err(error);
        }
        match wait_for_writer(
            &begun,
            &recording.terminal,
            &recording.stream_error,
            Duration::from_secs(6),
        ) {
            Ok(started) => {
                recording.started = started.time;
                if started.sealed {
                    recording.status = Some(Ok(()));
                }
                Ok(recording)
            }
            Err(error) => {
                recording.discard();
                Err(error)
            }
        }
    }

    pub fn pointer_frame(&self) -> Option<Bounds> {
        let Target::Display(id) = self.anchor.target else {
            return None;
        };
        // Display(0) is an immutable picker selection without an exact map
        // to the desktop. Returning None prevents even polling the pointer.
        // Likewise, don't sample the old position after a layout change.
        (id != 0 && display_bounds(id) == self.display).then_some(self.frame)
    }

    pub fn ended(&mut self) -> bool {
        if self.status.is_none() {
            self.status = match self.terminal.try_recv() {
                Ok(status) => Some(status),
                Err(mpsc::TryRecvError::Disconnected) => {
                    Some(Err("The macOS recorder disconnected.".into()))
                }
                Err(mpsc::TryRecvError::Empty) => None,
            };
        }
        self.status.is_some()
            || self.stream_error.get().is_some()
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

    pub fn finish(self) -> Result<FinishedSegment> {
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
        let status = seal_writer(
            self.status,
            &self.terminal,
            self.stream_error.get().is_some() || stopped.is_err(),
            || {
                let _ = self.stream.remove_recording_output(&self.output);
            },
            Duration::from_secs(15),
        );
        let duration = self
            .output
            .recorded_duration()
            .as_seconds()
            .unwrap_or_default();
        // A system-initiated stop can seal a playable MP4 first and report
        // its cause during teardown. Preserve the typed reason, not the
        // localized output callback text, even when Stop races the watchdog.
        let notice = stream_notice(
            self.stream_error.get().or(stopped.as_ref().err()),
            matches!(status, Some(Ok(()))),
        )?;
        match status {
            Some(Ok(())) => Ok(FinishedSegment {
                duration,
                camera: clip,
                notice,
            }),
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
    fn picker_cancellation_consumes_only_this_request() {
        let (first, mut result) = oneshot::channel();
        let slot = Mutex::new(Some(first));
        picker_event(&slot, SCPickerEvent::Cancelled { stream: None });
        picker_event(&slot, SCPickerEvent::Failed("late callback".into()));
        assert_eq!(result.try_recv().unwrap().unwrap_err(), CANCELLED);
        assert!(slot.lock().unwrap().is_none());
        let (second, mut retry) = oneshot::channel();
        let next = Mutex::new(Some(second));
        picker_event(&slot, SCPickerEvent::Cancelled { stream: None });
        assert!(retry.try_recv().is_err());
        picker_event(&next, SCPickerEvent::Failed("start failed".into()));
        assert_eq!(retry.try_recv().unwrap().unwrap_err(), PICKER_FAILED);
    }

    #[test]
    fn a_stream_is_not_a_recording_until_the_writer_starts() {
        let (ready, begun) = mpsc::channel();
        let (_finish, terminal) = mpsc::channel();
        let failure = OnceLock::new();
        assert!(wait_for_writer(&begun, &terminal, &failure, Duration::ZERO).is_err());
        let now = Instant::now();
        ready.send(now).unwrap();
        let started = wait_for_writer(&begun, &terminal, &failure, Duration::from_secs(1)).unwrap();
        assert_eq!(started.time, now);
        assert!(!started.sealed);
        drop(ready);
        assert!(wait_for_writer(&begun, &terminal, &failure, Duration::from_secs(1)).is_err());
    }

    #[test]
    fn a_failed_writer_or_missing_start_never_counts_as_success() {
        let (ready, begun) = mpsc::channel();
        let (finish, terminal) = mpsc::channel();
        let failure = OnceLock::new();
        ready.send(Instant::now()).unwrap();
        finish.send(Err("encoder failure".into())).unwrap();
        let wait = || wait_for_writer(&begun, &terminal, &failure, Duration::from_secs(1));
        assert!(wait().unwrap_err().to_string().contains("encoder failure"));
        finish.send(Ok(())).unwrap();
        assert!(wait().is_err());
        let declined = SCError::from_stream_error_code(SCStreamErrorCode::UserDeclined);
        failure.set(declined).unwrap();
        assert!(wait().unwrap_err().to_string().contains(PERMISSION));
        let stopped = SCError::from_stream_error_code(SCStreamErrorCode::UserStopped);
        assert_eq!(stream_error_message(&stopped), CANCELLED);
    }

    #[test]
    fn storage_stop_only_offers_a_clip_when_the_writer_sealed_it() {
        let low = SCError::from_stream_error_code(SCStreamErrorCode::InsufficientStorage);
        assert_eq!(stream_error_message(&low), NEED_SPACE);
        assert_eq!(stream_notice(Some(&low), true).unwrap(), Some(STORAGE_STOP));
        assert_eq!(
            stream_notice(Some(&low), false).unwrap_err().to_string(),
            NEED_SPACE
        );
        let (_ready, begun) = mpsc::channel();
        let (finish, terminal) = mpsc::channel();
        finish.send(Err("localized failure".into())).unwrap();
        let failure = OnceLock::from(low);
        assert_eq!(
            wait_for_writer(&begun, &terminal, &failure, Duration::ZERO)
                .unwrap_err()
                .to_string(),
            NEED_SPACE
        );
        finish.send(Ok(())).unwrap();
        assert_eq!(
            wait_for_writer(&begun, &terminal, &failure, Duration::ZERO)
                .unwrap_err()
                .to_string(),
            NEED_SPACE
        );
    }

    #[test]
    fn late_stream_errors_never_allow_automatic_sharing() {
        let stopped = SCError::from_stream_error_code(SCStreamErrorCode::UserStopped);
        for error in [stopped, SCError::CaptureStopFailed("interrupted".into())] {
            assert_eq!(
                stream_notice(Some(&error), true).unwrap(),
                Some(crate::capture::session::SOURCE_STOPPED)
            );
            assert!(stream_notice(Some(&error), false).unwrap().is_none());
        }
        assert!(stream_notice(None, true).unwrap().is_none());
    }

    #[test]
    fn an_immediate_os_stop_keeps_an_already_sealed_recording() {
        let (ready, begun) = mpsc::channel();
        let (finish, terminal) = mpsc::channel();
        let failure = OnceLock::from(SCError::from_stream_error_code(
            SCStreamErrorCode::UserStopped,
        ));
        ready.send(Instant::now()).unwrap();
        finish.send(Ok(())).unwrap();
        assert!(
            wait_for_writer(&begun, &terminal, &failure, Duration::ZERO)
                .unwrap()
                .sealed
        );
    }

    #[test]
    fn require_finish_even_after_control_center_stops_the_stream() {
        for external in [false, true] {
            let (finish, terminal) = mpsc::channel();
            let sealed = seal_writer(
                None,
                &terminal,
                external,
                || finish.send(Ok(())).unwrap(),
                Duration::ZERO,
            );
            assert_eq!(sealed, Some(Ok(())));
            assert!(seal_writer(None, &terminal, external, || {}, Duration::ZERO).is_none());
            finish.send(Err("couldn’t finalize".into())).unwrap();
            assert!(matches!(
                seal_writer(None, &terminal, external, || {}, Duration::ZERO),
                Some(Err(_))
            ));
        }
    }

    #[test]
    fn a_primary_switch_cannot_redirect_a_delayed_capture_or_open_a_picker() {
        let pinned = resolve_primary(Target::Primary, || 23).unwrap();
        assert_eq!(pinned, Target::Display(23));
        assert_eq!(resolve_primary(pinned, || 61).unwrap(), pinned);
        assert!(resolve_primary(Target::Primary, || 0).is_err());
        for id in ["picker:window", "picker:display", "window:20", "display:12"] {
            let target = Target::parse(id).unwrap();
            assert_eq!(
                resolve_primary(target, || panic!("unexpected lookup")).unwrap(),
                target
            );
        }
    }

    #[test]
    fn picker_is_only_used_for_an_explicit_single_action() {
        for target in [Target::Primary, Target::Display(13), Target::Window(42)] {
            assert!(!needs_picker(target, || true).unwrap());
            assert_eq!(needs_picker(target, || false).unwrap_err(), PERMISSION);
            assert!(!needs_picker(target, || true).unwrap());
        }
        for id in ["picker:window", "picker:display"] {
            let target = Target::parse(id).unwrap();
            assert!(needs_picker(target, || panic!("unexpected preflight")).unwrap());
        }
        for id in ["window:0", "display:0", "picker:primary"] {
            assert!(Target::parse(id).is_err());
        }
        assert_eq!(picker_style(true), Style::Window);
        assert_eq!(picker_style(false), Style::Display);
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
        let smaller = Bounds {
            width: 1280,
            ..frame
        };
        assert_eq!(
            pick_display(Some(7), smaller, &rates, false).unwrap(),
            (Target::Display(0), smaller)
        );
        assert!(pick_display(Some(7), Bounds::default(), &rates, false).is_err());
        assert!(pick_display(Some(9), frame, &rates, false).is_err());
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
