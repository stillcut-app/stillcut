//! Permission checks never enumerate sources or create a capture session.
//! Only the explicit request command or a mic-enabled recording can prompt.
use crate::Cmd;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Screen,
    Microphone,
    Camera,
}

// Keep the full wire vocabulary on every platform, including hosts where the
// desktop can only report onUse.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Access {
    Granted,
    Unknown,
    Denied,
    Restricted,
    Prompt,
    #[default]
    OnUse,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub(crate) struct Report {
    pub screen: Access,
    pub microphone: Access,
    pub camera: Access,
}

#[cfg(any(target_os = "macos", test))]
fn screen_access(granted: bool, requested: bool) -> Access {
    match (granted, requested) {
        (true, _) => Access::Granted,
        (false, true) => Access::Denied,
        (false, false) => Access::Unknown,
    }
}

#[cfg(target_os = "macos")]
pub(crate) use mac::{authorize_microphone, screen_granted};

#[cfg(target_os = "macos")]
mod mac {
    use super::{Access, Kind, Report, screen_access};
    use anyhow::{Context, Result, ensure};
    use objc2::runtime::Bool;
    use objc2_av_foundation::{
        AVAuthorizationStatus, AVCaptureDevice, AVMediaType, AVMediaTypeAudio, AVMediaTypeVideo,
    };
    use std::{
        sync::{
            Mutex,
            atomic::{AtomicBool, Ordering},
            mpsc,
        },
        time::Duration,
    };

    // Both calls are part of CoreGraphics on the minimum supported macOS.
    // Neither requires a display identifier, image or capture stream.
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        #[link_name = "CGPreflightScreenCaptureAccess"]
        fn preflight() -> bool;
        #[link_name = "CGRequestScreenCaptureAccess"]
        fn request_screen() -> bool;
    }

    // A negative preflight alone cannot distinguish the first visit from a
    // denial. Keep only the attempt in memory and always recheck the OS.
    static SCREEN_REQUESTED: AtomicBool = AtomicBool::new(false);
    static REQUEST: Mutex<()> = Mutex::new(());

    pub(crate) fn screen_granted() -> bool {
        // Check the running bundle's identity without prompting or recording.
        unsafe { preflight() }
    }

    fn screen(ask: bool) -> Access {
        // SAFETY: the two no-argument functions use the current app identity.
        let mut granted = screen_granted();
        if ask && !granted && !SCREEN_REQUESTED.load(Ordering::Acquire) {
            granted = unsafe { request_screen() || preflight() };
            SCREEN_REQUESTED.store(true, Ordering::Release);
        }
        screen_access(granted, SCREEN_REQUESTED.load(Ordering::Acquire))
    }

    fn access(status: AVAuthorizationStatus) -> Access {
        match status {
            AVAuthorizationStatus::Authorized => Access::Granted,
            AVAuthorizationStatus::Denied => Access::Denied,
            AVAuthorizationStatus::Restricted => Access::Restricted,
            AVAuthorizationStatus::NotDetermined => Access::Prompt,
            _ => Access::Unknown,
        }
    }

    fn media(media_type: Option<&AVMediaType>, ask: bool) -> Result<Access> {
        let Some(media_type) = media_type else {
            return Ok(Access::Unknown);
        };
        // SAFETY: callers supply only the static audio and video constants
        // accepted by AVCaptureDevice. The callback owns a thread-safe sender.
        let current = unsafe { AVCaptureDevice::authorizationStatusForMediaType(media_type) };
        let status = access(current);
        if !ask || status != Access::Prompt {
            return Ok(status);
        }
        let (send, receive) = mpsc::channel();
        let handler = block2::RcBlock::new(move |allowed: Bool| {
            let _ = send.send(allowed.as_bool());
        });
        unsafe {
            AVCaptureDevice::requestAccessForMediaType_completionHandler(media_type, &handler);
        }
        let granted = receive.recv_timeout(Duration::from_secs(90)).context(
            "Permission request timed out. Check Privacy & Security in System Settings.",
        )?;
        if granted {
            Ok(Access::Granted)
        } else {
            let current = unsafe { AVCaptureDevice::authorizationStatusForMediaType(media_type) };
            Ok(if current == AVAuthorizationStatus::Restricted {
                Access::Restricted
            } else {
                Access::Denied
            })
        }
    }

    fn begin_request() -> Result<std::sync::MutexGuard<'static, ()>> {
        REQUEST
            .try_lock()
            .map_err(|_| anyhow::anyhow!("Finish the current permission request first."))
    }

    pub(crate) fn authorize_microphone() -> Result<()> {
        let _request = begin_request()?;
        let status = media(unsafe { AVMediaTypeAudio }, true)?;
        ensure!(
            status == Access::Granted,
            "Allow Stillcut in Privacy & Security → Microphone or turn off the microphone."
        );
        Ok(())
    }

    pub(super) fn report(request: Option<Kind>) -> Result<Report> {
        let _request = request.map(|_| begin_request()).transpose()?;
        Ok(Report {
            screen: screen(request == Some(Kind::Screen)),
            microphone: media(
                unsafe { AVMediaTypeAudio },
                request == Some(Kind::Microphone),
            )?,
            camera: media(unsafe { AVMediaTypeVideo }, request == Some(Kind::Camera))?,
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn maps_media_authorization_without_opening_a_device() {
            assert_eq!(access(AVAuthorizationStatus::NotDetermined), Access::Prompt);
            assert_eq!(access(AVAuthorizationStatus::Authorized), Access::Granted);
            assert_eq!(
                access(AVAuthorizationStatus::Restricted),
                Access::Restricted
            );
            assert_eq!(access(AVAuthorizationStatus::Denied), Access::Denied);
            assert_eq!(access(AVAuthorizationStatus(-1)), Access::Unknown);
        }
    }
}

async fn report(request: Option<Kind>) -> Cmd<Report> {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || crate::friendly(mac::report(request)))
            .await
            .map_err(|error| error.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = request;
        Ok(Report::default())
    }
}

#[tauri::command]
pub(crate) async fn permission_status() -> Cmd<Report> {
    report(None).await
}

#[tauri::command]
pub(crate) async fn request_permission(kind: Kind) -> Cmd<Report> {
    report(Some(kind)).await
}

fn settings_url(platform: &str, kind: Kind) -> Option<&'static str> {
    match (platform, kind) {
        ("macos", Kind::Screen) => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        }
        ("macos", Kind::Microphone) => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")
        }
        ("macos", Kind::Camera) => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Camera")
        }
        ("windows", Kind::Microphone) => Some("ms-settings:privacy-microphone"),
        ("windows", Kind::Camera) => Some("ms-settings:privacy-webcam"),
        // Windows screen capture uses GDI. Windows Graphics Capture's
        // permission switches do not govern that backend.
        _ => None,
    }
}

#[tauri::command]
pub(crate) async fn open_permission_settings(app: AppHandle, kind: Kind) -> Cmd<()> {
    let url = settings_url(std::env::consts::OS, kind)
        .ok_or("This permission is handled when you use the capture source.")?;
    app.opener().open_url(url, None::<String>).map_err(|_| {
        "Open the privacy panel in your system settings to check Stillcut’s access.".into()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preflight_does_not_infer_a_denial_on_first_launch() {
        assert_eq!(screen_access(false, false), Access::Unknown);
        assert_eq!(screen_access(false, true), Access::Denied);
        assert_eq!(screen_access(true, false), Access::Granted);
        assert_eq!(screen_access(true, true), Access::Granted);
    }

    #[test]
    fn status_contract_and_settings_allowlist() {
        assert_eq!(
            serde_json::to_value(Report::default()).unwrap(),
            serde_json::json!({"screen":"onUse","microphone":"onUse","camera":"onUse"})
        );
        for kind in [Kind::Screen, Kind::Camera, Kind::Microphone] {
            let mac = settings_url("macos", kind).unwrap();
            assert!(
                mac.starts_with("x-apple.systempreferences:com.apple.preference.security?Privacy_")
            );
            assert_eq!(settings_url("linux", kind), None);
        }
        assert_eq!(settings_url("windows", Kind::Screen), None);
        assert_eq!(
            settings_url("windows", Kind::Camera),
            Some("ms-settings:privacy-webcam")
        );
        assert_eq!(
            settings_url("windows", Kind::Microphone),
            Some("ms-settings:privacy-microphone")
        );
        assert!(serde_json::from_str::<Kind>(r#""ms-settings:privacy-webcam""#).is_err());
        assert!(serde_json::from_str::<Kind>(r#""screen?query""#).is_err());
    }
}
