//! Join completed recording or replay segments. Keep the hardware-compressed
//! samples unchanged, preserve all audio tracks and discard paused time.
use anyhow::{Context, Result, ensure};
use std::path::{Path, PathBuf};

#[cfg(target_os = "macos")]
pub(super) fn duration(path: &Path) -> Result<f64> {
    use objc2_av_foundation::AVAsset;
    use objc2_foundation::NSURL;

    // SAFETY: local, finalized asset. No Objective-C object leaves this worker.
    objc2::rc::autoreleasepool(|_| unsafe {
        let url = NSURL::from_file_path(path).context("Invalid recording path.")?;
        let seconds = AVAsset::assetWithURL(&url).duration().seconds();
        ensure!(
            seconds.is_finite() && seconds > 0.,
            "Empty recording segment."
        );
        Ok(seconds)
    })
}

#[cfg(target_os = "macos")]
pub(super) fn join(parts: &[PathBuf], output: &Path) -> Result<()> {
    join_mac(parts, output, false)
}

#[cfg(target_os = "macos")]
pub(super) fn join_replay(parts: &[PathBuf], output: &Path) -> Result<()> {
    join_mac(parts, output, true)
}

#[cfg(target_os = "macos")]
fn join_mac(parts: &[PathBuf], output: &Path, replay: bool) -> Result<()> {
    use objc2::rc::Retained;
    use objc2_av_foundation::{
        AVAsset, AVAssetExportPresetPassthrough, AVAssetExportSession, AVAssetExportSessionStatus,
        AVFileTypeMPEG4, AVMutableComposition,
    };
    use objc2_core_media::{CMTimeRange, kCMTimeZero};
    use objc2_foundation::{NSError, NSURL};
    use std::{ffi::c_void, sync::mpsc, time::Duration};

    unsafe extern "C" {
        fn stillcut_replay_insert(timeline: *const c_void, asset: *const c_void) -> bool;
        fn stillcut_replay_tracks_match(timeline: *const c_void, asset: *const c_void) -> bool;
    }

    // SAFETY: this worker owns the composition, the local URLs and the export
    // session throughout each operation. The blocks only retain thread-safe
    // senders. The replay helpers only borrow the live composition and asset
    // pointers synchronously on this same thread.
    objc2::rc::autoreleasepool(|_| unsafe {
        let destination = NSURL::from_file_path(output).context("Invalid recording path.")?;
        let composition = AVMutableComposition::composition();
        let mut end = kCMTimeZero;
        for path in parts {
            let url = NSURL::from_file_path(path).context("Invalid segment path.")?;
            let asset = AVAsset::assetWithURL(&url);
            let duration = asset.duration();
            let seconds = duration.seconds();
            ensure!(
                seconds.is_finite() && seconds > 0.,
                "An empty recording segment could not be joined."
            );
            if replay {
                ensure!(
                    stillcut_replay_insert(
                        Retained::as_ptr(&composition).cast(),
                        Retained::as_ptr(&asset).cast(),
                    ),
                    "Could not append the replay segment to its video and audio tracks."
                );
                continue;
            }
            let (send, receive) = mpsc::channel();
            let ready = block2::RcBlock::new(move |error: *mut NSError| {
                let _ = send.send(error.is_null());
            });
            composition.insertTimeRange_ofAsset_atTime_completionHandler(
                CMTimeRange {
                    start: kCMTimeZero,
                    duration,
                },
                &asset,
                end,
                &ready,
            );
            ensure!(
                receive
                    .recv_timeout(Duration::from_secs(30))
                    .unwrap_or(false),
                "A recording segment could not be added."
            );
            end = end.add(duration);
        }
        let exporter = AVAssetExportSession::exportSessionWithAsset_presetName(
            &composition,
            AVAssetExportPresetPassthrough,
        )
        .context("macOS couldn’t create an MP4 writer.")?;
        exporter.setOutputURL(Some(&destination));
        exporter.setOutputFileType(AVFileTypeMPEG4);
        exporter.setShouldOptimizeForNetworkUse(true);
        let (send, receive) = mpsc::channel();
        let ready = block2::RcBlock::new(move || {
            let _ = send.send(());
        });
        exporter.exportAsynchronouslyWithCompletionHandler(&ready);
        if receive.recv_timeout(Duration::from_secs(180)).is_err() {
            exporter.cancelExport();
            anyhow::bail!("macOS did not finish writing the recording in time.");
        }
        ensure!(
            exporter.status() == AVAssetExportSessionStatus::Completed,
            "Could not join the recording. {}",
            exporter
                .error()
                .map(|e| e.localizedDescription().to_string())
                .unwrap_or_default()
        );
        if replay {
            let result = AVAsset::assetWithURL(&destination);
            ensure!(
                stillcut_replay_tracks_match(
                    Retained::as_ptr(&composition).cast(),
                    Retained::as_ptr(&result).cast(),
                ),
                "The saved replay did not preserve the video and audio tracks."
            );
        }
        Ok(())
    })
}

#[cfg(not(target_os = "macos"))]
pub(super) use join_ffmpeg as join;

#[cfg(any(not(target_os = "macos"), test))]
pub(super) fn join_ffmpeg(parts: &[PathBuf], output: &Path) -> Result<()> {
    use crate::files::{private_file, random_name};
    use std::io::Write;
    use std::process::Stdio;
    let manifest = output.with_file_name(format!("{}.ffconcat", random_name()?));
    let mut list = private_file(&manifest)?;
    let run = || -> Result<()> {
        writeln!(list, "ffconcat version 1.0")?;
        for file in parts {
            let name = file
                .file_name()
                .and_then(|v| v.to_str())
                .context("Invalid segment path.")?;
            ensure!(
                file.parent() == output.parent()
                    && name.ends_with(".mp4")
                    && !name.starts_with('.')
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)),
                "Invalid recording segment."
            );
            writeln!(list, "file {name}")?;
        }
        drop(list);
        let status = super::encode::program()
            .args([
                "-nostdin",
                "-f",
                "concat",
                "-safe",
                "1",
                "-protocol_whitelist",
                "file",
                "-i",
            ])
            .arg(&manifest)
            .args([
                "-map",
                "0:v:0",
                "-map",
                "0:a?",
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
            .status()
            .context("Could not run FFmpeg.")?;
        ensure!(status.success(), "FFmpeg could not join the recording.");
        Ok(())
    };
    let result = run();
    let _ = std::fs::remove_file(manifest);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        process::{Command, Stdio},
    };

    #[test]
    fn paused_segments_keep_duration_and_both_audio_tracks() {
        let ffmpeg = super::super::encode::program;
        if ffmpeg()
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
        let folder = std::env::temp_dir().join(crate::files::random_name().unwrap());
        crate::files::private_dir(&folder).unwrap();
        let original = folder.join("source.mp4");
        let copy = folder.join("part2.mp4");
        let status = ffmpeg()
            .args([
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=96x64:r=12:d=0.5",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=0.5",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=830:duration=0.5",
                "-map",
                "0:v",
                "-map",
                "1:a",
                "-map",
                "2:a",
                "-c:v",
                "libx264",
                "-threads",
                "1",
                "-c:a",
                "aac",
            ])
            .arg(&original)
            .status()
            .unwrap();
        assert!(status.success());
        fs::copy(&original, &copy).unwrap();
        let files = [original, copy];
        let verify = |file: &Path| {
            let probe = Command::new("ffprobe")
                .args([
                    "-v",
                    "error",
                    "-show_entries",
                    "stream=codec_name:format=duration",
                    "-of",
                    "json",
                ])
                .arg(file)
                .output()
                .unwrap();
            assert!(probe.status.success());
            let data: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
            let duration = data["format"]["duration"]
                .as_str()
                .unwrap()
                .parse::<f64>()
                .unwrap();
            assert!(
                (0.95..1.15).contains(&duration),
                "Unexpected duration {duration}"
            );
            #[cfg(target_os = "macos")]
            assert!((super::duration(file).unwrap() - duration).abs() < 0.08);
            let tracks = data["streams"].as_array().unwrap();
            assert_eq!(
                tracks.iter().filter(|v| v["codec_name"] == "h264").count(),
                1
            );
            assert_eq!(
                tracks.iter().filter(|v| v["codec_name"] == "aac").count(),
                2
            );
            fs::remove_file(file).unwrap();
        };
        let merged = folder.join("merged.mp4");
        join_ffmpeg(&files, &merged).unwrap();
        verify(&merged);
        #[cfg(target_os = "macos")]
        {
            join(&files, &merged).unwrap();
            verify(&merged);
        }
        for file in files {
            fs::remove_file(file).unwrap();
        }
        fs::remove_dir(&folder).unwrap();
    }
}
