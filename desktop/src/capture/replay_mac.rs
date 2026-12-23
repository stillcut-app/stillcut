//! One permission-scoped ScreenCaptureKit stream. Only its native H.264
//! recording output rotates. Never forward a live or unfinished movie.
use super::{
    Options, Target,
    mac::{Prepared, Terminal, stream_error_message},
    replay::Chunk,
    stitch,
};
use anyhow::{Context, Result, bail, ensure};
use screencapturekit::{
    cm::SCFrameStatus,
    prelude::*,
    recording_output::{RecordingCallbacks, SCRecordingOutput},
};
use std::{
    ffi::{CString, c_char},
    fs,
    os::unix::ffi::OsStrExt,
    path::{Path, PathBuf},
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, Ordering},
        mpsc::TryRecvError,
    },
    time::{Duration, Instant},
};

// At the core's 140 ms polling cadence this yields a new keyframe about
// every two seconds, with room for an early rotation before the disk guard.
const ROTATE: f64 = 1.86;
const MIN_FLUSH: f64 = 0.32;
const MAX_ACTIVE_BYTES: u64 = 48 << 20;

struct Writer {
    path: PathBuf,
    output: SCRecordingOutput,
    terminal: Terminal,
    began: Arc<OnceLock<Instant>>,
    start: f64,
}

impl Writer {
    fn new(dir: &Path, index: u64) -> Result<Self> {
        let path = dir.join(format!("segment-{index:016x}.mp4"));
        ensure!(!path.try_exists()?, "The replay buffer is already in use.");
        let began = Arc::new(OnceLock::new());
        let signal = Arc::clone(&began);
        let callbacks = RecordingCallbacks::new().on_start(move || {
            let _ = signal.set(Instant::now());
        });
        let (output, terminal) = Prepared::output(&path, callbacks)?;
        Ok(Self {
            path,
            output,
            terminal,
            began,
            start: 0.,
        })
    }

    fn healthy(&self) -> Result<()> {
        match self.terminal.try_recv() {
            Err(TryRecvError::Empty) => Ok(()),
            Ok(Err(message)) => bail!("macOS stopped replay recording. {message}"),
            _ => bail!("macOS stopped replay recording. Start instant replay again."),
        }
    }

    fn bytes(&self) -> u64 {
        let reported = self.output.recorded_file_size().max(0) as u64;
        fs::metadata(&self.path).map_or(reported, |file| file.len().max(reported))
    }

    fn finish(mut self, end: f64) -> Result<Chunk> {
        // The Swift bridge can return just before the callback runs, or
        // after a timeout. Neither a URL nor a nonzero file size is a seal.
        self.terminal
            .recv_timeout(Duration::from_secs(2))
            .context("macOS did not finish writing the replay in time.")?
            .map_err(|message| anyhow::anyhow!("macOS could not finish this replay. {message}"))?;
        let metadata = fs::symlink_metadata(&self.path)?;
        ensure!(
            metadata.is_file() && metadata.len() > 0,
            "Empty replay segment."
        );
        Ok(Chunk {
            path: std::mem::take(&mut self.path),
            start: self.start,
            end,
        })
    }
}

impl Drop for Writer {
    fn drop(&mut self) {
        // The core now owns any path taken by finish(). All others belong
        // to an unfinished, failed, or explicitly discarded writer.
        if !self.path.as_os_str().is_empty() {
            let _ = crate::files::remove_if_present(&self.path);
        }
    }
}

pub(super) struct Driver {
    stream: SCStream,
    active: Writer,
    dir: PathBuf,
    index: u64,
    origin: Instant,
    stopped: Arc<AtomicBool>,
    stream_error: Arc<OnceLock<SCError>>,
    flushing: bool,
}

impl Driver {
    pub(super) fn start(opts: &Options, dir: &Path) -> Result<Self> {
        ensure!(
            !matches!(opts.target, Target::Window(_))
                && opts.region.is_none()
                && opts.overlay.is_none()
                && !opts.track_clicks
                && !opts.track_cursor,
            "Choose a display for instant replay without camera or pointer tracking."
        );
        let prepared = Prepared::new(opts)?;
        let mut stream = prepared.stream;
        // screencapturekit stops capture on removal of its last sink.
        // Keep a status-only screen sink attached across all rotations.
        // It never locks, copies, stores, or draws a pixel buffer.
        let stopped = Arc::new(AtomicBool::new(false));
        let ended = Arc::clone(&stopped);
        stream.add_output_handler(
            move |sample: CMSampleBuffer, _| {
                if sample.frame_status() == Some(SCFrameStatus::Stopped) {
                    ended.store(true, Ordering::Release);
                }
            },
            SCStreamOutputType::Screen,
        )?;
        let active = Writer::new(dir, 0)?;
        stream.add_recording_output(&active.output)?;
        let mut driver = Self {
            stream,
            active,
            dir: dir.to_owned(),
            index: 0,
            origin: Instant::now(),
            stopped,
            stream_error: prepared.stream_error,
            flushing: false,
        };
        if let Err(error) = driver.stream.start_capture() {
            bail!(
                "{}",
                stream_error_message(driver.stream_error.get().unwrap_or(&error))
            );
        }
        driver.origin = Instant::now();
        Ok(driver)
    }

    pub(super) fn elapsed(&self) -> f64 {
        self.origin.elapsed().as_secs_f64()
    }

    pub(super) fn poll(&mut self, flush: bool) -> Result<Vec<Chunk>> {
        if let Some(error) = self.stream_error.get() {
            bail!("{}", stream_error_message(error));
        }
        self.rotate(flush).map_err(|error| {
            self.stream_error
                .get()
                .map_or(error, |cause| anyhow::anyhow!(stream_error_message(cause)))
        })
    }

    fn rotate(&mut self, flush: bool) -> Result<Vec<Chunk>> {
        ensure!(
            !self.stopped.load(Ordering::Acquire),
            "The display stream stopped."
        );
        self.active.healthy()?;
        self.flushing |= flush;
        // A save just after a rotation needs a few samples before another
        // file can be closed. Keep the request latched for the next poll.
        let age = self.elapsed() - self.active.start;
        let limit = if self.flushing { MIN_FLUSH } else { ROTATE };
        // A newly attached output on an idle display can wait for its
        // first sample. Removing it in that interval may never deliver a
        // finish callback. Keep the disk ceiling active even during startup.
        let ready = self
            .active
            .began
            .get()
            .is_some_and(|t| t.elapsed() >= Duration::from_millis(150));
        if (age < limit || !ready) && self.active.bytes() < MAX_ACTIVE_BYTES {
            return Ok(Vec::new());
        }

        self.index = self
            .index
            .checked_add(1)
            .context("Replay buffer exhausted.")?;
        let mut next = Writer::new(&self.dir, self.index)?;
        self.stream.remove_recording_output(&self.active.output)?;
        // Time at removal completion bounds the last sample from above.
        // A save cuts backwards from this boundary, never from a later poll.
        let boundary = self.elapsed();
        next.start = boundary;
        self.stream.add_recording_output(&next.output)?;
        self.flushing = false;
        let closed = std::mem::replace(&mut self.active, next);
        Ok(vec![closed.finish(boundary)?])
    }

    pub(super) fn stop(self) {
        drop(self);
    }
}

impl Drop for Driver {
    fn drop(&mut self) {
        // Stop input even on a failed handoff or a disconnected control
        // channel. Detach the writer before Writer::drop unlinks its URL.
        let _ = self.stream.stop_capture();
        let _ = self.stream.remove_recording_output(&self.active.output);
    }
}

unsafe extern "C" {
    fn stillcut_replay_prefix(
        source: *const c_char,
        destination: *const c_char,
        seconds: f64,
    ) -> bool;
}

struct Prefix(PathBuf);

impl Prefix {
    fn copy(source: &Path, output: &Path, seconds: f64) -> Result<Self> {
        let path = output.with_file_name(format!("{}.mp4", crate::files::random_name()?));
        ensure!(
            !path.try_exists()?,
            "Could not create a temporary replay file."
        );
        let prefix = Self(path);
        let from = CString::new(source.as_os_str().as_bytes())?;
        let to = CString::new(prefix.0.as_os_str().as_bytes())?;
        // SAFETY: both private file paths remain live and NUL-terminated for
        // the duration of this synchronous call. The native API copies only
        // the retained packets, without exposing a URL to the webview.
        ensure!(
            unsafe { stillcut_replay_prefix(from.as_ptr(), to.as_ptr(), seconds) },
            "macOS could not finish the last part of this replay. Check free space and try again."
        );
        Ok(prefix)
    }
}

impl Drop for Prefix {
    fn drop(&mut self) {
        let _ = crate::files::remove_if_present(&self.0);
    }
}

const WARMING: &str = "Replay is warming up. Try again in a moment.";

fn window(chunks: &[Chunk], end: f64, seconds: u32) -> Result<(&[Chunk], f64)> {
    ensure!(end.is_finite() && end > 0. && seconds > 0, WARMING);
    // Start on a fresh output's keyframe. Avoid a hidden leading GOP.
    // A movie duration can include the last picture's display interval
    // (up to 100 ms at 10 fps) and an AAC packet (about 22 ms at 48 kHz).
    let from = (end - f64::from(seconds)).max(0.);
    let cutoff = end - 0.125;
    let first = chunks.partition_point(|p| p.start < from);
    let stop = chunks.partition_point(|p| p.start < cutoff);
    let selected = chunks
        .get(first..stop)
        .filter(|v| !v.is_empty())
        .context(WARMING)?;
    Ok((selected, cutoff))
}

pub(super) fn assemble(chunks: &[Chunk], output: &Path, end: f64, seconds: u32) -> Result<f64> {
    let (selected, cutoff) = window(chunks, end, seconds)?;
    let (last, whole) = selected.split_last().context(WARMING)?;
    let dir = last.path.parent().context("Invalid replay path.")?;
    ensure!(
        output.is_absolute() && !output.starts_with(dir) && !output.try_exists()?,
        "Choose a new replay file outside the recording buffer."
    );
    let mut previous = 0.;
    for chunk in selected {
        ensure!(
            chunk.start >= previous
                && chunk.end.is_finite()
                && chunk.end > chunk.start
                && chunk.path.parent() == Some(dir)
                && fs::symlink_metadata(&chunk.path)?.is_file(),
            "Invalid replay segment."
        );
        previous = chunk.end;
    }

    let mut files: Vec<_> = whole.iter().map(|c| c.path.clone()).collect();
    let prefix;
    if last.end <= cutoff {
        files.push(last.path.clone());
    } else {
        // The output may have started late or finished before its delegate
        // acknowledged closure. Trim from the measured end of the asset and
        // cap by the live clock. Neither startup nor finalization delay can
        // cause an extra packet to cross into the save.
        let available = stitch::duration(&last.path)? - (last.end - cutoff);
        let take = available.min(cutoff - last.start);
        if take >= 0.1 {
            prefix = Prefix::copy(&last.path, output, take)?;
            files.push(prefix.0.clone());
        }
    }
    ensure!(!files.is_empty(), WARMING);
    stitch::join_replay(&files, output)?;
    let actual = stitch::duration(output)?;
    ensure!(
        actual <= f64::from(seconds) + 0.15,
        "The replay duration could not be verified."
    );
    Ok(actual)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        capture::encode::program,
        files::{private_dir, random_name},
    };
    use std::process::{Command, Stdio};

    fn chunk(path: PathBuf, start: f64) -> Chunk {
        Chunk {
            path,
            start,
            end: start + 2.,
        }
    }

    #[test]
    fn replay_window_excludes_partial_preroll_and_future_segments() {
        let chunks: Vec<_> = (0..5)
            .map(|n| chunk(format!("{n}.mp4").into(), f64::from(n * 2)))
            .collect();
        let (selected, through) = window(&chunks, 7.15, 5).unwrap();
        assert_eq!(selected.len(), 2);
        assert_eq!(selected[0].start, 4.);
        assert_eq!(selected[1].start, 6.);
        assert!(through < 7.15 && through > 7.);
        assert_eq!(window(&chunks, 6., 4).unwrap().0.len(), 2);
        assert!(window(&chunks, f64::NAN, 5).is_err());
        assert!(window(&chunks, 0.02, 5).is_err());
        assert!(window(&[], 3., 5).is_err());
    }

    #[test]
    fn replay_keeps_two_audio_tracks_and_no_post_click_frames_even_without_edit_lists() {
        // FFmpeg is an independent fixture generator and verifier in tests
        // only. Playback, capture, and assembly do not depend on it.
        if program()
            .arg("-version")
            .stdout(Stdio::null())
            .status()
            .is_err()
            || Command::new("ffprobe")
                .arg("-version")
                .stdout(Stdio::null())
                .status()
                .is_err()
        {
            return;
        }
        let root = std::env::temp_dir().join(random_name().unwrap());
        let dir = root.join("parts");
        private_dir(&root).unwrap();
        private_dir(&dir).unwrap();
        let first = chunk(dir.join("first.mp4"), 2.);
        let last = chunk(dir.join("last.mp4"), 4.);
        for (part, color) in [
            (&first, "color=blue:s=96x64:r=30:d=2"),
            (
                &last,
                "color=lime:s=96x64:r=30:d=2,drawbox=c=red:t=fill:enable=gte(t\\,1)",
            ),
        ] {
            assert!(
                program()
                    .args([
                        "-nostdin",
                        "-f",
                        "lavfi",
                        "-i",
                        color,
                        "-f",
                        "lavfi",
                        "-i",
                        "sine=frequency=440:sample_rate=48000:duration=2",
                        "-f",
                        "lavfi",
                        "-i",
                        "sine=frequency=830:sample_rate=48000:duration=2",
                        "-map",
                        "0:v",
                        "-map",
                        "1:a",
                        "-map",
                        "2:a",
                        "-c:v",
                        "libx264",
                        "-g",
                        "60",
                        "-bf",
                        "3",
                        "-sc_threshold",
                        "0",
                        "-threads",
                        "1",
                        "-c:a",
                        "aac",
                    ])
                    .arg(&part.path)
                    .status()
                    .unwrap()
                    .success()
            );
        }
        let output = root.join("saved.mp4");
        let parts = [first, last];
        let actual = assemble(&parts, &output, 5., 3).unwrap();
        assert!(
            (2.65..=3.01).contains(&actual),
            "Unexpected duration {actual}"
        );
        let probe = Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-show_entries",
                "stream=codec_name",
                "-of",
                "csv=p=0",
            ])
            .arg(&output)
            .output()
            .unwrap();
        assert!(probe.status.success());
        let codecs = String::from_utf8(probe.stdout).unwrap();
        assert_eq!(codecs.lines().filter(|v| *v == "h264").count(), 1);
        assert_eq!(codecs.lines().filter(|v| *v == "aac").count(), 2);
        let frames = program()
            .args(["-nostdin", "-threads", "1", "-ignore_editlist", "1", "-i"])
            .arg(&output)
            .args([
                "-an",
                "-filter_threads",
                "1",
                "-vf",
                "scale=2:2,format=rgb24",
                "-fps_mode",
                "passthrough",
                "-f",
                "rawvideo",
                "-",
            ])
            .output()
            .unwrap();
        assert!(frames.status.success());
        let (frames, rest) = frames.stdout.as_chunks::<12>();
        assert!(rest.is_empty());
        let mut pixels = frames.iter();
        assert!(
            pixels.next().is_some_and(|p| p[2] > 170),
            "Missing first segment"
        );
        assert!(
            pixels.clone().any(|p| p[1] > 170),
            "Missing final partial segment"
        );
        assert!(
            pixels.all(|p| p[0] < 130),
            "A post-click frame reached the MP4"
        );
        assert!(
            assemble(&parts, &output, 5., 3).is_err(),
            "Never replace an existing save"
        );
        assert!(assemble(&parts, &dir.join("live.mp4"), 5., 3).is_err());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);

        // The default replay has no microphone or system sound. It can
        // also be saved immediately, before the first normal rotation.
        let silent = chunk(dir.join("silent.mp4"), 0.);
        assert!(
            program()
                .args(["-nostdin", "-i"])
                .arg(&parts[1].path)
                .args(["-an", "-c:v", "copy"])
                .arg(&silent.path)
                .status()
                .unwrap()
                .success()
        );
        let early = root.join("early.mp4");
        let actual = assemble(&[silent], &early, 0.9, 15).unwrap();
        assert!(
            (0.6..=0.91).contains(&actual),
            "Unexpected duration {actual}"
        );
        let probe = Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-select_streams",
                "a",
                "-show_entries",
                "stream=index",
                "-of",
                "csv=p=0",
            ])
            .arg(&early)
            .output()
            .unwrap();
        assert!(probe.status.success() && probe.stdout.is_empty());

        // The automatic composition path can split identical H.264 media
        // across two video tracks when one uses a 600 Hz clock. Make the
        // input clocks differ deliberately, even with prefix preservation.
        let alternate = chunk(dir.join("clock600.mp4"), 4.);
        assert!(
            program()
                .args(["-nostdin", "-i"])
                .arg(&parts[1].path)
                .args(["-map", "0", "-c", "copy", "-video_track_timescale", "600"])
                .arg(&alternate.path)
                .status()
                .unwrap()
                .success()
        );
        let mixed = root.join("mixed.mp4");
        let actual = assemble(&[parts[0].clone(), alternate], &mixed, 5., 3).unwrap();
        let probe = Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-select_streams",
                "v",
                "-show_entries",
                "stream=codec_name,width,height,duration",
                "-of",
                "json",
            ])
            .arg(&mixed)
            .output()
            .unwrap();
        assert!(probe.status.success());
        let report: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
        let streams = report["streams"].as_array().unwrap();
        assert_eq!(streams.len(), 1);
        assert_eq!(streams[0]["codec_name"], "h264");
        assert_eq!(streams[0]["width"], 96);
        assert_eq!(streams[0]["height"], 64);
        let seconds = streams[0]["duration"]
            .as_str()
            .unwrap()
            .parse::<f64>()
            .unwrap();
        assert!(seconds > 2.65 && (seconds - actual).abs() <= 0.15);
        fs::remove_dir_all(root).unwrap();
    }
}
