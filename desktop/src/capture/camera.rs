//! An explicitly selected, video-only camera input. Enumerate metadata
//! on demand. No preview stream, device paths from IPC or stored preference.
use super::Camera;
use anyhow::{Context, Result, ensure};
use std::hash::{DefaultHasher, Hash, Hasher};
#[cfg(any(not(target_os = "macos"), test))]
use std::process::Command;
use tauri::{AppHandle, Manager};

pub(super) fn require_visible(app: &AppHandle) -> Result<()> {
    let win = app
        .get_webview_window("main")
        .context("Open the recorder.")?;
    ensure!(
        win.is_visible()? && !win.is_minimized()?,
        "Open the recorder and choose a camera for this recording."
    );
    Ok(())
}

pub(super) fn device_id(identity: impl Hash) -> String {
    let mut hasher = DefaultHasher::new();
    identity.hash(&mut hasher);
    format!("camera:{:016x}", hasher.finish())
}

#[cfg(any(windows, test))]
fn directshow(output: &str) -> Vec<Camera> {
    let mut devices = Vec::new();
    let mut lines = output.lines().peekable();
    while let Some(line) = lines.next() {
        let Some((_, name)) = line
            .trim_end()
            .strip_suffix("\" (video)")
            .and_then(|line| line.split_once('"'))
        else {
            continue;
        };
        // Never fall back to a friendly name. Two cameras can share one,
        // and after a pause it could refer to a different device.
        let Some(alias) = lines
            .peek()
            .and_then(|line| line.trim_end().split_once("Alternative name \""))
            .and_then(|(_, alias)| alias.strip_suffix('"'))
            .filter(|alias| {
                alias.starts_with("@device_") && !alias.contains([':', '\0', '\r', '\n'])
            })
        else {
            continue;
        };
        if !name.trim().is_empty() {
            devices.push(Camera {
                id: device_id(alias),
                name: name.into(),
                input: alias.into(),
            });
        }
    }
    devices
}

#[cfg(any(target_os = "linux", test))]
fn video_node(name: &str) -> bool {
    name.strip_prefix("video")
        .is_some_and(|n| !n.is_empty() && n.len() <= 5 && n.bytes().all(|b| b.is_ascii_digit()))
}

#[cfg(target_os = "linux")]
fn v4l2_device(node: &str) -> Option<Camera> {
    use std::{
        fs,
        os::unix::fs::{FileTypeExt, MetadataExt},
        path::Path,
    };
    if !video_node(node) {
        return None;
    }
    let sys = Path::new("/sys/class/video4linux")
        .join(node)
        .canonicalize()
        .ok()?;
    // The primary node of a USB camera normally carries video. Skip its
    // secondary metadata nodes. Don't open any capture device to probe it.
    if !sys.starts_with("/sys/devices") || fs::read_to_string(sys.join("index")).ok()?.trim() != "0"
    {
        return None;
    }
    let input = format!("/dev/{node}");
    let meta = fs::symlink_metadata(&input).ok()?;
    if !meta.file_type().is_char_device() {
        return None;
    }
    let name = fs::read_to_string(sys.join("name")).ok()?.trim().to_owned();
    if name.is_empty() {
        return None;
    }
    // A replacement camera can reuse /dev/video0. Pin its sysfs identity
    // and device inode, and check both again on every resume.
    Some(Camera {
        id: device_id((&sys, &name, meta.rdev(), meta.ino())),
        name,
        input,
    })
}

#[cfg(target_os = "linux")]
fn linux_devices() -> Result<Vec<Camera>> {
    let entries = match std::fs::read_dir("/sys/class/video4linux") {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
    };
    let mut devices: Vec<_> = entries
        .flatten()
        .filter_map(|entry| v4l2_device(entry.file_name().to_str()?))
        .collect();
    devices.sort_by(|a, b| a.input.cmp(&b.input));
    Ok(devices)
}

pub(super) async fn list() -> Result<Vec<Camera>> {
    #[cfg(target_os = "macos")]
    return tauri::async_runtime::spawn_blocking(super::mac_camera::list).await?;
    #[cfg(windows)]
    return Ok(directshow(&super::system::windows_inputs().await?));
    #[cfg(target_os = "linux")]
    return tauri::async_runtime::spawn_blocking(linux_devices).await?;
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    Ok(Vec::new())
}

fn selected(devices: Vec<Camera>, id: &str) -> Result<Camera> {
    let mut matches = devices.into_iter().filter(|camera| camera.id == id);
    let device = matches
        .next()
        .context("Camera unavailable. Choose a camera again.")?;
    ensure!(matches.next().is_none(), "Choose a different camera.");
    Ok(device)
}

pub(super) async fn resolve(id: &str) -> Result<Camera> {
    ensure!(
        id.starts_with("camera:") && id.len() == 23,
        "Choose a camera first."
    );
    selected(list().await?, id)
}

#[cfg(any(not(target_os = "macos"), test))]
pub(super) fn append_input(cmd: &mut Command, device: &Camera) -> Result<()> {
    // Limit decoder threads and never include the webcam's microphone.
    // FFmpeg 9 no longer accepts -thread_queue_size as an input option.
    cmd.args(["-threads:v", "1", "-an"]);
    #[cfg(target_os = "linux")]
    {
        let current = device.input.strip_prefix("/dev/").and_then(v4l2_device);
        ensure!(
            current.is_some_and(|d| d.id == device.id),
            "Camera disconnected. Choose it again."
        );
    }
    if cfg!(windows) {
        cmd.args(["-f", "dshow", "-i", &format!("video={}", device.input)]);
    } else {
        cmd.args(["-f", "v4l2", "-i", &device.input]);
    }
    Ok(())
}

#[derive(Clone, Copy, Debug)]
pub(super) struct Overlay {
    pub(super) side: u32,
    pub(super) margin: u32,
}

impl Overlay {
    pub(super) fn new(width: u32, height: u32) -> Result<Self> {
        let short = width.min(height);
        ensure!(short >= 64, "Choose a larger area for the camera overlay.");
        let side = ((short * 218 / 1000) & !1).clamp(12, 360);
        Ok(Self {
            side,
            margin: (side / 8).max(2) & !1,
        })
    }

    #[cfg(any(not(target_os = "macos"), test))]
    pub(super) fn graph(self, screen: &str, camera: u8) -> String {
        let Self { side, margin } = self;
        // Build the antialiased circle mask once. The webcam branch samples
        // at most one real frame per 1/30 s bucket. The screen stays the
        // timing master and either input ending terminates the composition.
        format!(
            "[0:v:0]setpts=PTS-STARTPTS,{screen},setsar=1,format=yuv420p[screen];\
             [{camera}:v:0]setpts=PTS-STARTPTS,select='isnan(prev_selected_t)+gt(floor(t*30),floor(prev_selected_t*30))',\
             crop='min(iw,ih)':'min(iw,ih)',scale={side}:{side}:flags=bilinear,setsar=1,format=yuva420p[face];\
             nullsrc=s={side}x{side}:r=1:d=1,format=gray,\
             geq=lum='clip(255*(W/2-hypot(X+0.5-W/2,Y+0.5-H/2)),0,255)'[mask];\
             [face][mask]alphamerge=shortest=0:repeatlast=1[round];\
             [screen][round]overlay=x=W-w-{margin}:y=H-h-{margin}:shortest=1:eof_action=endall[composite]"
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn camera_ids_are_specific_and_do_not_expose_locators() {
        let list = || {
            directshow(
                r#"[dshow] "USB webcam" (video)
[dshow]   Alternative name "@device_pnp_A"
[dshow] "USB webcam" (video)
[dshow]   Alternative name "@device_pnp_B"
[dshow] "Microphone" (audio)
[dshow]   Alternative name "@device_cm_C"
[dshow] "Bad alias" (video)
[dshow]   Alternative name "@device_pnp_D:audio=Mic"
[dshow] "No identifier" (video)"#,
            )
        };
        let devices = list();
        assert_eq!(devices.len(), 2);
        assert_ne!(devices[0].id, devices[1].id);
        let id = &devices[1].id;
        assert_eq!(id.len(), 23);
        assert_eq!(selected(list(), id).unwrap().input, "@device_pnp_B");
        assert!(selected(list(), "@device_pnp_B").is_err());
        assert!(selected(list(), "/dev/video0").is_err());
        let visible = serde_json::to_string(&devices).unwrap();
        assert!(!visible.contains("@device_"));
        assert!(!visible.contains("input"));
    }

    #[test]
    fn linux_sources_use_exact_numbered_camera_nodes() {
        for node in ["video0", "video12", "video205"] {
            assert!(video_node(node));
        }
        for node in ["video", "vbi0", "video0/../audio", "video-1", "/dev/video0"] {
            assert!(!video_node(node));
        }
    }

    #[test]
    fn camera_overlay_is_bounded_and_exits_with_either_input() {
        assert!(Overlay::new(1920, 40).is_err());
        let overlay = Overlay::new(2160, 3840).unwrap();
        assert_eq!(overlay.side, 360);
        let graph = overlay.graph("scale=1920:1080", 3);
        assert!(graph.contains("[3:v:0]"));
        assert!(graph.contains("shortest=1:eof_action=endall"));
        assert!(!graph.contains("fps="));
        assert!(!graph.contains("audio"));
    }
}
