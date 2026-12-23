//! Convert an already composited, private WebM to MP4 on systems without an
//! in-process H.264 + AAC encoder. Never accept a tool path or arbitrary args.
use crate::{
    Cmd, encoder,
    files::{Work, remove_if_present},
    friendly,
};
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};
use tauri::{State, ipc::Channel};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
};
use tokio_util::sync::CancellationToken;

const MAX_FILE: u64 = 4 << 30;
#[derive(Default)]
pub(crate) struct Mp4Job(Mutex<Option<(String, CancellationToken)>>);
struct Slot<'a>(&'a Mp4Job);
impl Drop for Slot<'_> {
    fn drop(&mut self) {
        if let Ok(mut running) = self.0.0.lock() {
            *running = None
        }
    }
}
impl Mp4Job {
    fn start(&self, id: &str) -> Result<(Slot<'_>, CancellationToken)> {
        ensure!(
            uuid::Uuid::parse_str(id).is_ok(),
            "Invalid export identifier."
        );
        let mut running = self
            .0
            .lock()
            .map_err(|_| anyhow::anyhow!("Export unavailable."))?;
        ensure!(running.is_none(), "Wait for the other export to finish.");
        let token = CancellationToken::new();
        *running = Some((id.to_string(), token.clone()));
        Ok((Slot(self), token))
    }
    fn cancel(&self, id: &str) {
        if let Ok(guard) = self.0.lock()
            && let Some((key, token)) = guard.as_ref()
            && key == id
        {
            token.cancel();
        }
    }
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Profile {
    Compact,
    Balanced,
    High,
}

#[derive(Deserialize)]
pub(crate) struct Request {
    id: String,
    source: PathBuf,
    duration: f64,
    compression: Profile,
}

fn validated_input(work: &Work, request: &Request) -> Result<PathBuf> {
    let source = work.checked_media(&request.source)?;
    ensure!(
        source.parent() == Some(work.0.as_path())
            && source.extension().is_some_and(|s| s == "webm"),
        "Select a rendered WebM from this export."
    );
    ensure!(
        (1..=MAX_FILE).contains(&source.metadata()?.len()),
        "The intermediate video is empty or too large."
    );
    ensure!(
        request.duration.is_finite() && request.duration > 0.0 && request.duration <= 86400.0,
        "Invalid movie duration."
    );
    Ok(source)
}

async fn convert(
    binary: &Path,
    request: &Request,
    destination: &Path,
    cancel: &CancellationToken,
    mut progress: impl FnMut(f64),
) -> Result<()> {
    ensure!(
        binary.is_absolute() && binary.is_file(),
        "Choose FFmpeg in Screen recorder setup, or export WebM."
    );
    ensure!(!cancel.is_cancelled(), "Export cancelled.");
    let (crf, audio) = match request.compression {
        Profile::Compact => ("25", "96k"),
        Profile::Balanced => ("21", "192k"),
        Profile::High => ("17", "256k"),
    };
    let mut command = Command::new(binary);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .args([
            "-hide_banner",
            "-nostdin",
            "-n",
            "-loglevel",
            "error",
            "-nostats",
            "-progress",
            "pipe:1",
            "-protocol_whitelist",
            "file",
            "-filter_threads",
            "1",
            "-threads",
            "2",
            "-f",
            "matroska",
            "-i",
        ])
        .arg(&request.source)
        .args([
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-map_metadata",
            "-1",
            "-map_chapters",
            "-1",
            "-vf",
            "pad=ceil(iw/2)*2:ceil(ih/2)*2",
            "-pix_fmt",
            "yuv420p",
            "-c:v",
            "libx264",
            "-threads",
            "2",
            "-preset",
            "veryfast",
            "-crf",
            crf,
            "-fps_mode",
            "passthrough",
            "-c:a",
            "aac",
            "-b:a",
            audio,
            "-movflags",
            "+faststart",
            "-f",
            "mp4",
        ])
        .arg(destination)
        .spawn()
        .context("Could not start FFmpeg. Check Screen recorder setup or save a WebM.")?;
    let out = child
        .stdout
        .take()
        .context("No encoder progress channel.")?;
    let mut lines = BufReader::new(out).lines();
    let mut eof = false;
    let mut guard = tokio::time::interval(Duration::from_secs(1));
    let timeout = tokio::time::sleep(Duration::from_secs_f64(
        (request.duration * 10.0 + 120.0).min(14400.0),
    ));
    tokio::pin!(timeout);
    loop {
        tokio::select! {
            biased;
            ()=cancel.cancelled()=>{let _=child.kill().await;bail!("Export cancelled.")},
            ()=&mut timeout=>{let _=child.kill().await;bail!("The encoder timed out. Try a shorter clip or WebM.")},
            status=child.wait()=>{
                ensure!(status?.success(),"FFmpeg couldn’t finish the MP4. Check for libx264 and AAC, or save WebM.");
                break
            },
            _=guard.tick()=>{
                if tokio::fs::metadata(destination).await.is_ok_and(|m|m.len()>MAX_FILE){
                    let _=child.kill().await;
                    bail!("Export exceeds 4 GiB. Try Compact or a shorter clip.")
                }
            },
            line=lines.next_line(),if !eof=>{
                if let Some(line)=line?{
                    if let Some(us)=line.strip_prefix("out_time_us=").and_then(|s|s.parse::<u64>().ok()){
                        progress(((us as f64/1e6)/request.duration).min(0.99))
                    }
                } else {eof=true}
            }
        }
    }
    ensure!(
        (1..=MAX_FILE).contains(&tokio::fs::metadata(destination).await?.len()),
        "Invalid file size. Try a shorter clip."
    );
    progress(1.0);
    Ok(())
}

#[tauri::command]
pub(crate) fn cancel_mp4(job: State<'_, Mp4Job>, id: String) {
    job.cancel(&id)
}

#[tauri::command]
pub(crate) async fn make_mp4(
    job: State<'_, Mp4Job>,
    work: State<'_, Work>,
    request: Request,
    progress: Channel<f64>,
) -> Cmd<PathBuf> {
    let (_slot, cancel) = friendly(job.start(&request.id))?;
    friendly(validated_input(&work, &request))?;
    let dest = friendly(work.allocate("mp4"))?;
    let binary = tauri::async_runtime::spawn_blocking(encoder::program_path)
        .await
        .map_err(|_| "Could not locate FFmpeg.")?;
    let result = convert(&binary, &request, &dest, &cancel, |n| {
        let _ = progress.send(n);
    })
    .await;
    if result.is_err() || cancel.is_cancelled() {
        let _ = remove_if_present(&dest);
        friendly(result)?;
        return Err("Export cancelled.".into());
    }
    Ok(dest)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancellation_only_targets_active_job() {
        let job = Mp4Job::default();
        let k = uuid::Uuid::new_v4().to_string();
        let other = uuid::Uuid::new_v4().to_string();
        let (slot, token) = job.start(&k).unwrap();
        assert!(job.start(&other).is_err());
        job.cancel(&other);
        assert!(!token.is_cancelled());
        job.cancel(&k);
        assert!(token.is_cancelled());
        drop(slot);
        assert!(job.start(&other).is_ok());
    }
    #[test]
    fn private_rendered_mp4() {
        let Ok(ffmpeg) = std::env::var("STILLCUT_TEST_FFMPEG") else {
            return;
        };
        let root = std::env::temp_dir().join(format!("stillcut-mp4-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let source = root.join("capture.webm");
        let target = root.join("converted.mp4");
        let status = std::process::Command::new(&ffmpeg)
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=480x270:rate=60:duration=1",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=470:duration=1",
                "-c:v",
                "libvpx",
                "-deadline",
                "realtime",
                "-threads",
                "2",
                "-c:a",
                "libopus",
            ])
            .arg(&source)
            .status()
            .unwrap();
        assert!(status.success());
        let request = Request {
            id: uuid::Uuid::new_v4().to_string(),
            source,
            duration: 1.0,
            compression: Profile::Balanced,
        };
        let mut previous = 0.0;
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(convert(
                Path::new(&ffmpeg),
                &request,
                &target,
                &CancellationToken::new(),
                |n| {
                    assert!(n >= previous);
                    previous = n
                },
            ))
            .unwrap();
        assert_eq!(previous, 1.0);
        let probe = std::process::Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-show_entries",
                "stream=codec_name,nb_frames",
                "-of",
                "json",
            ])
            .arg(&target)
            .output()
            .unwrap();
        assert!(probe.status.success());
        let data: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
        assert_eq!(data["streams"][0]["codec_name"], "h264");
        assert_eq!(data["streams"][0]["nb_frames"], "60");
        assert_eq!(data["streams"][1]["codec_name"], "aac");
        std::fs::remove_dir_all(root).unwrap();
    }
}
