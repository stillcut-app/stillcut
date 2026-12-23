//! Ephemeral read-only previews. A pin has no filesystem URL, project
//! reference, shared origin, application commands or plugin capability.
use crate::{Cmd, files, friendly};
use anyhow::{Context, Result, ensure};
use std::{
    borrow::Cow,
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{
    AppHandle, Builder, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent, Wry,
    http::{self, Method, Response, StatusCode},
    ipc::{Invoke, InvokeBody, Request},
    webview::{NewWindowResponse, PermissionResponse},
};
use url::Url;

const SCHEME: &str = "stillcut-pin";
const SINGLE: usize = 24 << 20;
const TOTAL: usize = 32 << 20;
const FULL: &str = "Close a pinned image before pinning another.";
const SMALLER: &str = "Pin a smaller PNG, up to 24 MiB and 24 megapixels.";
const CSP: &str = "default-src 'none'; script-src 'self' stillcut-pin:; style-src 'self' stillcut-pin:; img-src 'self' stillcut-pin:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

struct Snapshot {
    png: Arc<[u8]>,
    pixels: usize,
    slot: u8,
}

#[derive(Default)]
struct Pins(Mutex<HashMap<String, Snapshot>>);

impl Pins {
    fn reserve(&self, label: &str, png: &[u8], pixels: usize) -> Result<u8> {
        ensure!(pixels <= SINGLE && png.len() <= SINGLE, SMALLER);
        let mut files = self.0.lock().unwrap();
        ensure!(
            files.len() < 2
                && !files.contains_key(label)
                && files.values().map(|s| s.pixels).sum::<usize>() + pixels <= TOTAL
                && files.values().map(|s| s.png.len()).sum::<usize>() + png.len() <= TOTAL,
            FULL
        );
        let slot = u8::from(files.values().any(|s| s.slot == 0));
        files.insert(
            label.into(),
            Snapshot {
                png: Arc::from(png),
                pixels,
                slot,
            },
        );
        Ok(slot)
    }

    fn remove(&self, label: &str) {
        self.0.lock().unwrap().remove(label);
    }
}

// Wry translates custom schemes to an intercepted http://<scheme>.localhost
// origin in WebView2. Other backends use the native custom origin directly.
fn resource<'a>(label: &str, url: &'a Url) -> Option<&'a str> {
    let custom = url.scheme() == SCHEME && url.host_str() == Some("localhost");
    let windows =
        cfg!(windows) && url.scheme() == "http" && url.host_str() == Some("stillcut-pin.localhost");
    if !(custom || windows)
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let (nonce, name) = url.path().strip_prefix('/')?.split_once('/')?;
    if label.strip_prefix("pin-") != Some(nonce)
        || nonce.len() != 22
        || !nonce
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    {
        return None;
    }
    Some(name)
}

pub(crate) fn allowed(label: &str, url: &Url) -> bool {
    resource(label, url) == Some("pin.html")
}

type Bytes = Cow<'static, [u8]>;

fn response(pins: &Pins, label: &str, req: &http::Request<Vec<u8>>) -> Response<Bytes> {
    let asset = || -> Option<(&'static str, Bytes)> {
        if req.method() != Method::GET && req.method() != Method::HEAD {
            return None;
        }
        let url = Url::parse(&req.uri().to_string()).ok()?;
        let name = resource(label, &url)?;
        let image = pins.0.lock().ok()?.get(label)?.png.clone();
        let data = match name {
            "pin.html" => (
                "text/html; charset=utf-8",
                Bytes::Borrowed(include_bytes!("../../web/public/pin.html")),
            ),
            "pin.css" => (
                "text/css; charset=utf-8",
                Bytes::Borrowed(include_bytes!("../../web/public/pin.css")),
            ),
            "pin.js" => (
                "text/javascript; charset=utf-8",
                Bytes::Borrowed(include_bytes!("../../web/public/pin.js")),
            ),
            "image.png" => ("image/png", Bytes::Owned(image.to_vec())),
            _ => return None,
        };
        Some(data)
    };
    let (status, mime, body) = match asset() {
        Some((mime, data)) => (StatusCode::OK, mime, data),
        None => (StatusCode::NOT_FOUND, "text/plain", Bytes::Borrowed(&[])),
    };
    Response::builder()
        .status(status)
        .header("Content-Type", mime)
        .header("Content-Length", body.len())
        .header("Content-Security-Policy", CSP)
        .header("Permissions-Policy","camera=(), microphone=(), display-capture=(), geolocation=(), clipboard-read=(), clipboard-write=()")
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer")
        .body(if req.method() == Method::HEAD { Bytes::Borrowed(&[]) } else { body })
        .unwrap()
}

// Plugin capabilities already target only the main window. Tauri application
// commands have their own route, so guard that route for every command too.
pub(crate) fn main_only<F: Fn(Invoke<Wry>) -> bool>(handler: F) -> impl Fn(Invoke<Wry>) -> bool {
    move |invoke| {
        if invoke.message.webview_ref().label() == "main" {
            return handler(invoke);
        }
        invoke.resolver.reject("This preview is read-only.");
        true
    }
}

pub(crate) fn install(builder: Builder<Wry>) -> Builder<Wry> {
    builder
        .manage(Pins::default())
        .register_asynchronous_uri_scheme_protocol(SCHEME, |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            let label = ctx.webview_label().to_owned();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(response(&app.state::<Pins>(), &label, &request));
            });
        })
        .on_window_event(|window, event| {
            if !matches!(event, WindowEvent::Destroyed) {
                return;
            }
            let pins = window.state::<Pins>();
            if window.label() == "main" {
                // In particular, closing the last main Linux window should
                // exit the application even if a preview was still open.
                let pending = std::mem::take(&mut *pins.inner().0.lock().unwrap());
                for label in pending.keys() {
                    if let Some(preview) = window.get_webview_window(label) {
                        let _ = preview.destroy();
                    }
                }
            } else {
                pins.remove(window.label());
            }
        })
}

fn layout((width, height): (u32, u32), space: LogicalSize<f64>) -> (f64, f64) {
    let w = f64::from(width);
    let h = f64::from(height);
    let max_w = (space.width * 0.46).clamp(216., 680.);
    let max_h = (space.height * 0.62).clamp(128., 520.);
    let scale = (max_w / w).min(max_h / h).min(1.);
    ((w * scale).round().max(216.), (h * scale).round().max(128.))
}

// A global recording shortcut may race a slow PNG render. Avoid presenting a
// new floating reference over an in-progress screen recording.
fn can_present(app: &AppHandle) -> bool {
    !app.state::<crate::capture::Recorder>().active()
        && app.get_webview_window("main").is_some_and(|main| {
            main.is_visible().unwrap_or(false) && !main.is_minimized().unwrap_or(true)
        })
}

async fn open(app: &AppHandle, png: &[u8], show: bool) -> Result<WebviewWindow> {
    #[cfg(debug_assertions)]
    ensure!(
        show == app.try_state::<crate::smoke::Hidden>().is_none(),
        "Unexpected preview mode."
    );
    ensure!(png.len() <= SINGLE, SMALLER);
    ensure!(
        !show || can_present(app),
        "Open the editor to pin an image."
    );
    let size = files::check_png(png).context("Pin a rendered PNG image.")?;
    let pixels = size.0 as usize * size.1 as usize;
    let id = files::random_name()?;
    let label = format!("pin-{id}");
    let address = Url::parse(&format!("{SCHEME}://localhost/{id}/pin.html"))?;
    let pins = app.state::<Pins>();
    let slot = pins.reserve(&label, png, pixels)?;
    let result = launch(app, &label, address, size, slot, show).await;
    if result.is_err() {
        pins.remove(&label);
        if let Some(preview) = app.get_webview_window(&label) {
            let _ = preview.destroy();
        }
    }
    result
}

async fn launch(
    app: &AppHandle,
    label: &str,
    address: Url,
    size: (u32, u32),
    slot: u8,
    show: bool,
) -> Result<WebviewWindow> {
    let monitor = app
        .get_webview_window("main")
        .and_then(|main| main.current_monitor().ok().flatten());
    let space = monitor
        .as_ref()
        .map(|m| m.work_area().size.to_logical(m.scale_factor()))
        .unwrap_or_else(|| LogicalSize::new(1200., 800.));
    let (width, height) = layout(size, space);
    let page_label = label.to_owned();
    let (send, ready) = tokio::sync::oneshot::channel();
    let signal = Mutex::new(Some(send));
    let expected = format!("Stillcut pin {} × {}", size.0, size.1);
    // Construct hidden. Show only after this document's image has loaded
    // with the exact source dimensions. No preview-to-Rust IPC is needed.
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::CustomProtocol(address))
        .title("Pinned image · Stillcut")
        .decorations(true)
        .resizable(true)
        .always_on_top(true)
        .min_inner_size(180., 96.)
        .inner_size(width, height)
        .center()
        // WebKitGTK registers custom protocols once on the shared web
        // context. A second ephemeral context would miss those handlers.
        // Pins still have a distinct origin and no-store responses there.
        .incognito(!cfg!(target_os = "linux"))
        .focused(false)
        .visible(false)
        .skip_taskbar(!show)
        .devtools(false)
        .disable_drag_drop_handler()
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .on_navigation(move |url| allowed(&page_label, url))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .on_document_title_changed(move |_, title| {
            if (title == expected || title == "Pin unavailable")
                && let Some(sender) = signal.lock().unwrap().take()
            {
                let _ = sender.send(title == expected);
            }
        })
        .build()
        .context("Couldn’t open a pinned image.")?;
    let loaded = tokio::time::timeout(Duration::from_secs(10), ready).await;
    ensure!(
        matches!(loaded, Ok(Ok(true))),
        "The pinned image didn’t load. Try a smaller PNG."
    );
    if show {
        ensure!(can_present(app), "Return to the editor to pin an image.");
        if let Some(monitor) = monitor {
            let area = monitor.work_area();
            let extent = window.outer_size()?;
            let pad = ((24. + 36. * f64::from(slot)) * monitor.scale_factor()).round() as u32;
            let x = area.size.width.saturating_sub(extent.width + pad);
            let y = pad.min(area.size.height.saturating_sub(extent.height));
            let _ = window.set_position(PhysicalPosition::new(
                area.position.x + x as i32,
                area.position.y + y as i32,
            ));
        }
        window.show()?;
    }
    Ok(window)
}

#[tauri::command]
pub(crate) async fn pin_image(app: AppHandle, request: Request<'_>) -> Cmd<()> {
    let InvokeBody::Raw(png) = request.body() else {
        return Err("Pin a rendered PNG image.".into());
    };
    friendly(open(&app, png, true).await.map(|_| ()))
}

#[cfg(any(test, all(debug_assertions, target_os = "macos")))]
fn sample() -> Result<Vec<u8>> {
    use image::{ExtendedColorType, ImageEncoder, codecs::png::PngEncoder};
    let mut bytes = Vec::new();
    PngEncoder::new(&mut bytes).write_image(&[0x76; 24], 3, 2, ExtendedColorType::Rgba8)?;
    Ok(bytes)
}

#[cfg(all(debug_assertions, target_os = "macos"))]
pub(crate) async fn probe(app: &AppHandle) -> Result<()> {
    ensure!(app.try_state::<crate::smoke::Hidden>().is_some());
    let window = open(app, &sample()?, false).await?;
    let label = window.label().to_owned();
    let check = || -> Result<()> {
        ensure!(
            !window.is_visible()? && !window.is_focused()?,
            "Pin test window must remain hidden."
        );
        ensure!(
            window.is_decorated()?
                && window.is_closable()?
                && window.is_resizable()?
                && window.is_always_on_top()?,
            "Expected a normal resizable, always-on-top pin."
        );
        ensure!(allowed(&label, &window.url()?), "Unexpected pin address.");
        ensure!(
            app.state::<Pins>()
                .inner()
                .0
                .lock()
                .unwrap()
                .contains_key(&label)
        );
        Ok(())
    };
    let checked = check();
    window.destroy()?;
    checked?;
    tokio::time::timeout(Duration::from_secs(3), async {
        while app
            .state::<Pins>()
            .inner()
            .0
            .lock()
            .unwrap()
            .contains_key(&label)
        {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .context("Closing the pinned image did not release it.")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0123456789ABCDEFGHIJKL";
    const OTHER: &str = "pin-0000000000000000000000";

    fn url(file: &str) -> String {
        format!("{SCHEME}://localhost/{ID}/{file}")
    }

    #[test]
    fn only_a_pin_can_load_its_own_immutable_render() {
        let label = format!("pin-{ID}");
        let pins = Pins::default();
        let pixels = sample().unwrap();
        assert_eq!(files::check_png(&pixels).unwrap(), (3, 2));
        pins.reserve(&label, &pixels, 6).unwrap();
        pins.reserve(OTHER, b"other", 2).unwrap();
        let get = |owner: &str, file: &str| {
            let req = http::Request::get(url(file)).body(vec![]).unwrap();
            response(&pins, owner, &req)
        };
        let success = get(&label, "image.png");
        assert_eq!(success.status(), 200);
        assert_eq!(success.headers()["content-type"], "image/png");
        assert_eq!(success.headers()["cache-control"], "no-store");
        assert_eq!(success.body().as_ref(), pixels.as_slice());
        for item in ["pin.html", "pin.css", "pin.js"] {
            let result = get(&label, item);
            assert_eq!(result.status(), 200);
            assert!(
                result.headers()["content-security-policy"]
                    .to_str()
                    .unwrap()
                    .contains("default-src 'none'")
            );
        }
        for item in [
            "../image.png",
            "work/file.png",
            "source.png",
            "image.png?i=0",
            "index.html",
        ] {
            assert_eq!(get(&label, item).status(), 404);
        }
        assert_eq!(get("main", "image.png").status(), 404);
        assert_eq!(get(OTHER, "image.png").status(), 404);
        let post = http::Request::post(url("image.png")).body(vec![]).unwrap();
        assert_eq!(response(&pins, &label, &post).status(), 404);
        pins.remove(&label);
        assert_eq!(get(&label, "image.png").status(), 404);
    }

    #[test]
    fn restrict_navigation_to_the_exact_local_document() {
        let label = format!("pin-{ID}");
        let page = url("pin.html");
        assert!(allowed(&label, &page.parse().unwrap()));
        assert!(!allowed("main", &page.parse().unwrap()));
        for value in [
            page.replace("localhost", "localhost.example.org"),
            page.replace("localhost", "localhost:8080"),
            page.replace("localhost", "account@localhost"),
            page.replace(SCHEME, "tauri"),
            page.replace(SCHEME, "https"),
            url("image.png"),
            url("pin.js"),
            url("pin.html?next=1"),
            url("pin.html#fragment"),
        ] {
            assert!(!allowed(&label, &value.parse().unwrap()), "{value}");
        }
        let windows = format!("http://stillcut-pin.localhost/{ID}/pin.html");
        assert_eq!(allowed(&label, &windows.parse().unwrap()), cfg!(windows));
    }

    #[test]
    fn admission_bounds_total_decoded_memory_and_reuses_vacant_slot() {
        let pins = Pins::default();
        assert!(pins.reserve("too big", b"a", SINGLE + 1).is_err());
        assert_eq!(pins.reserve("a", b"a", SINGLE).unwrap(), 0);
        assert!(pins.reserve("b", b"b", TOTAL - SINGLE + 1).is_err());
        assert_eq!(pins.reserve("b", b"b", TOTAL - SINGLE).unwrap(), 1);
        assert!(pins.reserve("c", b"c", 1).is_err());
        pins.remove("a");
        assert_eq!(pins.reserve("c", b"c", 1).unwrap(), 0);
        assert!(pins.reserve("c", b"replace", 1).is_err());
        let space = LogicalSize::new(1920., 1080.);
        assert_eq!(layout((3840, 2160), space), (680., 383.));
        assert_eq!(layout((200, 8000), space), (216., 520.));
        assert_eq!(layout((1, 1), space), (216., 128.));
    }
}
