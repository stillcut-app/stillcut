//! Debug-only launcher for desktop/tests. The embedded identity, runtime
//! identity, window flags and loopback origin must all agree before a
//! webview can exist. No live capture, clipboard or update commands are installed.
use crate::{
    Cmd, capture, client, files, local_page,
    permissions::{Access, Kind, Report},
    pin, ui,
};
use std::sync::Mutex;
use tauri::{AppHandle, Context, Emitter, Manager, State, Wry};

const PREFIX: &str = "app.stillcut.bridge";
const ID: Option<&str> = option_env!("STILLCUT_SMOKE_ID");

pub(crate) struct Hidden;

// WebView2 can complete a failed navigation on about:blank. Only the
// isolated fixture logs these status codes. Never log page content.
#[cfg(windows)]
fn observe_navigation(view: &tauri::WebviewWindow) -> tauri::Result<()> {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_ERROR_STATUS,
        NavigationCompletedEventHandler,
    };
    view.with_webview(|native| unsafe {
        let browser = native.controller().CoreWebView2().expect("WebView2");
        let mut token = 0;
        browser
            .add_NavigationCompleted(
                &NavigationCompletedEventHandler::create(Box::new(|_, args| {
                    if let Some(args) = args {
                        let mut ok = windows::core::BOOL::default();
                        let mut status = COREWEBVIEW2_WEB_ERROR_STATUS(0);
                        args.IsSuccess(&mut ok)?;
                        args.WebErrorStatus(&mut status)?;
                        eprintln!(
                            "WebView2 navigation successful={} status={}",
                            ok.as_bool(),
                            status.0
                        );
                    }
                    Ok(())
                })),
                &mut token,
            )
            .expect("WebView2 status observer");
    })
}

// WebKitGTK allocates a zero-sized page until a window is mapped. Only
// the dedicated, disposable CI desktop may display this temporary fixture.
// The same isolated identity and command allowlist apply in both modes.
fn virtual_display() -> bool {
    let variable = |key| std::env::var(key).unwrap_or_default();
    let host = variable("STILLCUT_SMOKE_DISPLAY");
    variable("RUNNER_ENVIRONMENT") == "github-hosted"
        && variable("GITHUB_ACTIONS") == "true"
        && ((cfg!(target_os = "linux")
            && host
                .strip_prefix(':')
                .is_some_and(|v| v.parse::<u16>().is_ok())
            && host == variable("DISPLAY"))
            || (cfg!(windows) && host == "webview2"))
}

// These two handlers replace the permission APIs only in the isolated
// fixture. The settings launcher and all device commands stay unregistered.
struct SimulatedPermissions(Mutex<Report>);

impl Default for SimulatedPermissions {
    fn default() -> Self {
        Self(Mutex::new(Report {
            screen: Access::Unknown,
            microphone: Access::Prompt,
            camera: Access::Prompt,
        }))
    }
}

impl SimulatedPermissions {
    fn read(&self, grant: Option<Kind>) -> Report {
        let mut report = self.0.lock().unwrap();
        match grant {
            Some(Kind::Screen) => report.screen = Access::Granted,
            Some(Kind::Microphone) => report.microphone = Access::Granted,
            Some(Kind::Camera) => report.camera = Access::Granted,
            None => {}
        }
        *report
    }
}

#[tauri::command(rename = "permission_status")]
fn simulated_status(access: State<'_, SimulatedPermissions>) -> Report {
    access.read(None)
}

#[tauri::command(rename = "update_check")]
fn simulated_release() -> serde_json::Value {
    serde_json::json!({"current":env!("CARGO_PKG_VERSION"),"version":"1.0.1"})
}

#[tauri::command(rename = "request_permission")]
fn simulated_request(access: State<'_, SimulatedPermissions>, kind: Kind) -> Report {
    access.read(Some(kind))
}

pub(crate) fn requested(context: &Context<Wry>) -> bool {
    ID.is_some()
        || context.config().identifier.starts_with(PREFIX)
        || std::env::var_os("STILLCUT_SMOKE_ID").is_some()
}

fn isolated_id(id: &str) -> bool {
    id.strip_prefix(PREFIX)
        .is_some_and(|nonce| nonce.len() == 24 && nonce.bytes().all(|b| b.is_ascii_hexdigit()))
}

#[tauri::command]
fn smoke_status(app: AppHandle) -> Cmd<[u32; 2]> {
    let win = app
        .get_webview_window("main")
        .ok_or("Missing smoke window.")?;
    if ui::has_tray(&app)
        || (!virtual_display()
            && (win.is_visible().unwrap_or(true) || win.is_focused().unwrap_or(true)))
    {
        return Err("The test window must remain hidden without a tray.".into());
    }
    let scale = win.scale_factor().map_err(|e| e.to_string())?;
    let size = win
        .inner_size()
        .map_err(|e| e.to_string())?
        .to_logical::<u32>(scale);
    Ok([size.width, size.height])
}

#[tauri::command]
fn smoke_library_action(app: AppHandle) -> Cmd<()> {
    smoke_status(app.clone())?;
    app.emit("stillcut-action", "library")
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn smoke_titlebar(app: AppHandle, probes: Vec<[f64; 2]>) -> Cmd<serde_json::Value> {
    smoke_status(app.clone())?;
    if probes.len() > 48 || !probes.iter().flatten().all(|v| v.is_finite()) {
        return Err("Invalid header geometry.".into());
    }
    #[cfg(target_os = "macos")]
    {
        let (send, receive) = tokio::sync::oneshot::channel();
        let host = app.clone();
        app.run_on_main_thread(move || {
            let _ = send.send(ui::titlebar::inspect(&host, &probes));
        })
        .map_err(|e| e.to_string())?;
        receive
            .await
            .map_err(|_| "AppKit test ended.")?
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    Ok(serde_json::Value::Null)
}

#[tauri::command]
async fn smoke_pin(app: AppHandle) -> Cmd<()> {
    smoke_status(app.clone())?;
    #[cfg(target_os = "macos")]
    crate::friendly(pin::probe(&app).await)?;
    smoke_status(app)?;
    Ok(())
}

pub(crate) fn run(context: Context<Wry>) {
    let config = context.config();
    let id = config.identifier.as_str();
    assert!(
        isolated_id(id)
            && Some(id) == ID
            && std::env::var("STILLCUT_SMOKE_ID").as_deref() == Ok(id),
        "Refusing to start a test in a production profile."
    );
    assert!(
        matches!(config.app.windows.as_slice(), [win] if win.label == "main" && !win.visible && !win.focus && win.incognito && win.skip_taskbar)
    );
    let origin = option_env!("STILLCUT_DESKTOP_ORIGIN").unwrap_or_default();
    assert!(
        origin
            .strip_prefix("http://127.0.0.1:")
            .is_some_and(|p| p.parse::<u16>().is_ok_and(|n| n > 0))
    );
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(false);
    let app = pin::install(builder)
        .plugin(
            tauri::plugin::Builder::<Wry>::new("test-local-content")
                .on_navigation(|view, url| {
                    let allowed = if view.label() == "main" {
                        local_page(url) && url.host_str() != Some("127.0.0.1")
                    } else {
                        pin::allowed(view.label(), url)
                    };
                    eprintln!(
                        "Test navigation {} {} {:?} (allowed={allowed})",
                        view.label(),
                        url.scheme(),
                        url.host_str()
                    );
                    allowed
                })
                .build(),
        )
        .on_page_load(|view, payload| {
            eprintln!(
                "Loaded test window {} {:?} ({})",
                view.label(),
                payload.event(),
                payload.url().scheme()
            );
        })
        .manage(Hidden)
        .manage(SimulatedPermissions::default())
        .manage(ui::Shell::default())
        .manage(capture::Recorder::default())
        .setup(move |app| {
            let client = client::Server::new(app.handle())?;
            assert_eq!(client.current(), origin);
            app.manage(client);
            app.manage(files::Work::new(app.handle())?);
            // Install only the same AppKit layout observer as the production
            // editor. The actual tray, shortcuts and capture stay disabled.
            #[cfg(target_os = "macos")]
            ui::titlebar::install(app.handle())?;
            if virtual_display() {
                eprintln!("Using the disposable GitHub runner's test desktop");
                let window = app.get_webview_window("main").expect("main test webview");
                #[cfg(windows)]
                observe_navigation(&window)?;
                window.show()?;
            }
            Ok(())
        })
        .invoke_handler(pin::main_only(tauri::generate_handler![
            smoke_status,
            smoke_library_action,
            smoke_titlebar,
            smoke_pin,
            simulated_status,
            simulated_request,
            simulated_release,
            crate::wallpapers::system_wallpapers,
            crate::wallpapers::system_wallpaper,
            crate::read_text::read_text,
            ui::layout,
            client::server,
            client::api,
            client::upload,
            client::download_project,
            client::cancel_upload,
            files::work_new,
            files::work_append,
            files::persist_work,
            files::duplicate_work,
            files::work_remove,
            capture::capture_caps,
            capture::camera_activity,
        ]))
        .build(context)
        .expect("Hidden test webview could not start.");
    #[cfg(target_os = "macos")]
    let app = {
        let mut app = app;
        app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
        app
    };
    app.run(|_, _| {});
}

#[cfg(test)]
mod tests {
    #[test]
    fn simulated_access_is_per_kind_and_per_launch() {
        use super::{Access, Kind, SimulatedPermissions};
        let mock = SimulatedPermissions::default();
        let initial = mock.read(None);
        assert_eq!(initial.screen, Access::Unknown);
        let screen = mock.read(Some(Kind::Screen));
        assert_eq!(screen.screen, Access::Granted);
        assert_eq!(screen.camera, Access::Prompt);
        assert_eq!(screen.microphone, Access::Prompt);
        assert_eq!(mock.read(None), screen);
        let microphone = mock.read(Some(Kind::Microphone));
        assert_eq!(microphone.screen, Access::Granted);
        assert_eq!(microphone.microphone, Access::Granted);
        assert_eq!(microphone.camera, Access::Prompt);
        assert_eq!(SimulatedPermissions::default().read(None), initial);
    }

    #[test]
    fn rejects_normal_or_unscoped_profiles() {
        assert!(super::isolated_id(
            "app.stillcut.bridge0123456789abcdef01234567"
        ));
        for id in [
            "app.stillcut.desktop",
            "app.stillcut.bridge",
            "app.stillcut.bridge../desktop",
            "app.stillcut.bridge0123456789abcdef0123456!",
        ] {
            assert!(!super::isolated_id(id));
        }
    }
}
