//! Camera ownership stays on the capture worker. Only the completed
//! composite (or explicitly interrupted screen original) leaves Rust.
use super::{
    Camera,
    camera::{Overlay, device_id},
};
use crate::files::random_name;
use anyhow::{Context, Result, ensure};
use objc2_av_foundation::{
    AVAsset, AVAuthorizationStatus, AVCaptureDevice, AVCaptureDeviceDiscoverySession,
    AVCaptureDevicePosition, AVCaptureDeviceTypeBuiltInWideAngleCamera,
    AVCaptureDeviceTypeExternal, AVMediaTypeAudio, AVMediaTypeMuxed, AVMediaTypeVideo,
};
use objc2_foundation::{NSArray, NSURL};
use std::{
    ffi::{CString, c_char, c_void},
    fs,
    os::unix::ffi::OsStrExt,
    path::{Path, PathBuf},
    ptr::NonNull,
};

const REVIEW: &str = "The camera overlay couldn’t be completed. This is the screen recording only. Review it before sharing.";

#[repr(C)]
struct Part {
    camera: *const c_char,
    seconds: f64,
}

unsafe extern "C" {
    fn stillcut_camera_prepare(identity: *const c_char, path: *const c_char) -> *mut c_void;
    fn stillcut_camera_arm(handle: *mut c_void) -> bool;
    fn stillcut_camera_healthy(handle: *mut c_void) -> bool;
    fn stillcut_camera_disarm(handle: *mut c_void);
    fn stillcut_camera_close(handle: *mut c_void, save: bool) -> bool;
    fn stillcut_camera_render(
        screen: *const c_char,
        parts: *const Part,
        count: usize,
        output: *const c_char,
        fps: u32,
        side: u32,
        margin: u32,
    ) -> bool;
}

pub(super) fn list() -> Result<Vec<Camera>> {
    // SAFETY: the two device classes and media type are public AVFoundation
    // constants. No session or input is created during discovery. Require
    // an existing grant from the user's explicit camera-permission action.
    objc2::rc::autoreleasepool(|_| unsafe {
        let video = AVMediaTypeVideo.context("Camera access is unavailable.")?;
        ensure!(
            AVCaptureDevice::authorizationStatusForMediaType(video)
                == AVAuthorizationStatus::Authorized,
            "Allow Stillcut in Privacy & Security → Camera to add a camera overlay."
        );
        let types = NSArray::from_slice(&[
            AVCaptureDeviceTypeBuiltInWideAngleCamera,
            AVCaptureDeviceTypeExternal,
        ]);
        let discovery =
            AVCaptureDeviceDiscoverySession::discoverySessionWithDeviceTypes_mediaType_position(
                &types,
                Some(video),
                AVCaptureDevicePosition::Unspecified,
            );
        Ok(discovery
            .devices()
            .iter()
            .filter_map(|device| {
                if !device.isConnected()
                    || AVMediaTypeAudio.is_some_and(|kind| device.hasMediaType(kind))
                    || AVMediaTypeMuxed.is_some_and(|kind| device.hasMediaType(kind))
                {
                    return None;
                }
                let input = device.uniqueID().to_string();
                let name = device.localizedName().to_string();
                (!input.is_empty() && !name.is_empty()).then(|| Camera {
                    id: device_id(&input),
                    name,
                    input,
                })
            })
            .collect())
    })
}

fn local(path: &Path) -> Result<CString> {
    Ok(CString::new(path.as_os_str().as_bytes())?)
}

pub(super) struct Recording {
    handle: Option<NonNull<c_void>>,
    clip: Option<Clip>,
}

impl Recording {
    pub(super) fn prepare(
        device: &Camera,
        screen: &Path,
        width: u32,
        height: u32,
        fps: u32,
    ) -> Result<Self> {
        let clip = Clip::allocate(screen, Overlay::new(width, height)?, fps)?;
        let path = local(&clip.path)?;
        let identity = CString::new(device.input.as_bytes())?;
        // SAFETY: both NUL-terminated strings are live until prepare returns.
        // On success the +1 Objective-C reference is owned by Recording only.
        let handle = NonNull::new(unsafe {
            stillcut_camera_prepare(identity.as_ptr(), path.as_ptr())
        })
        .context(
            "Couldn’t start the selected camera. Check camera access or choose another input.",
        )?;
        Ok(Self {
            handle: Some(handle),
            clip: Some(clip),
        })
    }

    fn raw(&self) -> *mut c_void {
        self.handle.expect("live camera").as_ptr()
    }

    pub(super) fn arm(&self) -> Result<()> {
        // SAFETY: single-worker handle is consumed only by finish or Drop.
        ensure!(
            unsafe { stillcut_camera_arm(self.raw()) },
            "The selected camera did not send a frame. Check the camera and try again."
        );
        Ok(())
    }

    pub(super) fn ended(&self) -> bool {
        // SAFETY: health reads thread-safe delegate state without ownership transfer.
        !unsafe { stillcut_camera_healthy(self.raw()) }
    }

    pub(super) fn disarm(&self) {
        // SAFETY: this only closes the delegate's frame gate.
        unsafe { stillcut_camera_disarm(self.raw()) }
    }

    pub(super) fn bytes(&self) -> u64 {
        self.clip.as_ref().map_or(0, Clip::bytes)
    }

    pub(super) fn finish(mut self) -> Option<Clip> {
        let handle = self.handle.take()?;
        // SAFETY: transfer ownership exactly once and drain the video output.
        let saved = unsafe { stillcut_camera_close(handle.as_ptr(), true) };
        self.clip.take().filter(|clip| saved && clip.bytes() > 128)
    }
}

impl Drop for Recording {
    fn drop(&mut self) {
        if let Some(handle) = self.handle.take() {
            // SAFETY: discard and failed startup have the same single owner.
            unsafe {
                stillcut_camera_close(handle.as_ptr(), false);
            }
        }
    }
}

pub(super) struct Clip {
    path: PathBuf,
    _lease: fs::File,
    geometry: Overlay,
    fps: u32,
    seconds: f64,
}

impl Clip {
    fn allocate(screen: &Path, geometry: Overlay, fps: u32) -> Result<Self> {
        let work = screen.parent().context("Missing recording directory.")?;
        let (path, lease) = crate::files::camera_file(work)?;
        Ok(Self {
            path,
            _lease: lease,
            geometry,
            fps,
            seconds: 0.,
        })
    }

    pub(super) fn bytes(&self) -> u64 {
        fs::metadata(&self.path).map_or(0, |m| m.len())
    }

    pub(super) fn align(&mut self, screen: &Path, estimated: f64) {
        // Match stitch::join's exact segment lengths, including short audio
        // tails. Accumulating wall-clock estimates would drift after pauses.
        // SAFETY: the local URL and asset stay on the owning worker.
        let duration = objc2::rc::autoreleasepool(|_| unsafe {
            NSURL::from_file_path(screen)
                .map(|url| AVAsset::assetWithURL(&url).duration().seconds())
        });
        self.seconds = duration
            .filter(|s| s.is_finite() && *s > 0.)
            .unwrap_or(estimated);
    }
}

impl Drop for Clip {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn composite(screen: &Path, clips: &[Clip]) -> Result<PathBuf> {
    let first = clips.first().context("Missing camera segment.")?;
    let output = screen.with_file_name(format!("{}.mp4", random_name()?));
    let input = local(screen)?;
    let dest = local(&output)?;
    let paths = clips
        .iter()
        .map(|clip| local(&clip.path))
        .collect::<Result<Vec<_>>>()?;
    let parts: Vec<_> = clips
        .iter()
        .zip(&paths)
        .map(|(clip, path)| Part {
            camera: path.as_ptr(),
            seconds: clip.seconds,
        })
        .collect();
    let fps = clips.iter().map(|clip| clip.fps).max().unwrap_or(30);
    let Overlay { side, margin } = first.geometry;
    // SAFETY: the external call is synchronous. Every Part and C string lives
    // through the render. The native implementation borrows the paths only.
    let rendered = unsafe {
        stillcut_camera_render(
            input.as_ptr(),
            parts.as_ptr(),
            parts.len(),
            dest.as_ptr(),
            fps,
            side,
            margin,
        )
    };
    if !rendered || !fs::metadata(&output).is_ok_and(|m| m.len() > 128) {
        let _ = fs::remove_file(&output);
        anyhow::bail!("Couldn’t finish the camera overlay.");
    }
    Ok(output)
}

pub(super) fn finish(
    screen: PathBuf,
    clips: &[Clip],
    expected: usize,
) -> (PathBuf, Option<&'static str>) {
    if clips.len() == expected
        && let Ok(output) = composite(&screen, clips)
    {
        let _ = fs::remove_file(screen);
        return (output, None);
    }
    (screen, Some(REVIEW))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    struct Scratch(PathBuf);

    impl Scratch {
        fn new() -> Self {
            let path = std::env::temp_dir().join(random_name().unwrap());
            crate::files::private_dir(&path).unwrap();
            crate::files::private_dir(&path.join("work")).unwrap();
            Self(path)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn missing_camera_keeps_the_screen_local_and_removes_sidecars() {
        let temp = Scratch::new();
        let screen = temp.0.join("work/screen.mp4");
        let clips = [Clip::allocate(&screen, Overlay::new(640, 360).unwrap(), 30).unwrap()];
        let path = clips[0].path.clone();
        assert_ne!(path.parent(), screen.parent());
        fs::write(&screen, b"private screen only").unwrap();
        fs::write(&path, b"partial camera clip").unwrap();
        let (output, interrupted) = finish(screen.clone(), &clips, 2);
        assert_eq!(output, screen);
        assert_eq!(interrupted, Some(REVIEW));
        assert_eq!(fs::read(&screen).unwrap(), b"private screen only");
        drop(clips);
        assert!(!path.exists());
    }

    // Only lavfi-generated files, no camera discovery, capture, permissions,
    // microphone, display, webview or system clipboard.
    fn generated(path: &Path, image: &str, with_audio: bool) {
        let mut command = super::super::encode::program();
        command.args(["-nostdin", "-f", "lavfi", "-i", image]);
        if with_audio {
            command.args([
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=2",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=900:duration=2",
                "-map",
                "0:v",
                "-map",
                "1:a",
                "-map",
                "2:a",
                "-c:a",
                "aac",
            ]);
        }
        let status = command
            .args(["-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p"])
            .arg(path)
            .status()
            .unwrap();
        assert!(status.success());
    }

    fn rgb(path: &Path, time: &str) -> Vec<u8> {
        let frame = super::super::encode::program()
            .args(["-nostdin", "-ss", time, "-i"])
            .arg(path)
            .args([
                "-frames:v",
                "1",
                "-threads",
                "1",
                "-pix_fmt",
                "rgb24",
                "-f",
                "rawvideo",
                "-",
            ])
            .output()
            .unwrap();
        assert!(frame.status.success());
        assert_eq!(frame.stdout.len(), 640 * 360 * 3);
        frame.stdout
    }

    #[test]
    fn synthetic_mac_overlay_is_round_tracks_real_frames_and_keeps_both_audio_tracks() {
        if super::super::encode::program()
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
        let temp = Scratch::new();
        let screen = temp.0.join("work/screen.mp4");
        generated(&screen, "color=c=black:s=640x360:r=2:d=2", true);
        let geometry = Overlay::new(640, 360).unwrap();
        let clips = ["red", "blue"].map(|color| {
            let mut clip = Clip::allocate(&screen, geometry, 60).unwrap();
            generated(
                &clip.path,
                &format!("color=c={color}:s=320x240:r=15:d=1"),
                false,
            );
            clip.seconds = 1.;
            clip
        });
        // A camera much shorter than its screen track must fail closed.
        let mut short = Clip::allocate(&screen, geometry, 30).unwrap();
        fs::copy(&clips[0].path, &short.path).unwrap();
        short.align(&screen, 9.);
        let (fallback, notice) = finish(screen.clone(), &[short], 1);
        assert_eq!(fallback, screen);
        assert_eq!(notice, Some(REVIEW));
        let (out, notice) = finish(screen.clone(), &clips, 2);
        assert_eq!(notice, None, "A valid camera composite must succeed");
        assert_ne!(out, screen);
        assert!(!screen.exists());
        drop(clips);
        assert_eq!(fs::read_dir(temp.0.join("work")).unwrap().count(), 1);
        // The only surviving camera entry should be the interprocess lock.
        assert_eq!(fs::read_dir(temp.0.join("camera-v1")).unwrap().count(), 1);
        let probe = Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-count_frames",
                "-show_streams",
                "-show_format",
                "-of",
                "json",
            ])
            .arg(&out)
            .output()
            .unwrap();
        assert!(probe.status.success());
        let meta: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
        let streams = meta["streams"].as_array().unwrap();
        assert_eq!(
            streams.iter().filter(|s| s["codec_name"] == "aac").count(),
            2
        );
        let video = streams.iter().find(|s| s["codec_name"] == "h264").unwrap();
        let frames: usize = video["nb_read_frames"].as_str().unwrap().parse().unwrap();
        // 30 real camera frames plus up to four independent screen changes.
        assert!(
            (29..=34).contains(&frames),
            "Unexpected frame count {frames}"
        );
        let seconds: f64 = meta["format"]["duration"]
            .as_str()
            .unwrap()
            .parse()
            .unwrap();
        assert!((seconds - 2.).abs() < 0.1);
        let left = 640 - (geometry.side + geometry.margin) as usize;
        let top = 360 - (geometry.side + geometry.margin) as usize;
        let radius = geometry.side as usize / 2;
        for (time, color) in [("0.4", 0), ("1.5", 2)] {
            let data = rgb(&out, time);
            let pixel = |x, y| {
                let i = (640 * y + x) * 3;
                &data[i..i + 3]
            };
            assert!(
                pixel(left + radius, top + radius)[color] > 170,
                "Wrong color at {time}"
            );
            for (x, y) in [(left + 3, top + 3), (left + radius, 45), (20, 20)] {
                assert!(
                    pixel(x, y).iter().all(|n| *n < 65),
                    "Unexpected pixel at {x},{y}"
                );
            }
        }
    }
}
