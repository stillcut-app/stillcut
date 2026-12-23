//! Only in the isolated macOS debug bridge. Exercise the production still and
//! recording paths without a user display or a blanket TCC request.
use super::super::{Control, Options, ResultFile, Session, process};
use super::{
    Capture, SCContentFilter, SCShareableContent, SCShareableContentInfo, Target, bounds, still,
};
use anyhow::{Context, Error, Result, ensure};
use std::path::PathBuf;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

unsafe extern "C" {
    fn StillcutCreateTestPanel() -> u32;
    fn StillcutPaintTestPanel(identifier: u32, step: u32) -> u32;
    fn StillcutCloseTestPanel(identifier: u32);
}

struct Panel(u32);
impl Panel {
    fn paint(&self, step: u32) -> Result<()> {
        // SAFETY: the main queue validates the ID and test view before drawing.
        let painted = unsafe { StillcutPaintTestPanel(self.0, step) };
        ensure!(painted == 1, "The private recording panel was lost.");
        Ok(())
    }
}

impl Drop for Panel {
    fn drop(&mut self) {
        // SAFETY: this is the opaque number returned by our test-only AppKit bridge.
        unsafe { StillcutCloseTestPanel(self.0) };
    }
}

fn own_panel() -> Result<(Panel, Capture)> {
    // SAFETY: running on the blocking pool. AppKit operations are dispatched
    // synchronously to the main queue by the bridge and never activate the app.
    let number = unsafe { StillcutCreateTestPanel() };
    ensure!(number > 0, "Test panel creation failed.");
    let panel = Panel(number);
    let pid = std::process::id();
    let mut retries = 0;
    let window = loop {
        std::thread::sleep(Duration::from_millis(100));
        // No fallback to a query of all windows, even on failure or timeout.
        if let Some(window) = SCShareableContent::current_process()?
            .windows()
            .into_iter()
            .find(|window| {
                window.window_id() == panel.0
                    && window
                        .owning_application()
                        .is_some_and(|app| app.process_id() as u32 == pid)
            })
        {
            break window;
        }
        retries += 1;
        ensure!(retries < 20, "No private test panel available.");
    };
    let filter = SCContentFilter::create().with_window(&window).build()?;
    let bounds = bounds(window.frame());
    // Match production negotiation on both 1x and Retina screens.
    let size = SCShareableContentInfo::for_filter(&filter)
        .map(|info| info.pixel_size())
        .filter(|(w, h)| *w > 0 && *h > 0)
        .unwrap_or((bounds.width, bounds.height));
    let source = Capture {
        filter,
        bounds,
        pixels: size,
        target: Target::Window(panel.0),
        owner: Some(pid),
        _picker: None,
    };
    Ok((panel, source))
}

pub(crate) fn own_window(path: PathBuf) -> Result<PathBuf> {
    let (_panel, source) = own_panel()?;
    let size = source.pixels;
    let capture = Instant::now();
    let frame = still(source.clone(), false, false)?;
    let scoped = still(source, false, true)?;
    ensure!(
        scoped.pixels.dimensions() == size,
        "Wrong scoped stream dimensions: {:?} vs {size:?}",
        scoped.pixels.dimensions()
    );
    let [red, green, blue, alpha] = scoped.pixels.get_pixel(size.0 / 2, size.1 / 2).0;
    ensure!(
        red > 199 && green < 155 && blue < 90 && alpha == 255,
        "Expected an orange panel from the one-frame stream at {size:?}."
    );
    let pixels = frame.pixels;
    let read = capture.elapsed();
    ensure!(
        pixels.dimensions() == size,
        "Wrong frame dimensions: {:?} vs {size:?}",
        pixels.dimensions()
    );
    let color = pixels
        .get_pixel_checked(size.0 / 2, size.1 / 2)
        .context("Frame size")?
        .0;
    ensure!(
        color[0] > 199 && color[1] < 155 && color[2] < 90 && color[3] == 255,
        "Expected an orange panel at {size:?}, received {color:?}."
    );
    let encode = Instant::now();
    super::super::png(&path, &pixels)?;
    eprintln!(
        "Own-window capture and readback {read:?}, PNG {:?}",
        encode.elapsed()
    );
    Ok(path)
}

fn test_options(source: Capture) -> Options {
    // Supply only our PID-checked window filter. Never invoke the system
    // picker, enumerate other apps, or request audio, pointer or camera data.
    Options {
        target: source.target,
        picked: Some(source),
        anchor: None,
        region: None,
        selection: None,
        mic: false,
        system: false,
        mic_id: None,
        overlay: None,
        rates: Default::default(),
        #[cfg(test)]
        quality: Default::default(),
        height: 480,
        fps: 30,
        cursor: false,
        track_clicks: false,
        track_cursor: false,
        max_seconds: 10,
        max_bytes: 16 << 20,
    }
}

/// Simulate only the picker selection. All commands after this point,
/// including the stop from a hidden menu and the editor layout, are real.
/// The test harness cannot choose a window, file or recording parameters.
#[tauri::command(rename = "start_recording")]
pub(crate) async fn smoke_start_recording(app: AppHandle) -> crate::Cmd<()> {
    use super::super::{Recorder, Work, start_selected};
    let recorder = app.state::<Recorder>();
    let claim = crate::friendly(recorder.begin())?;
    let path = crate::friendly(app.state::<Work>().allocate("mp4"))?;
    let host = app.clone();
    let opts = tauri::async_runtime::spawn_blocking(move || -> Result<Options> {
        let (panel, source) = own_panel()?;
        // Keep this one private panel alive across pause and resume. Drop
        // it from a worker, never from AppKit's main queue.
        thread::Builder::new()
            .name("stillcut-test-panel".into())
            .spawn(move || {
                // The recorder can be paused for longer than a take. The
                // isolated harness owns the overall timeout for this process.
                for step in (0..42).cycle() {
                    if !host.state::<Recorder>().active() || panel.paint(step).is_err() {
                        break;
                    }
                    thread::sleep(Duration::from_millis(50));
                }
            })?;
        Ok(test_options(source))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{e:#}"))?;
    start_selected(app.clone(), claim, opts, path, 2, false).await
}

pub(crate) fn own_recording(app: AppHandle, path: PathBuf) -> Result<ResultFile> {
    let (panel, source) = own_panel()?;
    let opts = test_options(source);
    // Use the actual recording worker, watchdog and stop/finalization path.
    // Only the launcher's show/hide and the interactive picker are skipped.
    let (control, rx) = mpsc::channel();
    let (ready, started) = mpsc::channel();
    let task = thread::Builder::new()
        .name("stillcut-capture".into())
        .spawn(move || process(opts, app, path, rx, ready))?;
    let session = Session { control, task };
    let animate = || -> Result<()> {
        let tick = Duration::from_millis(50);
        let mut warmup = 0;
        // A compositor may require a new frame before the start callback.
        loop {
            match started.recv_timeout(tick) {
                Ok(status) => {
                    status.map_err(Error::msg)?;
                    break;
                }
                Err(mpsc::RecvTimeoutError::Timeout) if warmup < 240 => {
                    panel.paint(1 + warmup % 13)?;
                    warmup += 1;
                }
                Err(error) => return Err(error).context("No recording startup signal"),
            }
        }
        session
            .control
            .send(Control::Attached)
            .map_err(|_| Error::msg("The native recording worker stopped before attachment."))?;
        for step in 0..42 {
            panel.paint(step)?;
            thread::sleep(tick);
        }
        Ok(())
    };
    if let Err(error) = animate() {
        let _ = session.finish(true);
        return Err(error);
    }
    session
        .finish(false)
        .map_err(Error::msg)?
        .context("The native worker produced no recording.")
}
