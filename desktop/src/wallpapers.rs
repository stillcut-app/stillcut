//! Local desktop artwork and optional Apple packages listed by macOS itself.
//! The webview can select a catalogue ID, never a path or URL.
#[cfg(target_os = "macos")]
mod apple;

use crate::{Cmd, local_page};
use anyhow::{Result, ensure};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use image::{DynamicImage, ImageReader, codecs::jpeg::JpegEncoder};
use ring::digest::{SHA256, digest};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::OnceLock,
};
use tauri::WebviewWindow;
use tokio::sync::{AcquireError, Semaphore, SemaphorePermit};

const PREFIX: &str = "data:image/jpeg;base64,";
const MAX_URI: usize = 1_400_000;
const MAX_JPEG: usize = (MAX_URI - PREFIX.len()) / 4 * 3;
const MISSING: &str = "This system wallpaper is unavailable. Choose another background.";
const SYSTEM: &str = if cfg!(target_os = "macos") {
    "macOS"
} else if cfg!(windows) {
    "Windows"
} else {
    "Linux"
};

#[derive(Clone, Serialize)]
pub(crate) struct Wallpaper {
    id: String,
    title: String,
    system: &'static str,
    #[serde(rename = "downloadBytes", skip_serializing_if = "Option::is_none")]
    download_bytes: Option<u64>,
}

struct Entry {
    info: Wallpaper,
    path: PathBuf,
    size: u64,
    #[cfg(target_os = "macos")]
    package: Option<apple::Package>,
}

fn trusted_component(path: &Path) -> Option<fs::Metadata> {
    let meta = fs::symlink_metadata(path).ok()?;
    if meta.is_symlink() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // A theme directory writable by ordinary users is not a stock source.
        if meta.uid() != 0 || meta.mode() & 0o022 != 0 {
            return None;
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Reject NTFS junctions and other reparse points as well.
        if meta.file_attributes() & 0x400 != 0 {
            return None;
        }
    }
    Some(meta)
}

fn stock_file(path: &Path) -> Option<u64> {
    let meta = trusted_component(path)?;
    let limit = 64 << 20;
    #[cfg(target_os = "macos")]
    let limit = if path.starts_with(apple::STORE) {
        apple::MAX_PACKAGE
    } else {
        limit
    };
    if !meta.is_file() || !(1..=limit).contains(&meta.len()) {
        return None;
    }
    // Recheck the entire trust chain on use, including cached entries.
    for dir in path.ancestors().skip(1) {
        if !trusted_component(dir)?.is_dir() {
            return None;
        }
    }
    Some(meta.len())
}

#[cfg(windows)]
fn roots() -> Vec<(PathBuf, usize)> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt};
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetSystemWindowsDirectoryW(dir: *mut u16, count: u32) -> u32;
    }
    let mut buffer = [0u16; 512];
    // SAFETY: the OS writes at most the supplied number of UTF-16 code units.
    // Ask Windows directly instead of honoring a process environment override.
    let len =
        unsafe { GetSystemWindowsDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if len == 0 || len >= buffer.len() {
        return vec![];
    }
    let root = PathBuf::from(OsString::from_wide(&buffer[..len])).join("Web");
    vec![
        (root.join("Wallpaper"), 2),
        (root.join("4K").join("Wallpaper"), 2),
    ]
}

#[cfg(target_os = "macos")]
fn roots() -> Vec<(PathBuf, usize)> {
    let root = PathBuf::from(apple::PICTURES);
    vec![
        (root.clone(), 0),
        (root.join(".wallpapers"), 1),
        (PathBuf::from("/System/Library/Wallpapers/.default"), 0),
    ]
}

#[cfg(not(any(windows, target_os = "macos")))]
fn roots() -> Vec<(PathBuf, usize)> {
    vec![
        ("/usr/share/backgrounds".into(), 3),
        ("/usr/share/wallpapers".into(), 3),
        ("/usr/share/xfce4/backdrops".into(), 1),
    ]
}

fn title(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if !(matches!(ext.as_str(), "jpg" | "jpeg" | "png")
        || (cfg!(target_os = "macos") && matches!(ext.as_str(), "heic" | "heif")))
    {
        return None;
    }
    let stem = path.file_stem()?.to_str()?;
    if stem.starts_with('.') || stem.to_ascii_lowercase().contains("thumbnail") {
        return None;
    }
    let parent = path.parent()?;
    // The same KDE or Windows scene often ships in several resolutions.
    let name = if parent.ends_with("contents/images") {
        parent.parent()?.parent()?.file_name()?.to_str()?.to_owned()
    } else if let Some(number) = stem.split('_').next()?.strip_prefix("img")
        && !number.is_empty()
        && number.bytes().all(|c| c.is_ascii_digit())
    {
        let folder = parent.file_name()?.to_str()?;
        if number == "0" {
            folder.to_owned()
        } else {
            format!("{folder} {number}")
        }
    } else {
        stem.to_owned()
    };
    let name = name
        .replace(['_', '-'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    (!name.is_empty() && !name.chars().any(char::is_control)).then_some(name)
}

fn id_for(path: &Path) -> String {
    let hash = digest(&SHA256, path.as_os_str().as_encoded_bytes());
    URL_SAFE_NO_PAD.encode(&hash.as_ref()[..16])
}

fn collect(root: &Path, depth: usize, entries: &mut BTreeMap<String, Entry>) {
    if !root
        .ancestors()
        .all(|p| trusted_component(p).is_some_and(|m| m.is_dir()))
    {
        return;
    }
    let Ok(items) = fs::read_dir(root) else {
        return;
    };
    for item in items.flatten().take(512) {
        if entries.len() >= 128 {
            break;
        }
        let path = item.path();
        if item.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        if depth > 0 && item.file_type().is_ok_and(|t| t.is_dir()) {
            collect(&path, depth - 1, entries);
            continue;
        }
        let Some(title) = title(&path) else { continue };
        let Some(size) = stock_file(&path) else {
            continue;
        };
        let key = title.to_lowercase();
        if entries.get(&key).is_some_and(|e| e.size >= size) {
            continue;
        }
        let info = Wallpaper {
            id: id_for(&path),
            title,
            system: SYSTEM,
            download_bytes: None,
        };
        entries.insert(
            key,
            Entry {
                info,
                path,
                size,
                #[cfg(target_os = "macos")]
                package: None,
            },
        );
    }
}

fn catalogue() -> &'static [Entry] {
    static INSTALLED: OnceLock<Vec<Entry>> = OnceLock::new();
    INSTALLED.get_or_init(|| {
        let mut entries = BTreeMap::new();
        for (root, depth) in roots() {
            collect(&root, depth, &mut entries);
        }
        #[cfg(target_os = "macos")]
        apple::extend(&mut entries);
        let mut ordered: Vec<_> = entries.into_values().collect();
        ordered.sort_by_key(|entry| entry.info.download_bytes.is_some());
        ordered
    })
}

fn lookup(id: &str) -> Option<&'static Entry> {
    if id.len() != 22
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return None;
    }
    catalogue().iter().find(|entry| entry.info.id == id)
}

fn decode(path: &Path) -> Result<DynamicImage> {
    let mut reader = ImageReader::open(path)?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(12_288);
    limits.max_image_height = Some(12_288);
    limits.max_alloc = Some(192 << 20);
    reader.limits(limits);
    Ok(reader.decode()?)
}

fn fitted(mut image: DynamicImage, mut edge: u32, budget: usize) -> Result<Vec<u8>> {
    let mut quality = 88;
    loop {
        if image.width().max(image.height()) > edge {
            image = image.thumbnail(edge, edge);
        }
        let rgb = image.into_rgb8();
        let mut jpeg = Vec::new();
        JpegEncoder::new_with_quality(&mut jpeg, quality).encode_image(&rgb)?;
        if jpeg.len() <= budget {
            return Ok(jpeg);
        }
        // Reduce both axes proportionally for unusually detailed wallpapers.
        edge = rgb.width().max(rgb.height()) * 3 / 4;
        ensure!(edge >= 128, MISSING);
        image = DynamicImage::ImageRgb8(rgb);
        quality = 80;
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use std::{
        ffi::{CString, c_char},
        os::unix::{ffi::OsStrExt, fs::DirBuilderExt},
        process::{Command, Stdio},
    };

    unsafe extern "C" {
        fn StillcutWallpaper(
            path: *const c_char,
            edge: u32,
            out: *mut u8,
            capacity: usize,
        ) -> usize;
    }

    pub(super) fn image_io(source: &Path, edge: u32) -> Option<Vec<u8>> {
        let name = CString::new(source.as_os_str().as_bytes()).ok()?;
        let mut bytes = vec![0; if edge <= 208 { 256 << 10 } else { MAX_JPEG }];
        // SAFETY: name is NUL-terminated. Image I/O writes at most the given
        // capacity and retains neither pointer after this synchronous call.
        let count =
            unsafe { StillcutWallpaper(name.as_ptr(), edge, bytes.as_mut_ptr(), bytes.len()) };
        if count < 4 || count > bytes.len() || !bytes.starts_with(&[0xff, 0xd8, 0xff]) {
            return None;
        }
        bytes.truncate(count);
        Some(bytes)
    }

    struct Output(PathBuf);
    impl Drop for Output {
        fn drop(&mut self) {
            let _ = fs::remove_file(self.0.join("frame.jpg"));
            let _ = fs::remove_dir(&self.0);
        }
    }

    fn sidecar(path: &Path) -> Option<PathBuf> {
        let parent = path.parent()?;
        let candidate = if parent.ends_with("Desktop Pictures") {
            parent.join(".thumbnails").join(path.file_name()?)
        } else if path.starts_with(apple::STORE) {
            Path::new(apple::PICTURES)
                .join(".thumbnails")
                .join(path.file_name()?)
        } else {
            parent.join(format!("{} Thumbnail@2x.png", path.file_stem()?.to_str()?))
        };
        stock_file(&candidate)?;
        Some(candidate)
    }

    pub(super) fn render(path: &Path, edge: u32, thumbnail: bool) -> Result<Vec<u8>> {
        let preview = thumbnail.then(|| sidecar(path)).flatten();
        let source = preview.as_deref().unwrap_or(path);
        if let Some(jpeg) = image_io(source, edge) {
            return Ok(jpeg);
        }
        let tmp =
            std::env::temp_dir().join(format!("stillcut-art-{}", crate::files::random_name()?));
        fs::DirBuilder::new().mode(0o700).create(&tmp)?;
        let tmp = Output(tmp);
        let output = tmp.0.join("frame.jpg");
        let status = Command::new("/usr/bin/sips")
            .args([
                "-Z",
                &edge.to_string(),
                "-s",
                "format",
                "jpeg",
                "-s",
                "formatOptions",
                "87",
            ])
            .arg(source)
            .arg("--out")
            .arg(&output)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()?;
        ensure!(status.success(), MISSING);
        let bytes = fs::metadata(&output)?.len();
        ensure!((4..=32 << 20).contains(&bytes), MISSING);
        if bytes <= MAX_JPEG as u64 {
            let jpeg = fs::read(&output)?;
            ensure!(jpeg.starts_with(&[0xff, 0xd8, 0xff]), MISSING);
            return Ok(jpeg);
        }
        fitted(decode(&output)?, edge, MAX_JPEG)
    }
}

fn render(entry: &Entry, thumbnail: bool) -> Result<Vec<u8>> {
    // For download offers the only local path is a system thumbnail. Never
    // upscale that thumbnail to silently substitute for the original.
    ensure!(thumbnail || entry.info.download_bytes.is_none(), MISSING);
    ensure!(stock_file(&entry.path) == Some(entry.size), MISSING);
    let edge = if thumbnail { 208 } else { 2560 };
    #[cfg(target_os = "macos")]
    let bytes = mac::render(&entry.path, edge, thumbnail)?;
    #[cfg(not(target_os = "macos"))]
    let bytes = fitted(decode(&entry.path)?, edge, MAX_JPEG)?;
    Ok(bytes)
}

fn data_uri(bytes: &[u8]) -> Result<String> {
    let uri = format!("{PREFIX}{}", STANDARD.encode(bytes));
    ensure!(uri.len() <= MAX_URI, MISSING);
    Ok(uri)
}

fn listing() -> Vec<Wallpaper> {
    catalogue()
        .iter()
        .map(|entry| {
            let info = entry.info.clone();
            #[cfg(target_os = "macos")]
            let info = apple::availability(info);
            info
        })
        .collect()
}

fn trusted(window: &WebviewWindow) -> Cmd<()> {
    if window.label() != "main" || !window.url().is_ok_and(|url| local_page(&url)) {
        return Err("Open the Stillcut editor to use system backgrounds.".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn system_wallpapers(window: WebviewWindow) -> Cmd<Vec<Wallpaper>> {
    trusted(&window)?;
    tauri::async_runtime::spawn_blocking(listing)
        .await
        .map_err(|_| MISSING.into())
}

// Tokio semaphores serve requests in FIFO order. Only admit one batch of
// thumbnails to the decoder queue so a full-size selection can pass the rest.
// Both kinds still share the same memory and sips process limits.
struct RenderSlots {
    previews: Semaphore,
    decoders: Semaphore,
}

impl RenderSlots {
    const fn new(limit: usize) -> Self {
        Self {
            previews: Semaphore::const_new(limit),
            decoders: Semaphore::const_new(limit),
        }
    }

    async fn acquire(
        &self,
        thumbnail: bool,
    ) -> Result<(SemaphorePermit<'_>, Option<SemaphorePermit<'_>>), AcquireError> {
        let preview = if thumbnail {
            Some(self.previews.acquire().await?)
        } else {
            None
        };
        Ok((self.decoders.acquire().await?, preview))
    }
}

#[tauri::command]
pub(crate) async fn system_wallpaper(
    window: WebviewWindow,
    id: String,
    thumbnail: bool,
    download: Option<bool>,
) -> Cmd<String> {
    trusted(&window)?;
    let download = download.unwrap_or(false);
    #[cfg(all(debug_assertions, target_os = "macos"))]
    let download = download && tauri::Manager::try_state::<crate::smoke::Hidden>(&window).is_none();
    let bytes = requested(id, thumbnail, download).await?;
    data_uri(&bytes).map_err(|_| MISSING.into())
}

async fn requested(id: String, thumbnail: bool, download: bool) -> Cmd<Vec<u8>> {
    let entry = tauri::async_runtime::spawn_blocking(move || lookup(&id))
        .await
        .map_err(|_| MISSING)?
        .ok_or(MISSING)?;
    #[cfg(not(target_os = "macos"))]
    let _ = download;
    static SLOTS: RenderSlots = RenderSlots::new(if cfg!(target_os = "macos") { 2 } else { 1 });
    let slot = SLOTS.acquire(thumbnail).await.map_err(|_| MISSING)?;
    #[cfg(target_os = "macos")]
    if !thumbnail && let Some(package) = &entry.package {
        return apple::full(entry, package, download).await;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _slot = slot;
        render(entry, thumbnail)
    })
    .await
    .map_err(|_| MISSING)?
    .map_err(|_| MISSING.into())
}

// For this Mac's local website preview. No window, tray, device, model or
// server starts. No destination paths are accepted. Only download opts in.
#[cfg(all(debug_assertions, target_os = "macos"))]
pub(crate) fn preview_cli() {
    use std::io::Write;
    fn run() -> Cmd<()> {
        let args: Vec<_> = std::env::args_os().skip(2).collect();
        let mut output = std::io::stdout().lock();
        let [mode, id] = args.as_slice() else {
            if matches!(args.as_slice(), [mode] if mode == "list") {
                return serde_json::to_writer(&mut output, &listing()).map_err(|_| MISSING.into());
            }
            return Err("Use list, thumb ID, full ID, or download ID.".into());
        };
        if mode != "thumb" && mode != "full" && mode != "download" {
            return Err("Unknown wallpaper operation.".into());
        }
        let bytes = tauri::async_runtime::block_on(requested(
            id.to_str().ok_or(MISSING)?.to_owned(),
            mode == "thumb",
            mode == "download",
        ))?;
        output.write_all(&bytes).map_err(|_| MISSING.into())
    }
    if let Err(message) = run() {
        eprintln!("{message}");
        std::process::exit(1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn selection_precedes_waiting_previews_within_decoder_limit() {
        use futures_util::FutureExt;
        use std::pin::pin;

        let slots = RenderSlots::new(1);
        let running = slots.acquire(true).await.unwrap();
        let mut queued = pin!(slots.acquire(true));
        let mut selection = pin!(slots.acquire(false));
        assert!(queued.as_mut().now_or_never().is_none());
        assert!(selection.as_mut().now_or_never().is_none());

        drop(running);
        // Even when the older preview wakes first, the click gets the decoder.
        assert!(queued.as_mut().now_or_never().is_none());
        let selected = selection.now_or_never().unwrap().unwrap();
        assert!(queued.as_mut().now_or_never().is_none());
        drop(selected);
        assert!(matches!(queued.now_or_never(), Some(Ok(_))));
    }

    #[test]
    fn only_catalogue_ids_are_selectable() {
        for invalid in [
            "",
            "/tmp/file.png",
            "../picture.jpg",
            "file:///background",
            "aaaaaaaaaaaaaaaaaaaaaa",
        ] {
            assert!(lookup(invalid).is_none());
        }
        for item in catalogue() {
            let value = serde_json::to_value(&item.info).unwrap();
            assert_eq!(
                value.as_object().unwrap().len(),
                3 + usize::from(item.info.download_bytes.is_some())
            );
            assert_eq!(item.info.id.len(), 22);
            assert_eq!(lookup(&item.info.id).unwrap().path, item.path);
            assert!(stock_file(&item.path).is_some());
        }
    }

    #[test]
    fn titles_filter_download_placeholders_and_sidecars() {
        assert!(title(Path::new("/stock/Desktop.madesktop")).is_none());
        assert!(title(Path::new("/stock/Test Thumbnail@2x.png")).is_none());
        assert_eq!(
            title(Path::new("/stock/Light/contents/images/3840x2160.jpg")).unwrap(),
            "Light"
        );
        assert_eq!(
            title(Path::new("/stock/Windows/img0_3840x2160.jpg")).unwrap(),
            "Windows"
        );
    }

    #[test]
    fn fitted_jpeg_keeps_aspect_ratio_and_enforces_budget() {
        let src = image::RgbImage::from_fn(900, 600, |x, y| {
            image::Rgb([(x * y) as u8, x as u8, y as u8])
        });
        let bytes = fitted(DynamicImage::ImageRgb8(src), 768, 40_000).unwrap();
        assert!(bytes.len() <= 40_000);
        let decoded = image::load_from_memory(&bytes).unwrap();
        assert!(decoded.width() <= 768);
        assert!(decoded.width().abs_diff(decoded.height() * 3 / 2) <= 1);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn installed_picture_renders_without_distributing_it() {
        let Some(item) = catalogue()
            .iter()
            .find(|item| item.info.download_bytes.is_none())
        else {
            return;
        };
        assert!(mac::image_io(&item.path, 208).is_some());
        assert!(mac::image_io(&item.path, 4096).is_none());
        for (thumb, max) in [(true, 208), (false, 2560)] {
            let data = data_uri(&render(item, thumb).unwrap()).unwrap();
            assert!(data.len() <= MAX_URI);
            let jpeg = STANDARD.decode(data.strip_prefix(PREFIX).unwrap()).unwrap();
            let (w, h) = ImageReader::new(std::io::Cursor::new(jpeg))
                .with_guessed_format()
                .unwrap()
                .into_dimensions()
                .unwrap();
            assert!(w.max(h) <= max && w.min(h) > 0);
        }
    }
}
