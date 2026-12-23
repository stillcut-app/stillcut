//! FFmpeg transport for Windows, X11 and Wayland. No shell is involved.
//! Argument construction also runs as a portable synthetic capture test.
use super::{Quality, camera::Overlay};
use anyhow::{Context, Result, bail, ensure};
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub(super) const ENCODER_HELP: &str = if cfg!(windows) {
    "Install FFmpeg 7.0 or later with gdigrab and libx264, or set STILLCUT_FFMPEG to the full path of ffmpeg.exe."
} else {
    "Install FFmpeg with libx264 or set STILLCUT_FFMPEG to its absolute path."
};

pub(super) fn program() -> Command {
    let mut command = Command::new(crate::encoder::program_path());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    command.args(["-hide_banner", "-loglevel", "error", "-nostats"]);
    command
}

pub(super) struct Encoder {
    child: Child,
    #[cfg(windows)]
    _replay_job: Option<super::replay_system::Job>,
    log: Option<JoinHandle<String>>,
    piped: bool,
    camera: bool,
    replay: bool,
    progress: Option<Progress>,
}

// A camera can vanish without closing its device handle. Monitor the
// composed output, without sending pixels or camera metadata to the UI.
struct Progress {
    last: Arc<Mutex<Option<Instant>>>,
    position_us: Arc<AtomicU64>,
    reader: JoinHandle<()>,
}

impl Progress {
    fn start(output: ChildStdout) -> Self {
        let last = Arc::new(Mutex::new(None));
        let pulse = last.clone();
        let position_us = Arc::new(AtomicU64::new(0));
        let clock = position_us.clone();
        let reader = thread::spawn(move || {
            let mut frames = 0;
            for line in BufReader::new(output)
                .lines()
                .map_while(std::result::Result::ok)
            {
                if let Some(count) = line
                    .strip_prefix("frame=")
                    .and_then(|s| s.trim().parse::<u64>().ok())
                    && count > frames
                {
                    frames = count;
                    *pulse.lock().unwrap() = Some(Instant::now());
                } else if let Some(value) = line
                    .strip_prefix("out_time_us=")
                    .and_then(|s| s.trim().parse::<u64>().ok())
                {
                    clock.fetch_max(value, Ordering::Relaxed);
                }
            }
        });
        Self {
            last,
            position_us,
            reader,
        }
    }

    fn age(&self) -> Option<Duration> {
        self.last.lock().unwrap().map(|time| time.elapsed())
    }

    fn stalled(&self) -> bool {
        self.age().is_some_and(|age| age >= Duration::from_secs(6))
    }
}

#[derive(Debug, Clone, Copy)]
pub(super) struct Encoding {
    crf: u8,
    max_kbps: u64,
    frames_per_gop: u32,
    threads: usize,
    filter_threads: usize,
    pub(super) overlay: Option<Overlay>,
    // On Windows a raw WASAPI feed occupies stdin instead of a 'q' command.
    pub(super) loopback: bool,
    // In replay mode the destination is a private spool directory.
    pub(super) replay: bool,
}

// Keep capture and input responsive on large screens. Only open a second
// scaling worker on larger machines and when processing more than 1080p60.
fn workers(pixels_per_second: u64, available: usize) -> (usize, usize) {
    let large = pixels_per_second > 1920 * 1080 * 60;
    let filters = if large && available >= 8 { 2 } else { 1 };
    let max_threads = if large {
        6
    } else if pixels_per_second > 1920 * 1080 * 30 {
        4
    } else {
        2
    };
    let threads = available.saturating_sub(filters + 1).clamp(1, max_threads);
    (threads, filters)
}

impl Encoding {
    pub(super) fn for_capture(width: u32, height: u32, fps: u32, quality: Quality) -> Self {
        // CRF lets a static screen stay small. A one-second VBV buffer limits
        // bursts when the scene changes abruptly or contains camera footage.
        // Upper bounds are based on encoded size, not monitor dimensions.
        let (crf, milli_bits_per_pixel, floor, ceiling) = match quality {
            Quality::Compact => (27, 90, 800, 28_000),
            Quality::Balanced => (21, 160, 1_200, 48_000),
            Quality::High => (17, 250, 1_800, 80_000),
        };
        let pixels = u64::from(width) * u64::from(height) * u64::from(fps);
        let max_kbps = (pixels * milli_bits_per_pixel / 1_000_000).clamp(floor, ceiling);
        let (threads, filter_threads) = workers(
            pixels,
            thread::available_parallelism().map_or(4, |n| n.get()),
        );
        Self {
            crf,
            max_kbps,
            frames_per_gop: fps * 4,
            threads,
            filter_threads,
            overlay: None,
            loopback: false,
            replay: false,
        }
    }

    fn configure(self, cmd: &mut Command) {
        cmd.args([
            "-filter_threads",
            &self.filter_threads.to_string(),
            // Both the grabbers and the compositor pipe have capture-time
            // timestamps. Preserve gaps without inventing frames to fill them.
            "-fps_mode:v",
            "vfr",
            "-enc_time_base:v",
            "1/90000",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-tune",
            "zerolatency",
            // zerolatency otherwise declares constant cadence in the SPS.
            "-x264-params",
            "force-cfr=0",
            "-crf",
            &self.crf.to_string(),
            "-maxrate:v",
            &format!("{}k", self.max_kbps),
            "-bufsize:v",
            &format!("{}k", self.max_kbps),
            "-g",
            &self.frames_per_gop.to_string(),
            "-threads:v",
            &self.threads.to_string(),
            "-pix_fmt",
            "yuv420p",
        ]);
    }
}

impl Encoder {
    pub fn spawn(
        cmd: &mut Command,
        path: &Path,
        filter: &str,
        audio: u8,
        piped: bool,
        encoding: Encoding,
    ) -> Result<Self> {
        ensure!(
            audio <= 2,
            "Only microphone and system audio are supported."
        );
        ensure!(
            !encoding.loopback || (!piped && audio > 0),
            "The encoder needs a dedicated system audio pipe."
        );
        let piped = piped || encoding.loopback;
        let progress = encoding.overlay.is_some() || encoding.loopback || encoding.replay;
        if progress {
            let interval = if encoding.replay { "0.1" } else { "0.5" };
            cmd.args(["-progress", "pipe:1", "-stats_period", interval]);
        }
        if let Some(overlay) = encoding.overlay {
            // Screen is input zero. Only opted-in audio sources precede the
            // camera. Never map a separate track from the camera device.
            cmd.args([
                "-filter_complex_threads",
                &encoding.filter_threads.to_string(),
                "-filter_complex",
                &overlay.graph(filter, audio + 1),
                "-map",
                "[composite]",
            ]);
        } else {
            cmd.args(["-map", "0:v:0", "-vf", filter]);
        }
        match audio {
            0 => {
                cmd.arg("-an");
            }
            1 => {
                cmd.args(["-map", "1:a:0"]);
            }
            2 => {
                if encoding.overlay.is_none() {
                    cmd.args(["-filter_complex_threads", "1"]);
                }
                cmd.args([
                    "-filter_complex",
                    if encoding.loopback {
                        // Input 1 is the performance-counter-aligned Windows
                        // output. Follow DirectShow timestamps for the mic.
                        // Either input ending must terminate the recording.
                        "[2:a:0]aresample=48000:async=1000:first_pts=0[mic];[1:a:0][mic]amix=inputs=2:duration=shortest:dropout_transition=0[mix]"
                    } else if encoding.replay {
                        "[1:a:0][2:a:0]amix=inputs=2:duration=shortest:dropout_transition=0[mix]"
                    } else {
                        "[1:a:0][2:a:0]amix=inputs=2:duration=longest:dropout_transition=0[mix]"
                    },
                    "-map",
                    "[mix]",
                ]);
            }
            _ => unreachable!(),
        }
        if audio > 0 {
            cmd.args(["-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2"]);
            if piped || encoding.overlay.is_some() || encoding.replay {
                cmd.arg("-shortest");
            }
        }
        encoding.configure(cmd);
        cmd.args(["-map_metadata", "-1", "-n"]);
        if encoding.replay {
            super::replay_system::configure(cmd, path)?;
        } else {
            // Keep pause segments compatible if a monitor mode changes.
            cmd.args(["-video_track_timescale", "90000", "-movflags", "+faststart"])
                .arg(path);
        }
        cmd.stdin(Stdio::piped())
            .stdout(if progress {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stderr(Stdio::piped());
        #[cfg(windows)]
        let job = encoding
            .replay
            .then(super::replay_system::Job::new)
            .transpose()?;
        let mut child = cmd.spawn().context(ENCODER_HELP)?;
        #[cfg(windows)]
        if let Some(job) = &job
            && let Err(error) = job.attach(&child)
        {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        let progress = child.stdout.take().map(Progress::start);
        let mut err = child.stderr.take().context("No recording error stream.")?;
        let log = thread::spawn(move || {
            let mut chunk = [0u8; 1024];
            let mut out = Vec::new();
            while let Ok(n) = err.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                if out.len() < 4096 {
                    out.extend_from_slice(&chunk[..n]);
                }
            }
            String::from_utf8_lossy(&out)
                .lines()
                .take(2)
                .collect::<Vec<_>>()
                .join(" ")
        });
        Ok(Self {
            child,
            #[cfg(windows)]
            _replay_job: job,
            log: Some(log),
            piped,
            camera: encoding.overlay.is_some(),
            replay: encoding.replay,
            progress,
        })
    }

    pub fn input(&mut self) -> Result<ChildStdin> {
        self.child
            .stdin
            .take()
            .context("Could not open the recording pipe.")
    }

    fn exited(&mut self) -> bool {
        !matches!(self.child.try_wait(), Ok(None))
    }

    pub fn ended(&mut self) -> bool {
        self.exited() || self.progress.as_ref().is_some_and(Progress::stalled)
    }

    pub(super) fn media_seconds(&self) -> f64 {
        self.progress.as_ref().map_or(0., |p| {
            p.position_us.load(Ordering::Relaxed) as f64 / 1_000_000.
        })
    }

    pub fn ready(&mut self) -> Result<()> {
        if self.progress.is_some() {
            let deadline = Instant::now() + Duration::from_secs(8);
            loop {
                if self.exited() {
                    if self.replay {
                        bail!(
                            "Could not start Instant Replay. Check the selected display, audio inputs and FFmpeg segment support."
                        );
                    }
                    if !self.camera {
                        bail!(
                            "Could not start system audio. Check playback and the FFmpeg audio encoders."
                        );
                    }
                    bail!(
                        "Could not start the camera overlay. Check camera access, close other camera apps or choose another input."
                    );
                }
                if self.progress.as_ref().and_then(Progress::age).is_some() {
                    return Ok(());
                }
                if Instant::now() >= deadline {
                    if self.replay {
                        bail!(
                            "Instant Replay received no frames in time. Check the display and audio permissions."
                        );
                    }
                    if !self.camera {
                        bail!(
                            "System audio did not start in time. Check playback or turn off system audio."
                        );
                    }
                    bail!(
                        "Camera did not deliver a frame. Check camera access or choose another input."
                    );
                }
                thread::sleep(Duration::from_millis(40));
            }
        }
        thread::sleep(Duration::from_millis(250));
        if self.ended() {
            let detail = self.detail();
            bail!("The recorder stopped before capture started. {detail}");
        }
        Ok(())
    }

    fn detail(&mut self) -> String {
        let message = self
            .log
            .take()
            .and_then(|task| task.join().ok())
            .unwrap_or_default();
        // Older gdigrab versions accept only the desktop or a window title.
        // Two windows can share a title, so keep the selected handle exact.
        if cfg!(windows) && message.contains("title=<windowname>") && !message.contains("hwnd=") {
            return "Window recording requires FFmpeg 7.0 or later with gdigrab. Update FFmpeg or select a display or area.".into();
        }
        if message.contains("Unknown encoder 'libx264'") {
            return ENCODER_HELP.into();
        }
        message
    }

    pub fn finish(mut self) -> Result<()> {
        if !self.piped
            && let Ok(mut input) = self.input()
        {
            let _ = input.write_all(b"q\n");
        }
        let stalled = self.progress.as_ref().is_some_and(Progress::stalled);
        let deadline = Instant::now() + Duration::from_secs(if stalled { 4 } else { 30 });
        loop {
            if let Some(status) = self.child.try_wait()? {
                ensure!(status.success(), "Could not write MP4. {}", self.detail());
                return Ok(());
            }
            if Instant::now() >= deadline {
                bail!("The encoder did not finish in time.");
            }
            thread::sleep(Duration::from_millis(25));
        }
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        if !self.exited() {
            let _ = self.child.kill();
        }
        let _ = self.child.wait();
        let _ = self.detail();
        if let Some(progress) = self.progress.take() {
            let _ = progress.reader.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encoder_parallelism_is_bounded() {
        let high = 2560 * 1440 * 120;
        assert_eq!(workers(high, 1), (1, 1));
        assert_eq!(workers(high, 4), (2, 1));
        assert_eq!(workers(high, 8), (5, 2));
        assert_eq!(workers(high, 128), (6, 2));
        assert_eq!(workers(1280 * 720 * 30, 128), (2, 1));
    }

    #[test]
    fn profiles_bound_high_motion_video_at_the_encoded_size() {
        let profile = |quality| Encoding::for_capture(1920, 1080, 60, quality);
        let small = profile(Quality::Compact);
        let standard = profile(Quality::Balanced);
        let large = profile(Quality::High);
        assert!(small.crf > standard.crf && standard.crf > large.crf);
        assert!(small.max_kbps < standard.max_kbps && standard.max_kbps < large.max_kbps);
        assert_eq!(standard.frames_per_gop, 240);
        assert!(
            Encoding::for_capture(1280, 720, 30, Quality::Balanced).max_kbps < standard.max_kbps
        );
        assert_eq!(
            Encoding::for_capture(3840, 2160, 60, Quality::High).max_kbps,
            80_000
        );
        let mut cmd = program();
        small.configure(&mut cmd);
        let flags: Vec<_> = cmd.get_args().filter_map(|arg| arg.to_str()).collect();
        assert!(flags.windows(2).any(|p| p == ["-crf", "27"]));
        assert!(flags.windows(2).any(|p| p == ["-maxrate:v", "11197k"]));
        assert!(flags.windows(2).any(|p| p == ["-bufsize:v", "11197k"]));
        assert!(flags.windows(2).any(|p| p == ["-fps_mode:v", "vfr"]));
        assert!(
            flags
                .windows(2)
                .any(|p| p == ["-x264-params", "force-cfr=0"])
        );
        assert!(!flags.contains(&"-r"));
    }

    #[test]
    fn synthetic_120hz_capture_keeps_the_gap_in_the_mp4() {
        if program()
            .arg("-version")
            .stdout(Stdio::null())
            .status()
            .is_err()
        {
            return;
        }
        let path =
            std::env::temp_dir().join(format!("{}.mp4", crate::files::random_name().unwrap()));
        let mut cmd = program();
        cmd.args([
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=128x72:rate=120:duration=1",
        ]);
        // Simulate missed frames at high load. Keep the first and last
        // twelve samples with an 800 ms gap between them.
        let encoder = Encoder::spawn(
            &mut cmd,
            &path,
            r"select=lt(n\,12)+gte(n\,108)",
            0,
            true,
            Encoding::for_capture(128, 72, 120, Quality::Balanced),
        )
        .unwrap();
        encoder.finish().unwrap();
        let bytes = std::fs::read(&path).unwrap();
        std::fs::remove_file(path).unwrap();
        // This fixture has a single track. Read its time-to-sample table
        // directly, without depending on a separate ffprobe executable.
        let stts = bytes.windows(4).position(|s| s == b"stts").unwrap();
        let word = |p: usize| u32::from_be_bytes(bytes[p..p + 4].try_into().unwrap());
        let mut frames = 0;
        let mut longest = 0;
        for i in 0..word(stts + 8) as usize {
            frames += word(stts + 12 + i * 8);
            longest = longest.max(word(stts + 16 + i * 8));
        }
        assert_eq!(frames, 24);
        assert!(
            longest > 60_000,
            "Missing timestamp gap on a 90 kHz timeline"
        );
    }

    #[test]
    fn synthetic_overlay_is_round_and_ends_on_camera_loss() {
        if program()
            .arg("-version")
            .stdout(Stdio::null())
            .status()
            .is_err()
        {
            return;
        }
        let path =
            std::env::temp_dir().join(format!("{}.mp4", crate::files::random_name().unwrap()));
        let mut cmd = program();
        // All four inputs are generated in memory. The camera ends a second
        // before the screen and both audio streams.
        for source in [
            "color=c=black:s=320x240:r=60:d=2",
            "sine=frequency=440:duration=2",
            "sine=frequency=680:duration=2",
            "color=c=red:s=64x48:r=24:d=1",
        ] {
            cmd.args(["-f", "lavfi", "-i", source]);
        }
        let mut encoding = Encoding::for_capture(320, 240, 60, Quality::Balanced);
        encoding.overlay = Some(Overlay::new(320, 240).unwrap());
        let encoder = Encoder::spawn(&mut cmd, &path, "scale=320:240", 2, true, encoding).unwrap();
        encoder.finish().unwrap();
        let decoded = program()
            .arg("-i")
            .arg(&path)
            .args([
                "-map",
                "0:v:0",
                "-frames:v",
                "1",
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgb24",
                "pipe:1",
            ])
            .output()
            .unwrap();
        let bytes = std::fs::read(&path).unwrap();
        std::fs::remove_file(path).unwrap();
        assert!(decoded.status.success());
        assert!(bytes.windows(4).any(|s| s == b"mp4a"));
        let red = |x: usize, y: usize| decoded.stdout[(y * 320 + x) * 3];
        assert!(red(288, 208) > 160, "The camera center should be red.");
        assert!(
            red(264, 184) < 70,
            "Outside the circle the screen should be black."
        );
        assert!(red(20, 20) < 50);
        // With two seconds of screen data, an overlay that froze the lost
        // camera would produce 120 frames. Stop near the last camera frame.
        let stts = bytes.windows(4).position(|s| s == b"stts").unwrap();
        let word = |p: usize| u32::from_be_bytes(bytes[p..p + 4].try_into().unwrap());
        let frames: u32 = (0..word(stts + 8) as usize)
            .map(|i| word(stts + 12 + i * 8))
            .sum();
        assert!(
            (50..=65).contains(&frames),
            "Unexpected frame count: {frames}"
        );
    }

    #[test]
    fn synthetic_video_pipe() {
        if program()
            .arg("-version")
            .stdout(Stdio::null())
            .status()
            .is_err()
        {
            return;
        }
        let path =
            std::env::temp_dir().join(format!("{}.mp4", crate::files::random_name().unwrap()));
        let mut cmd = program();
        cmd.args([
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "-video_size",
            "64x64",
            "-framerate",
            "15",
            "-i",
            "pipe:0",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=1",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=680:duration=1",
        ]);
        let mut encoder = Encoder::spawn(
            &mut cmd,
            &path,
            "crop=32:32:10:10,scale=24:24",
            2,
            true,
            Encoding::for_capture(24, 24, 15, Quality::Balanced),
        )
        .unwrap();
        encoder.ready().unwrap();
        let mut input = encoder.input().unwrap();
        for n in 0..15 {
            input.write_all(&[n * 10; 64 * 64 * 4]).unwrap();
        }
        drop(input);
        encoder.finish().unwrap();
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(&bytes[4..8], b"ftyp");
        assert!(bytes.windows(4).any(|s| s == b"avc1"));
        assert!(bytes.windows(4).any(|s| s == b"mp4a"));
        std::fs::remove_file(path).unwrap();
    }
}
