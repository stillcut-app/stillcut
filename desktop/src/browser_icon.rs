//! Resolve one of eight browser icons locally. No arbitrary bundle or path
//! can be looked up through this command. User-added files stay on device.
use crate::{Cmd, local_page};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::path::Path;
use tauri::{Manager, WebviewWindow};

const BRANDS: [&str; 8] = [
    "brave", "tor", "helium", "chrome", "safari", "edge", "arc", "dia",
];
const MAX: usize = 512 * 1024;

fn from_folder(folder: &Path, brand: &str) -> Option<Vec<u8>> {
    if !BRANDS.contains(&brand) {
        return None;
    }
    load_icon(folder, brand)
}
fn load_icon(folder: &Path, brand: &str) -> Option<Vec<u8>> {
    if !folder.symlink_metadata().ok()?.is_dir() {
        return None;
    }
    let path = folder.join(format!("{brand}.png"));
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX as u64 {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    if bytes.len() > MAX || bytes.len() < 24 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return None;
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
    let height = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
    ((1..=1024).contains(&width) && (1..=1024).contains(&height)).then_some(bytes)
}

#[cfg(target_os = "macos")]
fn installed(brand: &str) -> Option<Vec<u8>> {
    unsafe extern "C" {
        fn stillcut_browser_icon(index: usize, out: *mut u8, capacity: usize) -> usize;
    }
    let index = BRANDS.iter().position(|&s| s == brand)?;
    let mut buffer = vec![0; 65536];
    // SAFETY: this is a synchronous, bounds-checked copy into the sole
    // mutable borrow. AppKit does not retain the pointer.
    let bytes = unsafe { stillcut_browser_icon(index, buffer.as_mut_ptr(), buffer.len()) };
    if bytes == 0 || bytes > buffer.len() {
        return None;
    }
    buffer.truncate(bytes);
    Some(buffer)
}

#[cfg(target_os = "linux")]
fn installed(brand: &str) -> Option<Vec<u8>> {
    let name = match brand {
        "brave" => "brave-browser",
        "tor" => "torbrowser",
        "helium" => "helium",
        "chrome" => "google-chrome",
        "edge" => "microsoft-edge",
        _ => return None,
    };
    for edge in [96, 128, 64, 256, 48] {
        let path = format!("/usr/share/icons/hicolor/{edge}x{edge}/apps");
        if let Some(icon) = load_icon(Path::new(&path), name) {
            return Some(icon);
        }
    }
    load_icon(Path::new("/usr/share/pixmaps"), name)
}

#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows::installed;

#[tauri::command]
pub(crate) async fn browser_icon(window: WebviewWindow, brand: String) -> Cmd<Option<String>> {
    if window.label() != "main"
        || !window.url().is_ok_and(|url| local_page(&url))
        || !BRANDS.contains(&brand.as_str())
    {
        return Err("Choose a browser from the frame picker.".into());
    }
    let path = window
        .path()
        .app_local_data_dir()
        .ok()
        .map(|p| p.join("browser-icons"));
    tauri::async_runtime::spawn_blocking(move || {
        path.as_deref()
            .and_then(|folder| from_folder(folder, &brand))
            .or_else(|| installed(&brand))
            .map(|bytes| format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
    })
    .await
    .map_err(|_| "Could not load the browser icon.".into())
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_approved_icons_can_be_selected() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../web/public/browsers");
        assert!(super::from_folder(&path, "helium").is_some());
        assert!(super::from_folder(&path, "../icon-192").is_none());
        assert!(super::from_folder(&path, "../browsers/helium").is_none());
        assert!(super::from_folder(&path, "").is_none());
    }
}
