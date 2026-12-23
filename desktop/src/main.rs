#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod assistant;
mod capture;
mod client;
mod encoder;
mod files;
mod permissions;
mod pin;
mod read_text;
#[cfg(debug_assertions)]
mod smoke;
mod transcode;
mod ui;
mod updates;
mod wallpapers;
use tauri::{Manager, RunEvent, WindowEvent};

type Cmd<T> = Result<T, String>;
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
    let context = tauri::generate_context!();
    #[cfg(debug_assertions)]
    if smoke::requested(&context) {
        return smoke::run(context);
    }

    pin::install(tauri::Builder::default())
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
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
        )
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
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
        .manage(assistant::Assistant::default())
        .manage(updates::Updates::default())
        .manage(transcode::Mp4Job::default())
        .setup(|app| {
            encoder::init(app.handle());
            app.manage(files::Work::new(app.handle())?);
            app.manage(client::Server::new(app.handle())?);
            ui::install(app.handle())?;
            Ok(())
        })
        .invoke_handler(pin::main_only(tauri::generate_handler![
            pin::pin_image,
            ui::layout,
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
            wallpapers::system_wallpapers,
            wallpapers::system_wallpaper,
            client::server,
            client::connect,
            client::api,
            client::upload,
            client::download_project,
            client::cancel_upload,
            files::work_new,
            files::work_append,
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
            capture::start_recording,
            capture::pause_recording,
            capture::stop_recording,
            capture::discard_recording,
        ]))
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<capture::Recorder>().recording()
                    || ui::selecting(window.app_handle())
                {
                    api.prevent_close();
                    ui::action(window.app_handle(), "stop");
                } else if window.state::<capture::Recorder>().active() {
                    api.prevent_close();
                } else if ui::can_hide_to_tray(window.app_handle()) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(context)
        .expect("Stillcut could not start")
        .run(|app, event| match event {
            #[cfg(target_os = "macos")]
            RunEvent::Reopen {
                has_visible_windows,
                ..
            } if !has_visible_windows
                || (!app.state::<capture::Recorder>().active()
                    && app.get_webview_window("main").is_some_and(|window| {
                        !window.is_visible().unwrap_or(true)
                            || window.is_minimized().unwrap_or(false)
                    })) =>
            {
                // A visible pin should not prevent the Dock reopening the editor.
                ui::action(app, "show")
            }
            RunEvent::ExitRequested { api, .. } if app.state::<capture::Recorder>().active() => {
                api.prevent_exit();
                ui::action(app, "stop");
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
