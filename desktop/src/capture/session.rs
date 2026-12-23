//! A single owner for the active writer. Stop and pause acknowledgements
//! happen only after the backend has stopped reading video and audio.
use super::{Click, Options, ResultFile, Target, os, pointer, stitch};
use crate::{
    Cmd,
    files::{random_name, remove_if_present},
    friendly, ui,
};
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    path::PathBuf,
    sync::mpsc,
    thread::JoinHandle,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Anchor {
    pub(super) target: Target,
    owner: Option<u32>,
    width: u32,
    height: u32,
}

impl Anchor {
    // Resolve "primary" to one particular display and keep the same app,
    // source and encoded dimensions on every subsequent resume.
    pub(super) fn check(
        opts: &Options,
        target: Target,
        owner: Option<u32>,
        width: u32,
        height: u32,
    ) -> Result<Self> {
        let current = Self {
            target,
            owner,
            width,
            height,
        };
        ensure!(
            opts.anchor.is_none_or(|first| first == current),
            "This source changed while paused. Restore it to its original size or stop to save the recording."
        );
        Ok(current)
    }
}

pub(super) enum Control {
    Attached,
    Pause(bool, oneshot::Sender<Cmd<()>>),
    Stop,
    Discard,
}
pub(super) struct Session {
    pub control: mpsc::Sender<Control>,
    pub task: JoinHandle<Finished>,
}

pub(super) struct Finished {
    result: Cmd<Option<ResultFile>>,
    parts: Vec<PathBuf>,
}

impl Finished {
    fn discard(mut self) -> Cmd<()> {
        // A native limit can finish the recording just as the user presses
        // Discard. Include the completed MP4 in that case, as well as any
        // sections left by a failed pause or join.
        if let Ok(Some(recording)) = self.result {
            self.parts.push(recording.path);
        }
        let mut failure = None;
        for path in self.parts {
            if let Err(error) = remove_if_present(&path) {
                failure.get_or_insert(error);
            }
        }
        match failure {
            Some(error) => Err(format!("Could not remove all recording files. {error}")),
            None => Ok(()),
        }
    }
}

impl Session {
    pub(super) fn finish(self, discard: bool) -> Cmd<Option<ResultFile>> {
        let _ = self.control.send(if discard {
            Control::Discard
        } else {
            Control::Stop
        });
        let finished = self
            .task
            .join()
            .map_err(|_| "Recording ended unexpectedly.")?;
        if discard {
            finished.discard()?;
            Ok(None)
        } else {
            finished.result
        }
    }
}

struct Segment {
    writer: os::Driver,
    path: PathBuf,
    tracker: Option<pointer::Tracker>,
    previous_size: u64,
}
struct Timeline {
    opts: Options,
    location: PathBuf,
    active: Option<Segment>,
    sections: Vec<PathBuf>,
    #[cfg(target_os = "macos")]
    camera: Vec<super::mac_camera::Clip>,
    points: Vec<Click>,
    cursor: pointer::Path,
    seconds: f64,
    bytes: u64,
    source_notice: Option<&'static str>,
}

pub(super) const SOURCE_STOPPED: &str =
    "The capture source stopped. Review the recording before sharing.";

// Keep space for the final MP4 tables and in-flight frames. A fixed MiB
// alone is easily exhausted by 4K footage before the next watchdog tick.
// Limit the margin so a single large keyframe cannot cost most of a take.
fn size_threshold(max_bytes: u64, seconds: f64, growth: u64) -> u64 {
    let minimum = max_bytes.min(2 << 20) / 2;
    let tables = (seconds.ceil() as u64).saturating_mul(4096);
    let pending = growth.saturating_mul(3).min(12 << 20);
    let reserve = tables.max(pending).min(max_bytes / 8).max(minimum);
    max_bytes.saturating_sub(reserve)
}

// The webview can be throttled while the recorder is hidden, so the native
// worker carries the reason through the completed file even if Stop races it.
fn interruption(
    seconds: f64,
    bytes: u64,
    max_seconds: u64,
    max_bytes: u64,
    growth: u64,
    ended: bool,
) -> Option<&'static str> {
    if seconds >= max_seconds as f64 {
        Some("Recording reached the duration limit.")
    } else if bytes >= size_threshold(max_bytes, seconds, growth) {
        Some("Recording stopped near the upload size limit.")
    } else if ended {
        Some(SOURCE_STOPPED)
    } else {
        None
    }
}

// A manual stop can race the watchdog, and the OS writer may only expose
// its final size after flushing. Keep the original and suppress auto-upload.
fn finished_limit(
    seconds: f64,
    bytes: u64,
    max_seconds: u64,
    max_bytes: u64,
) -> Option<&'static str> {
    if bytes > max_bytes {
        Some(
            "The recording exceeds the upload size limit. Export a smaller copy or save it locally.",
        )
    } else if seconds > max_seconds as f64 {
        Some("Recording reached the duration limit.")
    } else {
        None
    }
}

impl Timeline {
    fn new(opts: Options, location: PathBuf) -> Self {
        Self {
            opts,
            location,
            active: None,
            sections: Vec::new(),
            #[cfg(target_os = "macos")]
            camera: Vec::new(),
            points: Vec::new(),
            cursor: pointer::Path::default(),
            seconds: 0.,
            bytes: 0,
            source_notice: None,
        }
    }

    fn resume(&mut self) -> Result<()> {
        if self.active.is_some() {
            return Ok(());
        }
        let path = if self.sections.is_empty() {
            self.location.clone()
        } else {
            self.location
                .with_file_name(format!("{}.mp4", random_name()?))
        };
        let tracker = pointer::Tracker::open(self.opts.track_cursor || self.opts.track_clicks)?;
        let writer = match os::Driver::start(&self.opts, &path) {
            Ok(writer) => writer,
            Err(error) => {
                let _ = fs::remove_file(&path);
                return Err(error);
            }
        };
        self.opts.target = writer.anchor.target;
        self.opts.anchor = Some(writer.anchor);
        self.active = Some(Segment {
            writer,
            path,
            tracker,
            previous_size: 0,
        });
        Ok(())
    }

    fn pause(&mut self) -> Result<()> {
        let Some(mut section) = self.active.take() else {
            return Ok(());
        };
        // A camera or display can disappear immediately before a manual
        // stop/pause, between watchdog ticks. Never publish that take.
        if section.writer.ended() {
            self.source_notice.get_or_insert(SOURCE_STOPPED);
        }
        let elapsed = section.writer.started.elapsed().as_secs_f64();
        self.sections.push(section.path.clone());
        #[cfg(not(target_os = "macos"))]
        let (duration, output_ended) = section.writer.finish()?;
        #[cfg(not(target_os = "macos"))]
        if output_ended {
            self.source_notice.get_or_insert(SOURCE_STOPPED);
        }
        #[cfg(target_os = "macos")]
        let (duration, camera) = {
            let finished = section.writer.finish()?;
            self.source_notice = finished.notice.or(self.source_notice);
            (finished.duration, finished.camera)
        };
        let size = fs::metadata(&section.path)?.len();
        ensure!(size > 128, "No video was recorded. Try a longer capture.");
        let duration = if duration.is_finite() && duration > 0. {
            duration
        } else {
            elapsed
        };
        // ScreenCaptureKit can return a stale duration after the final
        // delegate callback. Use the same timeline that AVFoundation joins,
        // so the camera, click zooms and resumed pointer all start together.
        #[cfg(target_os = "macos")]
        let duration = stitch::duration(&section.path).unwrap_or(duration);
        self.seconds += duration;
        #[cfg(target_os = "macos")]
        if let Some(mut clip) = camera {
            clip.align(duration);
            self.bytes = self.bytes.saturating_add(clip.bytes());
            self.camera.push(clip);
        } else if self.opts.overlay.is_some() {
            // A sidecar failure still leaves the complete screen recording.
            self.source_notice.get_or_insert(SOURCE_STOPPED);
        }
        // Reconcile the timer with the OS writer. Never interpolate movement
        // across a pause, even if the pointer was visible on both sides.
        self.cursor.close(self.seconds);
        self.points.retain(|p| p.time <= self.seconds);
        self.bytes = self.bytes.saturating_add(size);
        Ok(())
    }

    fn discard_active(&mut self) {
        if let Some(section) = self.active.take() {
            self.sections.push(section.path);
            section.writer.discard();
        }
    }

    fn commit(&mut self, interrupted: Option<&'static str>) -> Result<ResultFile> {
        self.pause()?;
        ensure!(!self.sections.is_empty(), "No video was recorded.");
        #[cfg(target_os = "macos")]
        let expected = self.sections.len();
        let path = if self.sections.len() == 1 {
            self.sections.pop().unwrap()
        } else {
            let path = self
                .location
                .with_file_name(format!("{}.mp4", random_name()?));
            let joined = stitch::join(&self.sections, &path).and_then(|_| {
                ensure!(
                    fs::metadata(&path)?.len() > 128,
                    "The combined video is empty."
                );
                Ok(())
            });
            if let Err(e) = joined {
                if remove_if_present(&path).is_err() {
                    self.sections.push(path);
                }
                return Err(e).with_context(|| {
                    format!(
                        "Your original clips remain in {}.",
                        self.location.parent().unwrap().display()
                    )
                });
            }
            self.sections
                .retain(|file| remove_if_present(file).is_err());
            path
        };
        #[cfg(target_os = "macos")]
        let (path, camera_notice) = if self.opts.overlay.is_some() {
            super::mac_camera::finish(path, &self.camera, expected)
        } else {
            (path, None)
        };
        #[cfg(not(target_os = "macos"))]
        let camera_notice = None;
        // Joining and compositing may round track ends to a different
        // timescale. Report the duration of the file the editor will read.
        #[cfg(target_os = "macos")]
        if (expected > 1 || self.opts.overlay.is_some())
            && let Ok(seconds) = stitch::duration(&path)
        {
            self.seconds = seconds;
            self.cursor.close(seconds);
            self.points.retain(|p| p.time <= seconds);
        }
        let size = fs::metadata(&path)?.len();
        let interrupted = camera_notice
            .or_else(|| {
                finished_limit(
                    self.seconds,
                    size,
                    self.opts.max_seconds,
                    self.opts.max_bytes,
                )
            })
            // The final writer callback may explain a generic watchdog stop.
            .or(self.source_notice)
            .or(interrupted);
        Ok(ResultFile {
            path,
            duration: self.seconds,
            points: std::mem::take(&mut self.points),
            cursor_path: self.cursor.take(),
            interrupted,
        })
    }

    fn poll(&mut self, check_size: bool) -> Option<&'static str> {
        let active = self.active.as_mut()?;
        let elapsed = self.seconds + active.writer.started.elapsed().as_secs_f64();
        if let Some(tracker) = &mut active.tracker {
            let clicks = self.opts.track_clicks && self.points.len() < 2000;
            let reading = tracker.sample(
                active.writer.pointer_frame(),
                self.opts.track_cursor,
                clicks,
            );
            if self.opts.track_cursor {
                self.cursor.sample(elapsed, reading.position);
            }
            if reading.clicked
                && let Some(p) = reading.position
            {
                self.points.push(Click {
                    time: elapsed,
                    x: p.x,
                    y: p.y,
                });
            }
        }
        if !check_size {
            return None;
        }
        let size = active.writer.file_size(&active.path);
        let growth = size.saturating_sub(active.previous_size);
        active.previous_size = size;
        interruption(
            elapsed,
            self.bytes.saturating_add(size),
            self.opts.max_seconds,
            self.opts.max_bytes,
            growth,
            active.writer.ended(),
        )
    }
}

pub(super) fn process(
    opts: Options,
    app: AppHandle,
    path: PathBuf,
    controls: mpsc::Receiver<Control>,
    ready: mpsc::Sender<Cmd<()>>,
) -> Finished {
    let mut timeline = Timeline::new(opts, path);
    let result = run(&mut timeline, app, controls, ready);
    Finished {
        result,
        parts: timeline.sections,
    }
}

fn run(
    timeline: &mut Timeline,
    app: AppHandle,
    controls: mpsc::Receiver<Control>,
    ready: mpsc::Sender<Cmd<()>>,
) -> Cmd<Option<ResultFile>> {
    if let Err(error) = friendly(timeline.resume()) {
        let _ = ready.send(Err(error.clone()));
        return Err(error);
    }
    let _ = ready.send(Ok(()));
    // The listener must be installed before an automatic stop can be sent.
    if !matches!(controls.recv(), Ok(Control::Attached)) {
        timeline.discard_active();
        return Ok(None);
    }
    let mut check = Instant::now();
    let check_interval = Duration::from_millis(100);
    #[cfg(target_os = "macos")]
    let mut progress = {
        let mut last = (0, false);
        let host = &app;
        move |timeline: &Timeline| {
            let elapsed = timeline.seconds
                + timeline
                    .active
                    .as_ref()
                    .map_or(0., |s| s.writer.started.elapsed().as_secs_f64());
            let now = (elapsed as u64, timeline.active.is_none());
            if now != last {
                ui::recording_progress(host, now.0, now.1, now.1 != last.1);
                last = now;
            }
        }
    };
    let tick = if timeline.opts.track_cursor {
        Duration::from_millis(16)
    } else if timeline.opts.track_clicks {
        Duration::from_millis(20)
    } else {
        check_interval
    };
    let outcome = loop {
        // While paused the OS stream is closed. No frames, audio, pointer
        // samples or timer wakeups until the next explicit command.
        let next = if timeline.active.is_some() {
            controls.recv_timeout(tick)
        } else {
            controls
                .recv()
                .map_err(|_| mpsc::RecvTimeoutError::Disconnected)
        };
        match next {
            Ok(Control::Stop) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                return friendly(timeline.commit(None)).map(Some);
            }
            Ok(Control::Discard) => {
                timeline.discard_active();
                return Ok(None);
            }
            Ok(Control::Pause(paused, reply)) => {
                let result = if paused {
                    timeline.pause()
                } else if timeline.active.is_some() || ui::controls_excluded(&app) {
                    // The compact bar is already excluded from the stream.
                    timeline.resume()
                } else {
                    // The user brought the launcher back to reach Pause.
                    // Keep it out of the next segment. A failed resume must
                    // leave the controls reachable to save the previous one.
                    let result = ui::hide_for_video(&app).and_then(|_| timeline.resume());
                    if result.is_err() {
                        let _ = ui::restore(&app);
                    }
                    result
                };
                let status = friendly(result);
                #[cfg(target_os = "macos")]
                progress(timeline);
                let _ = reply.send(status.clone());
                if paused {
                    if let Err(error) = status {
                        break Err(error);
                    }
                    // Closing a segment flushes buffered frames. Check before
                    // allowing resume, even if the preceding poll was small.
                    if let Some(reason) = interruption(
                        timeline.seconds,
                        timeline.bytes,
                        timeline.opts.max_seconds,
                        timeline.opts.max_bytes,
                        0,
                        timeline.source_notice.is_some(),
                    ) {
                        break Ok(reason);
                    }
                }
            }
            Ok(Control::Attached) => {}
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let check_size = check.elapsed() >= check_interval;
                if check_size {
                    check = Instant::now();
                    #[cfg(target_os = "macos")]
                    progress(timeline);
                }
                if let Some(reason) = timeline.poll(check_size) {
                    break Ok(reason);
                }
            }
        }
    };
    // Let the UI leave its live timer as soon as the watchdog stops us.
    // The existing stop command joins this worker through the full render.
    let _ = app.emit("stillcut-action", "stop");
    outcome.and_then(|reason| friendly(timeline.commit(Some(reason))).map(Some))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discard_requests_no_output_and_removes_paused_parts() {
        let dir = std::env::temp_dir().join(random_name().unwrap());
        fs::create_dir(&dir).unwrap();
        let parts = vec![dir.join("first.mp4"), dir.join("second.mp4")];
        for path in &parts {
            fs::write(path, b"segment").unwrap();
        }
        let (control, rx) = mpsc::channel();
        let task = std::thread::spawn(move || {
            assert!(matches!(rx.recv(), Ok(Control::Discard)));
            Finished {
                result: Ok(None),
                parts,
            }
        });
        assert!(Session { control, task }.finish(true).unwrap().is_none());
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn discard_handles_completed_or_failed_automatic_stops() {
        let dir = std::env::temp_dir().join(random_name().unwrap());
        fs::create_dir(&dir).unwrap();
        let path = dir.join("finished.mp4");
        fs::write(&path, b"complete").unwrap();
        let finished = Finished {
            result: Ok(Some(ResultFile {
                path: path.clone(),
                duration: 2.,
                points: vec![],
                cursor_path: vec![],
                interrupted: Some("limit"),
            })),
            parts: vec![dir.join("already-cleaned.mp4")],
        };
        finished.discard().unwrap();
        assert!(!path.exists());
        let remaining = dir.join("part.mp4");
        fs::write(&remaining, b"unfinished").unwrap();
        let failed = Finished {
            result: Err("Join failed".into()),
            parts: vec![dir.clone(), remaining.clone()],
        };
        // A genuine removal error must be reported without skipping later parts.
        assert!(failed.discard().is_err());
        assert!(!remaining.exists());
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn watchdog_distinguishes_limits_and_source_end() {
        let check = |seconds, bytes, ended| interruption(seconds, bytes, 60, 16 << 20, 0, ended);
        assert_eq!(check(59.99, (15 << 20) - 1, false), None);
        assert!(check(60., 0, false).unwrap().contains("duration limit"));
        assert!(check(30., 15 << 20, false).unwrap().contains("size limit"));
        assert!(check(1., 0, true).unwrap().contains("source stopped"));
    }

    #[test]
    fn size_guards_allow_for_high_rates_and_a_last_flush() {
        let cap = 256 << 20;
        assert_eq!(size_threshold(cap, 30., 0), 255 << 20);
        assert_eq!(size_threshold(cap, 30., 2 << 20), 250 << 20);
        assert_eq!(size_threshold(cap, 30., u64::MAX), 244 << 20);
        assert!(size_threshold(cap, 1800., 0) < size_threshold(cap, 30., 0));
        assert_eq!(size_threshold(1 << 20, 30., u64::MAX), 1 << 19);
        assert_eq!(finished_limit(60., cap, 60, cap), None);
        assert!(
            finished_limit(60., cap + 1, 60, cap)
                .unwrap()
                .contains("size limit")
        );
        assert!(
            finished_limit(60.01, cap - 1, 60, cap)
                .unwrap()
                .contains("duration limit")
        );
    }

    #[test]
    fn only_interrupted_files_send_a_notice_to_the_editor() {
        let mut file = ResultFile {
            path: "example.mp4".into(),
            duration: 3.,
            points: Vec::new(),
            cursor_path: Vec::new(),
            interrupted: None,
        };
        let manual = serde_json::to_value(&file).unwrap();
        assert!(manual.get("interrupted").is_none());
        assert!(manual.get("cursorPath").is_none());
        file.interrupted = interruption(3., 1 << 19, 60, 1 << 20, 0, false);
        let partial = serde_json::to_value(&file).unwrap();
        assert_eq!(
            partial["interrupted"],
            "Recording stopped near the upload size limit."
        );
        assert_eq!(partial["path"], manual["path"]);
        assert_eq!(partial["duration"], manual["duration"]);
    }
}
