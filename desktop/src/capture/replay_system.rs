//! A single display encoder writes a private spool. Only finalized MP4s
//! enter the rolling buffer. Saving never stops or reopens the capture.
use super::{Options, encode, replay::Chunk, system};
use crate::files::{private_file, random_name};
use anyhow::{Context, Result, bail, ensure};
use std::{
    fs::{self, File},
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const LIST: &str = "segments.csv";
const ROWS: usize = 32;
const MAX_LIST_BYTES: usize = ROWS * 128;
const INVALID: &str = "The replay segment list is incomplete. Restart Instant Replay.";
const WARMING: &str = "Instant Replay needs another second of video. Try saving again.";

// Do not leave an unattended GDI recorder running if the app is terminated.
// Only the app owns the unnamed job handle, so closing the app kills FFmpeg.
#[cfg(windows)]
pub(super) struct Job(std::os::windows::io::OwnedHandle);

#[cfg(windows)]
impl Job {
    pub(super) fn new() -> Result<Self> {
        use std::os::windows::io::{FromRawHandle, OwnedHandle};
        use windows::{
            Win32::System::JobObjects::{
                CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
                SetInformationJobObject,
            },
            core::PCWSTR,
        };
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: CreateJobObjectW returns an owned, non-inheritable handle.
        // The size and layout of the borrowed limits match the information class.
        unsafe {
            let raw = CreateJobObjectW(None, PCWSTR::null())?;
            let owner = OwnedHandle::from_raw_handle(raw.0);
            SetInformationJobObject(
                raw,
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&limits).cast(),
                std::mem::size_of_val(&limits) as u32,
            )?;
            Ok(Self(owner))
        }
    }

    pub(super) fn attach(&self, child: &std::process::Child) -> Result<()> {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{Foundation::HANDLE, System::JobObjects::AssignProcessToJobObject};
        // SAFETY: neither borrowed handle is closed or consumed by this call.
        unsafe {
            AssignProcessToJobObject(
                HANDLE(self.0.as_raw_handle()),
                HANDLE(child.as_raw_handle()),
            )
        }
        .context("Windows could not protect the replay process against an unexpected exit.")
    }
}

pub(super) fn configure(cmd: &mut Command, dir: &Path) -> Result<()> {
    ensure!(
        dir.is_absolute() && fs::symlink_metadata(dir)?.is_dir(),
        "Instant Replay needs a private recording directory."
    );
    // The segment muxer itself can overwrite an old sequence despite -n.
    // Require a new spool. A lock file owned by the session is fine.
    for entry in fs::read_dir(dir)? {
        let name = entry?.file_name();
        ensure!(
            !name
                .to_string_lossy()
                .to_ascii_lowercase()
                .starts_with("seg"),
            "The Instant Replay folder is already in use."
        );
    }
    // Drop covers ordinary stop/error paths. A forced exit must also kill
    // an unattended X11 grabber, which otherwise outlives its parent.
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        let parent = std::process::id();
        // SAFETY: the post-fork hook makes only direct system calls and
        // constructs errno values. No locks, allocations or formatting.
        unsafe {
            cmd.pre_exec(move || {
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL as libc::c_ulong) != 0 {
                    return Err(std::io::Error::last_os_error());
                }
                // Parent termination between fork and prctl is not signaled.
                if libc::getppid() as u32 != parent {
                    return Err(std::io::Error::from_raw_os_error(libc::ESRCH));
                }
                Ok(())
            });
        }
    }
    // Relative filenames keep '%' in a parent folder from becoming a
    // second sequence specifier. The executable is an absolute trusted path.
    cmd.current_dir(dir).args([
        "-bf:v",
        "0",
        "-force_key_frames:v",
        "expr:gte(t,n_forced*1)",
        "-f",
        "segment",
        "-reference_stream",
        "v:0",
        "-segment_format",
        "mp4",
        "-segment_format_options",
        "video_track_timescale=90000",
        "-segment_time",
        "1",
        "-reset_timestamps",
        "1",
        "-segment_list",
        LIST,
        "-segment_list_type",
        "csv",
        "-segment_list_size",
        &ROWS.to_string(),
        "seg%09d.mp4",
    ]);
    Ok(())
}

fn sequence(name: &str) -> Result<u32> {
    let digits = name
        .strip_prefix("seg")
        .and_then(|v| v.strip_suffix(".mp4"))
        .filter(|v| v.len() == 9 && v.bytes().all(|c| c.is_ascii_digit()))
        .context(INVALID)?;
    digits.parse().context(INVALID)
}

#[derive(Default)]
struct Journal {
    next: u32,
    end: f64,
}

impl Journal {
    fn read(&mut self, dir: &Path) -> Result<Vec<Chunk>> {
        let file = match File::open(dir.join(LIST)) {
            Ok(file) => file,
            // Until the first rotation, or while the list is replaced on
            // Windows. The separate rotation watchdog bounds this retry.
            Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::PermissionDenied) => {
                return Ok(Vec::new());
            }
            Err(e) => return Err(e.into()),
        };
        let mut csv = String::new();
        file.take(MAX_LIST_BYTES as u64 + 1)
            .read_to_string(&mut csv)?;
        ensure!(csv.len() <= MAX_LIST_BYTES, INVALID);
        if !csv.ends_with('\n') {
            return Ok(Vec::new());
        }
        let mut next = self.next;
        let mut end = self.end;
        let mut ready = Vec::new();
        for (i, row) in csv.lines().enumerate() {
            ensure!(i < ROWS, INVALID);
            let mut columns = row.split(',');
            let name = columns.next().context(INVALID)?;
            let id = sequence(name)?;
            if id < self.next {
                // Older rows can already have been reclaimed by the core.
                continue;
            }
            ensure!(id == next, INVALID);
            let start: f64 = columns.next().context(INVALID)?.parse().context(INVALID)?;
            let stop: f64 = columns.next().context(INVALID)?.parse().context(INVALID)?;
            ensure!(
                columns.next().is_none()
                    && start >= 0.
                    && stop > start
                    && stop.is_finite()
                    && stop > end,
                INVALID
            );
            // FFmpeg updates the CSV after writing the trailer but just
            // before closing the file. The next open proves the old handle
            // is closed, including on Windows. Never read the current file.
            if !dir.join(format!("seg{:09}.mp4", id + 1)).try_exists()? {
                break;
            }
            let path = dir.join(name);
            let meta = fs::symlink_metadata(&path)?;
            ensure!(meta.is_file() && meta.len() > 0, INVALID);
            ready.push(Chunk {
                path,
                start,
                end: stop,
            });
            next += 1;
            end = stop;
        }
        self.next = next;
        self.end = end;
        Ok(ready)
    }
}

pub(super) struct Driver {
    live: Option<system::Driver>,
    dir: PathBuf,
    journal: Journal,
    last_rotation: Instant,
    checked: Instant,
}

impl Driver {
    pub(super) fn start(opts: &Options, dir: &Path) -> Result<Self> {
        let live = system::Driver::start_replay(opts, dir)?;
        let now = Instant::now();
        Ok(Self {
            live: Some(live),
            dir: dir.into(),
            journal: Journal::default(),
            last_rotation: now,
            checked: now,
        })
    }

    pub(super) fn elapsed(&self) -> f64 {
        // Never extrapolate forward while the encoder is backlogged. Each
        // position came from FFmpeg before the save action.
        self.live.as_ref().map_or(self.journal.end, |driver| {
            driver
                .media_seconds()
                .max(self.journal.end)
                .min(driver.started.elapsed().as_secs_f64())
        })
    }

    pub(super) fn poll(&mut self, flush: bool) -> Result<Vec<Chunk>> {
        let source = self.live.as_mut().context("Instant Replay is off.")?;
        ensure!(
            !source.ended(),
            "The display or an audio source stopped. Restart Instant Replay."
        );
        if flush || self.checked.elapsed() >= Duration::from_secs(1) {
            source.validate_replay_display()?;
            self.checked = Instant::now();
        }
        // A save waits for the next regular IDR, without signalling the
        // child or disrupting live audio. The requested cutoff stays fixed.
        let chunks = self.journal.read(&self.dir)?;
        if !chunks.is_empty() {
            self.last_rotation = Instant::now();
        }
        ensure!(
            self.last_rotation.elapsed() < Duration::from_secs(8),
            "Instant Replay stopped writing clips. Check free space and the display."
        );
        Ok(chunks)
    }

    pub(super) fn stop(self) {
        drop(self);
    }
}

impl Drop for Driver {
    fn drop(&mut self) {
        if let Some(writer) = self.live.take() {
            // Stop the compositor pump / WASAPI writer and reap FFmpeg.
            // The final open segment is deliberately never offered for save.
            writer.discard();
        }
    }
}

fn command() -> Command {
    #[cfg(test)]
    if let Some(path) = std::env::var_os("STILLCUT_TEST_FFMPEG") {
        let mut cmd = Command::new(path);
        cmd.args(["-hide_banner", "-loglevel", "error", "-nostats"]);
        return cmd;
    }
    encode::program()
}

// Fast-start MP4 puts mvhd at the front. Read just that clock rather than
// requiring a second executable or inferring the duration from file size.
fn duration(path: &Path) -> Result<f64> {
    fn atom<'a>(mut data: &'a [u8], tag: &[u8; 4]) -> Option<&'a [u8]> {
        loop {
            let size = u32::from_be_bytes(data.get(..4)?.try_into().ok()?) as usize;
            if size < 8 {
                return None;
            }
            if data.get(4..8)? == tag {
                return data.get(8..);
            }
            data = data.get(size..)?;
        }
    }
    let mut prefix = [0; 256];
    File::open(path)?.read_exact(&mut prefix)?;
    const BAD: &str = "FFmpeg did not produce a playable replay.";
    let movie = atom(&prefix, b"moov").context(BAD)?;
    let header = atom(movie, b"mvhd")
        .filter(|h| h.len() >= 32)
        .context(BAD)?;
    let (offset, ticks) = match header[0] {
        0 => (
            12,
            u64::from(u32::from_be_bytes(header[16..20].try_into()?)),
        ),
        1 => (20, u64::from_be_bytes(header[24..32].try_into()?)),
        _ => bail!(BAD),
    };
    let scale = u32::from_be_bytes(header[offset..offset + 4].try_into()?);
    ensure!(scale != 0 && ticks != 0, BAD);
    Ok(ticks as f64 / f64::from(scale))
}

fn manifest(list: &mut File, dir: &Path, chunks: &[Chunk], cutoff: f64) -> Result<()> {
    writeln!(list, "ffconcat version 1.0")?;
    let mut previous = None;
    for (i, chunk) in chunks.iter().enumerate() {
        let name = chunk
            .path
            .file_name()
            .and_then(|v| v.to_str())
            .context(INVALID)?;
        let id = sequence(name)?;
        ensure!(
            chunk.path.parent() == Some(dir)
                && previous.is_none_or(|last| id == last + 1)
                && fs::symlink_metadata(&chunk.path)?.is_file(),
            INVALID
        );
        previous = Some(id);
        writeln!(list, "file {name}")?;
        // Preserve the video timeline, including real gaps, rather than
        // accumulating a partial AAC packet of drift at each segment join.
        let until = chunks.get(i + 1).map_or(cutoff, |next| next.start);
        let span = until - chunk.start;
        ensure!(span.is_finite() && span > 0. && until <= cutoff, INVALID);
        writeln!(list, "duration {span:.6}")?;
        if i + 1 == chunks.len() {
            // With B-frames disabled, the last DTS cutoff also bounds PTS.
            writeln!(list, "outpoint {span:.6}")?;
        }
    }
    Ok(())
}

fn remux(list: &Path, output: &Path, span: f64) -> Result<f64> {
    let mut child = command()
        .args([
            "-nostdin",
            "-xerror",
            "-f",
            "concat",
            "-safe",
            "1",
            "-protocol_whitelist",
            "file",
            "-i",
        ])
        .arg(list)
        .args([
            "-map",
            "0:v:0",
            "-map",
            "0:a?",
            "-t",
            &format!("{span:.6}"),
            "-c",
            "copy",
            "-movflags",
            "+faststart",
            "-map_metadata",
            "-1",
            "-n",
        ])
        .arg(output)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context(encode::ENCODER_HELP)?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                ensure!(
                    status.success(),
                    "FFmpeg could not save the replay. Check free space."
                );
                break;
            }
            Ok(None) if started.elapsed() < Duration::from_secs(60) => {
                thread::sleep(Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                bail!("FFmpeg did not finish saving the replay in time.");
            }
        }
    }
    let seconds = duration(output)?;
    // A final packet can extend the movie by a frame interval.
    ensure!(
        seconds <= span + 0.15,
        "The replay timestamp could not be verified."
    );
    Ok(seconds)
}

pub(super) fn assemble(chunks: &[Chunk], output: &Path, end: f64, seconds: u32) -> Result<f64> {
    ensure!(end.is_finite() && end > 0. && seconds > 0, WARMING);
    // Advance to a fresh keyframe instead of copying hidden preroll from
    // before the requested interval. Keep the final AAC packet (1024 at
    // 48 kHz) and small timestamp round-off safely before the click.
    let cutoff = end.min(chunks.last().context(WARMING)?.end) - 0.04;
    let from = (end - f64::from(seconds)).max(0.);
    let first = chunks.partition_point(|c| c.start < from);
    let stop = chunks.partition_point(|c| c.start < cutoff);
    let selected = chunks
        .get(first..stop)
        .filter(|s| !s.is_empty())
        .context(WARMING)?;
    let span = cutoff - selected[0].start;
    ensure!(span > 0.05, WARMING);
    let dir = selected[0].path.parent().context(INVALID)?;
    ensure!(
        output.is_absolute() && !output.starts_with(dir) && !output.try_exists()?,
        "Choose a new replay file outside the recording buffer."
    );
    let path = dir.join(format!("{}.ffconcat", random_name()?));
    let mut list = private_file(&path)?;
    let written = manifest(&mut list, dir, selected, cutoff);
    drop(list);
    let result = written.and_then(|_| remux(&path, output, span));
    let _ = fs::remove_file(path);
    if result.is_err() {
        let _ = fs::remove_file(output);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        capture::{
            Quality,
            encode::{Encoder, Encoding},
        },
        files::private_dir,
    };

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Result<Self> {
            let path = std::env::temp_dir().join(random_name()?);
            private_dir(&path)?;
            Ok(Self(path))
        }

        fn spool(&self) -> Result<PathBuf> {
            let dir = self.0.join("buffer 100%");
            private_dir(&dir)?;
            Ok(dir)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[cfg(windows)]
    #[test]
    fn replay_job_close_stops_a_child_without_ffmpeg_or_devices() -> Result<()> {
        use std::os::windows::process::CommandExt;
        // The helper runs just this one test with a private environment
        // flag. No shell, capture permissions, devices or FFmpeg required.
        const CHILD: &str = "STILLCUT_TEST_REPLAY_CHILD";
        if std::env::var_os(CHILD).is_some() {
            thread::sleep(Duration::from_secs(12));
            return Ok(());
        }
        let job = Job::new()?;
        let mut child = Command::new(std::env::current_exe()?)
            .creation_flags(0x0800_0000)
            .arg("replay_job_close_stops_a_child_without_ffmpeg_or_devices")
            .env(CHILD, "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        if let Err(error) = job.attach(&child) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        assert!(child.try_wait()?.is_none());
        drop(job);
        let deadline = Instant::now() + Duration::from_secs(4);
        while child.try_wait()?.is_none() {
            if Instant::now() > deadline {
                let _ = child.kill();
                let _ = child.wait();
                bail!("Closing the replay job left a child running.");
            }
            thread::sleep(Duration::from_millis(10));
        }
        Ok(())
    }

    #[test]
    fn journal_waits_for_rotation_and_never_reissues_old_files() -> Result<()> {
        let fixture = Fixture::new()?;
        let dir = fixture.spool()?;
        let row = "seg000000000.mp4,0.000000,1.001111\r\n";
        let index = dir.join(LIST);
        let first = dir.join("seg000000000.mp4");
        let mut journal = Journal::default();
        assert!(journal.read(&dir)?.is_empty());
        fs::write(&first, [1])?;
        fs::write(&index, row)?;
        assert!(journal.read(&dir)?.is_empty());
        fs::write(dir.join("seg000000001.mp4"), [2])?;
        let chunks = journal.read(&dir)?;
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].path, first);
        assert_eq!(chunks[0].end, 1.001111);
        fs::remove_file(first)?;
        assert!(journal.read(&dir)?.is_empty());
        fs::write(&index, format!("{row}seg000000001.mp4,1.001111,2.1\n"))?;
        fs::write(dir.join("seg000000002.mp4"), [3])?;
        let chunks = journal.read(&dir)?;
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].start, 1.001111);
        assert_eq!(chunks[0].end, 2.1);
        assert!(journal.read(&dir)?.is_empty());
        assert!(configure(&mut command(), &dir).is_err());
        Ok(())
    }

    #[test]
    fn journal_rejects_bad_paths_timestamps_and_lost_rotations() -> Result<()> {
        let fixture = Fixture::new()?;
        let dir = fixture.spool()?;
        let index = dir.join(LIST);
        let mut journal = Journal::default();
        for bad in [
            "../seg000000000.mp4,0,1\n",
            "seg000000000.mp4,-1,1\n",
            "seg000000000.mp4,0,inf\n",
            "seg000000000.mp4,0,NaN\n",
            "seg000000000.mp4,1,1\n",
            "seg000000000.mp4,1,0\n",
            "seg000000032.mp4,32,33\n",
        ] {
            fs::write(&index, bad)?;
            assert!(journal.read(&dir).is_err());
            assert_eq!(journal.next, 0);
        }
        fs::write(&index, "x".repeat(MAX_LIST_BYTES + 1))?;
        assert!(journal.read(&dir).is_err());
        Ok(())
    }

    #[test]
    fn synthetic_silent_replay_keeps_a_bounded_index_without_reusing_a_filename() -> Result<()> {
        if std::env::var_os("STILLCUT_TEST_FFMPEG").is_none() {
            return Ok(());
        }
        let fixture = Fixture::new()?;
        let dir = fixture.spool()?;
        let saved = fixture.0.join("silent.mp4");
        let mut cmd = command();
        // A small number of synthetic frames over more than one index
        // window. No real-time pacing and no audio stream or hardware.
        cmd.args(["-f", "lavfi", "-i", "color=c=green:s=64x64:r=5:d=38.6"]);
        let mut encoding = Encoding::for_capture(64, 64, 5, Quality::Compact);
        encoding.replay = true;
        Encoder::spawn(&mut cmd, &dir, "scale=64:64", 0, true, encoding)?.finish()?;
        let csv = fs::read_to_string(dir.join(LIST))?;
        assert_eq!(csv.lines().count(), ROWS);
        let next = sequence(csv.split(',').next().context(INVALID)?)?;
        assert!(next > 0);
        assert!(dir.join("seg000000000.mp4").is_file());
        assert!(Journal::default().read(&dir).is_err());
        let mut journal = Journal { next, end: 0. };
        let chunks = journal.read(&dir)?;
        assert_eq!(chunks.len(), ROWS - 1);
        let seconds = assemble(&chunks, &saved, 37.5, 15)?;
        assert!(
            (14.0..14.7).contains(&seconds),
            "Unexpected replay length: {seconds}"
        );
        assert!(!fs::read(&saved)?.windows(4).any(|v| v == b"mp4a"));
        Ok(())
    }

    #[test]
    fn synthetic_replay_copies_only_pre_click_video_and_survives_spool_removal() -> Result<()> {
        if std::env::var_os("STILLCUT_TEST_FFMPEG").is_none() {
            return Ok(());
        }
        let fixture = Fixture::new()?;
        let dir = fixture.spool()?;
        let saved = fixture.0.join("saved.mp4");
        let mut cmd = command();
        // Blue is before the first eligible keyframe, red is after the
        // click. Both colors must be absent even from the decoded frames.
        cmd.args([
            "-f", "lavfi", "-i",
            "color=c=black:s=96x64:r=20:d=6.2,drawbox=color=blue:t=fill:enable='lt(t,1)',drawbox=color=red:t=fill:enable='gte(t,4.4)'",
            "-f", "lavfi", "-i",
            "sine=frequency=550:sample_rate=48000:duration=6.2,volume=0:enable='between(t,3.8,4.4)'",
        ]);
        let mut encoding = Encoding::for_capture(96, 64, 20, Quality::Balanced);
        encoding.replay = true;
        Encoder::spawn(&mut cmd, &dir, "scale=96:64", 1, true, encoding)?.finish()?;
        let mut journal = Journal::default();
        let chunks = journal.read(&dir)?;
        assert!(chunks.len() >= 5);
        assert!(journal.read(&dir)?.is_empty());
        assert!(assemble(&chunks, &dir.join("unsafe.mp4"), 4.4, 4).is_err());
        let seconds = assemble(&chunks, &saved, 4.4, 4)?;
        assert!(
            (3.1..3.49).contains(&seconds),
            "Unexpected replay length: {seconds}"
        );
        assert!(assemble(&chunks, &saved, 4.4, 4).is_err());
        fs::remove_dir_all(&dir)?;
        assert!(fs::read(&saved)?.windows(4).any(|v| v == b"mp4a"));
        let decoded = command()
            .arg("-i")
            .arg(&saved)
            .args([
                "-map",
                "0:v:0",
                "-vf",
                "scale=4:4",
                "-fps_mode:v",
                "passthrough",
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgb24",
                "pipe:1",
            ])
            .output()?;
        assert!(decoded.status.success());
        assert!((61..=70).contains(&(decoded.stdout.len() / (4 * 4 * 3))));
        assert!(
            decoded.stdout.iter().all(|v| *v < 45),
            "Outside frames were included"
        );
        // The test tone falls silent before the click and resumes after it.
        // Copying a whole final segment would leak that second burst.
        let sound = command()
            .arg("-i")
            .arg(&saved)
            .args([
                "-map", "0:a:0", "-ar", "8000", "-ac", "1", "-f", "s16le", "pipe:1",
            ])
            .output()?;
        assert!(sound.status.success());
        let samples = sound
            .stdout
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| i16::from_le_bytes(*pair).unsigned_abs())
            .collect::<Vec<_>>();
        assert!(samples.len() > 23_000);
        assert!(samples[..16_000].iter().any(|v| *v > 500));
        assert!(samples[samples.len() - 1_600..].iter().all(|v| *v < 64));
        Ok(())
    }
}
