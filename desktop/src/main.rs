#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod assistant;
mod browser_icon;
mod capture;
mod client;
mod encoder;
mod files;
mod permissions;
mod pin;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod playback;
mod read_text;
#[cfg(debug_assertions)]
mod smoke;
mod transcode;
mod ui;
mod updates;
mod wallpapers;
use tauri::{Manager, RunEvent, WindowEvent};

type Cmd<T> = Result<T, String>;

fn startup_error(error: tauri::Error) -> ! {
    eprintln!("Stillcut could not start: {error}");
    // Release executables on Windows have no console. A portable copy can
    // be opened even if the installer never checked the WebView2 runtime.
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW};
        use windows::core::w;
        let message = if tauri::webview_version().is_err() {
            w!(
                "Install or repair the Microsoft Edge WebView2 Evergreen Runtime, then reopen Stillcut. See Read me.txt next to Stillcut.exe for the download link."
            )
        } else {
            w!(
                "Stillcut couldn’t start. Try closing Stillcut from the tray and reopening it. If this keeps happening, reinstall Stillcut or extract the entire portable ZIP."
            )
        };
        // SAFETY: both messages are static, null-terminated UTF-16 strings.
        unsafe {
            let _ = MessageBoxW(None, message, w!("Stillcut"), MB_OK | MB_ICONERROR);
        }
    }
    std::process::exit(1)
}

fn friendly<T>(result: anyhow::Result<T>) -> Cmd<T> {
    result.map_err(|e| format!("{e:#}"))
}

fn local_page(url: &url::Url) -> bool {
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    (url.port().is_none()
        && matches!(
            (url.scheme(), url.host_str()),
            ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
        ))
        || (cfg!(debug_assertions) && url.origin().ascii_serialization() == "http://127.0.0.1:5135")
}

fn main() {
    #[cfg(all(debug_assertions, target_os = "macos"))]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--preview-wallpapers")) {
        return wallpapers::preview_cli();
    }
    let context = tauri::generate_context!();
    #[cfg(debug_assertions)]
    if smoke::requested(&context) {
        return smoke::run(context);
    }

    let builder = pin::install(tauri::Builder::default())
        .on_page_load(|_window, _page| {
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            if _window.label() == "main" && _page.event() == tauri::webview::PageLoadEvent::Started
            {
                playback::close_all();
            }
        })
        .plugin(tauri_plugin_single_instance::init(|app, _args, _| {
            // The Linux desktop action can finish a take without bringing
            // the controls into the last frames. Never start a capture from
            // command-line input. An ordinary launch still shows the controls.
            #[cfg(target_os = "linux")]
            if matches!(_args.as_slice(), [_, flag] if flag == "--stop-recording")
                && app
                    .try_state::<capture::Recorder>()
                    .is_some_and(|r| r.recording())
            {
                ui::action(app, "stop");
                return;
            }
            ui::action(app, "show")
        }))
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("local-content")
                .on_navigation(|view, url| {
                    if view.label() == "main" {
                        local_page(url)
                    } else {
                        pin::allowed(view.label(), url)
                    }
                })
                .build(),
        );
    // The global shortcut plugin uses X11 on Linux. An XWayland grab
    // cannot provide global shortcuts for native Wayland applications.
    let builder = if capture::wayland() {
        builder
    } else {
        builder.plugin(tauri_plugin_global_shortcut::Builder::new().build())
    };
    builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .manage(ui::Shell::default())
        .manage(capture::Recorder::default())
        .manage(capture::replay::Replay::default())
        .manage(assistant::Assistant::default())
        .manage(updates::Updates::default())
        .manage(transcode::Mp4Job::default())
        .setup(|app| {
            encoder::init(app.handle());
            app.manage(files::Work::new(app.handle())?);
            capture::replay::prepare(app.handle());
            app.manage(client::Server::new(app.handle())?);
            ui::install(app.handle())?;
            Ok(())
        })
        .invoke_handler(pin::main_only(tauri::generate_handler![
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            playback::open_video,
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            playback::close_video,
            pin::pin_image,
            ui::shortcuts::active_shortcuts,
            ui::shortcuts::set_shortcuts,
            ui::shortcuts::shortcut_capture,
            ui::layout,
            #[cfg(target_os = "macos")]
            ui::frame_ready,
            ui::closing::finish_close,
            encoder::encoder_status,
            encoder::encoder_check,
            encoder::encoder_choose,
            encoder::encoder_forget,
            encoder::encoder_install,
            encoder::encoder_cancel,
            transcode::make_mp4,
            transcode::cancel_mp4,
            updates::update_check,
            updates::update_install,
            read_text::read_text,
            assistant::assistant_status,
            assistant::assistant_connect,
            assistant::assistant_disconnect,
            assistant::assistant_cancel,
            assistant::assistant_manage_usage,
            assistant::assistant_plan,
            permissions::permission_status,
            permissions::request_permission,
            permissions::open_permission_settings,
            permissions::reveal_running_app,
            ui::reopen_for_access,
            wallpapers::system_wallpapers,
            browser_icon::browser_icon,
            wallpapers::system_wallpaper,
            client::server,
            client::connect,
            client::api,
            client::upload,
            client::download_project,
            client::cancel_upload,
            files::work_new,
            files::work_append,
            files::persist_png,
            files::persist_work,
            files::duplicate_work,
            files::work_remove,
            files::open_link,
            files::copy_link,
            files::copy_image,
            files::save_file,
            capture::capture_caps,
            capture::capture_cameras,
            capture::capture_mics,
            capture::capture_preview,
            capture::capture_sources,
            capture::screenshot,
            capture::camera_activity,
            capture::replay::replay_status,
            capture::replay::replay_start,
            capture::replay::replay_save,
            capture::replay::replay_stop,
            capture::replay::replay_inbox,
            capture::replay::replay_ack,
            capture::start_recording,
            capture::cancel_recording_start,
            capture::pause_recording,
            capture::stop_recording,
            capture::discard_recording,
        ]))
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                let recorder = window.state::<capture::Recorder>();
                if recorder.cancel_countdown() {
                    api.prevent_close();
                } else if recorder.recording() || ui::selecting(window.app_handle()) {
                    api.prevent_close();
                    ui::action(window.app_handle(), "stop");
                } else if window.state::<capture::Recorder>().active()
                    || ui::closing::defer(window.app_handle(), ui::closing::Intent::Close)
                {
                    api.prevent_close();
                } else if ui::can_hide_to_tray(window.app_handle()) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(context)
        .unwrap_or_else(|error| startup_error(error))
        .run(|app, event| match event {
            #[cfg(target_os = "macos")]
            RunEvent::Reopen {
                has_visible_windows,
                ..
            } if !has_visible_windows
                || app.get_webview_window("main").is_some_and(|window| {
                    !window.is_visible().unwrap_or(true) || window.is_minimized().unwrap_or(false)
                }) =>
            {
                // A visible pin should not prevent the Dock reopening the editor.
                ui::action(app, "show")
            }
            RunEvent::ExitRequested { api, .. } if app.state::<capture::Recorder>().active() => {
                api.prevent_exit();
                ui::action(app, "stop");
            }
            RunEvent::ExitRequested { api, .. } if capture::replay::stop(app, true) => {
                api.prevent_exit();
            }
            RunEvent::ExitRequested { api, .. }
                if ui::closing::defer(app, ui::closing::Intent::Quit) =>
            {
                api.prevent_exit();
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    #[test]
    fn webview_is_local_only() {
        for value in ["tauri://localhost/", "http://tauri.localhost/app"] {
            assert!(super::local_page(&value.parse().unwrap()));
        }
        for value in [
            "https://example.org",
            "https://tauri.localhost.attacker.invalid",
            "http://tauri.localhost:9001/",
            "tauri://example.org@localhost/",
            "file:///tmp/other.html",
        ] {
            assert!(!super::local_page(&value.parse().unwrap()));
        }
    }
}
