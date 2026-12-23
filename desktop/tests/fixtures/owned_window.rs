//! Only in the isolated macOS debug bridge. Test the production screenshot
//! conversion and PNG writer without a user display or a blanket TCC request.
use super::{
    Capture, SCContentFilter, SCShareableContent, SCShareableContentInfo, Target, bounds, still,
};
use anyhow::{Context, Result, ensure};
use std::path::PathBuf;
use std::time::{Duration, Instant};

unsafe extern "C" {
    fn StillcutCreateTestPanel() -> u32;
    fn StillcutCloseTestPanel(identifier: u32);
}

struct Panel(u32);
impl Drop for Panel {
    fn drop(&mut self) {
        // SAFETY: this is the opaque number returned by our test-only AppKit bridge.
        unsafe { StillcutCloseTestPanel(self.0) };
    }
}

pub(crate) fn own_window(path: PathBuf) -> Result<PathBuf> {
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
    let capture = Instant::now();
    let frame = still(source, false)?;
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
