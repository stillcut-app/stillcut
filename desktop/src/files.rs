use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as BASE64};
use tauri::{
    AppHandle, Manager, State,
    ipc::{InvokeBody, Request},
};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::{Cmd, friendly};

pub(crate) const MAX_CHUNK: usize = 4 << 20;
const MAX_STAGED: u64 = 4u64 << 30;
const MAX_SUBTITLES: u64 = 8 << 20;
const EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "avif", "gif", "webm", "mp4", "m4v", "mov", "bin", "heic",
    "heif", "srt",
];
const WEEK: Duration = Duration::from_secs(7 * 24 * 60 * 60);

pub(crate) fn random_name() -> Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes)
        .map_err(|_| anyhow::anyhow!("Could not allocate a private file name."))?;
    Ok(BASE64.encode(bytes))
}

pub(crate) fn private_dir(path: &Path) -> Result<()> {
    fs::create_dir_all(path)?;
    ensure!(
        fs::symlink_metadata(path)?.is_dir(),
        "Use a private app directory."
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

pub(crate) fn private_file(path: &Path) -> io::Result<File> {
    let mut opts = OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.create_new(true).write(true).open(path)
}

pub(crate) fn remove_if_present(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

// Raw camera video must never be readable by the asset protocol, editable
// as a project, or eligible for an upload. Each live segment keeps a shared
// lock through pause and final rendering, even across app instances.
#[cfg(target_os = "macos")]
pub(crate) fn camera_file(work: &Path) -> Result<(PathBuf, File)> {
    let dir = work.with_file_name("camera-v1");
    private_dir(&dir)?;
    let lock = dir.join(".usage");
    match private_file(&lock) {
        Ok(_) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e.into()),
    }
    ensure!(
        fs::symlink_metadata(&lock)?.is_file(),
        "Invalid camera cache."
    );
    let guard = File::open(lock)?;
    guard
        .try_lock_shared()
        .context("Camera cache is busy. Try again.")?;
    Ok((dir.join(format!("{}.mov", random_name()?)), guard))
}

#[cfg(target_os = "macos")]
fn purge_camera(work: &Path) {
    let dir = work.with_file_name("camera-v1");
    let lock = dir.join(".usage");
    if !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir())
        || !fs::symlink_metadata(&lock).is_ok_and(|m| m.is_file())
    {
        return;
    }
    let Ok(guard) = OpenOptions::new().read(true).write(true).open(lock) else {
        return;
    };
    if guard.try_lock().is_err() {
        return;
    }
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            if entry
                .file_name()
                .to_str()
                .is_some_and(|s| valid_name(s) && s.ends_with(".mov"))
                && entry.file_type().is_ok_and(|ty| ty.is_file())
            {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}

#[cfg(target_os = "macos")]
struct ScreenPng {
    path: PathBuf,
    meta: fs::Metadata,
}

#[cfg(target_os = "macos")]
impl ScreenPng {
    fn unchanged(&self, meta: &fs::Metadata) -> bool {
        use std::os::unix::fs::MetadataExt;
        meta.is_file()
            && self.meta.dev() == meta.dev()
            && self.meta.ino() == meta.ino()
            && self.meta.len() == meta.len()
            && self.meta.ctime() == meta.ctime()
            && self.meta.ctime_nsec() == meta.ctime_nsec()
    }
}

#[derive(Clone)]
pub(crate) struct Work(
    pub(crate) PathBuf,
    PathBuf,
    #[cfg(target_os = "macos")] std::sync::Arc<std::sync::Mutex<Option<ScreenPng>>>,
);

impl Work {
    pub fn new(app: &AppHandle) -> Result<Self> {
        let path = app.path().app_cache_dir()?.join("work");
        private_dir(&path)?;
        let projects = app.path().app_local_data_dir()?.join("projects");
        private_dir(&projects)?;
        let work = Self::from_dirs(path, projects);
        private_dir(&work.subtitles())?;
        work.purge_old();
        Ok(work)
    }

    fn from_dirs(cache: PathBuf, projects: PathBuf) -> Self {
        Self(
            cache,
            projects,
            #[cfg(target_os = "macos")]
            Default::default(),
        )
    }

    // Only the native capture command, after writing a pixels-only PNG,
    // can mark this one file for direct paste. Never retain screen bytes.
    #[cfg(target_os = "macos")]
    pub(crate) fn remember_screen_png(&self, path: &Path) {
        let meta = fs::symlink_metadata(path).ok().filter(|m| {
            path.parent() == Some(&self.0) && m.is_file() && m.len() <= MAX_INLINE_PNG as u64
        });
        if let Ok(mut slot) = self.2.lock() {
            *slot = meta.map(|meta| ScreenPng {
                path: path.into(),
                meta,
            });
        }
    }

    #[cfg(target_os = "macos")]
    fn take_screen_png(&self, path: &Path) -> Option<Vec<u8>> {
        let saved = self.2.lock().ok()?.take_if(|s| s.path == path)?;
        let mut file = File::open(path).ok()?;
        if !saved.unchanged(&file.metadata().ok()?) {
            return None;
        }
        let mut png = vec![0; saved.meta.len() as usize];
        file.read_exact(&mut png).ok()?;
        if !saved.unchanged(&file.metadata().ok()?) || !pixels_only_png(&png) {
            return None;
        }
        Some(png)
    }

    // Text exports never enter the asset protocol's work or projects scope.
    fn subtitles(&self) -> PathBuf {
        self.0.with_file_name("subtitles")
    }

    fn purge_old(&self) {
        #[cfg(target_os = "macos")]
        purge_camera(&self.0);
        // Subtitle exports are never drafts. Clean up after a crash, too.
        if let Ok(entries) = fs::read_dir(self.subtitles()) {
            for entry in entries.flatten() {
                if entry
                    .file_name()
                    .to_str()
                    .is_some_and(|s| valid_name(s) && s.ends_with(".srt"))
                    && entry.file_type().is_ok_and(|t| t.is_file())
                {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
        let Ok(entries) = fs::read_dir(&self.0) else {
            return;
        };
        let now = SystemTime::now();
        for entry in entries.flatten() {
            if !entry.file_name().to_str().is_some_and(valid_name) {
                continue;
            }
            if let Ok(meta) = fs::symlink_metadata(entry.path())
                && meta.is_file()
                && let Ok(modified) = meta.modified()
                && now.duration_since(modified).is_ok_and(|age| age > WEEK)
            {
                let _ = fs::remove_file(entry.path());
            }
        }
    }

    pub fn allocate(&self, ext: &str) -> Result<PathBuf> {
        let ext = ext.trim_start_matches('.').to_ascii_lowercase();
        ensure!(EXTS.contains(&ext.as_str()), "Unsupported media extension.");
        let name = format!("{}.{}", random_name()?, ext);
        Ok(self.staging_path(&name))
    }

    fn staging_path(&self, name: &str) -> PathBuf {
        if name.ends_with(".srt") {
            self.subtitles().join(name)
        } else {
            self.0.join(name)
        }
    }

    fn existing(&self, path: &Path) -> Result<Option<PathBuf>> {
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|n| valid_name(n))
            .context("Use a Stillcut work file.")?;
        let expected = if path.parent() == Some(&self.1) && !name.ends_with(".srt") {
            self.1.join(name)
        } else {
            self.staging_path(name)
        };
        ensure!(
            expected == path,
            "That file is outside Stillcut’s private folder."
        );
        // Validate the name and parent first, even when removing a file that
        // has already gone away. A dangling symlink is still a symlink.
        let meta = match fs::symlink_metadata(&expected) {
            Ok(meta) => meta,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        };
        ensure!(meta.is_file(), "Select a regular capture file.");
        Ok(Some(expected))
    }

    pub fn checked(&self, path: &Path) -> Result<PathBuf> {
        self.existing(path)?
            .context("This capture is no longer available.")
    }

    pub fn checked_media(&self, path: &Path) -> Result<PathBuf> {
        let path = self.checked(path)?;
        ensure!(
            path.extension().is_none_or(|v| v != "srt"),
            "Subtitles can only be saved locally."
        );
        Ok(path)
    }

    fn remove(&self, path: &Path) -> Result<()> {
        if let Some(file) = self.existing(path)? {
            remove_if_present(&file)?;
        }
        Ok(())
    }

    fn duplicate(&self, path: &Path) -> Result<PathBuf> {
        let source = self.checked_media(path)?;
        let ext = source
            .extension()
            .and_then(|s| s.to_str())
            .context("Invalid source extension.")?;
        // A temporary recording can be open in the player while its first
        // edit is saved. Moving it here would invalidate playback and upload.
        let recording = source.parent() == Some(&self.0) && ext == "mp4";
        ensure!(
            recording || source.parent() == Some(&self.1),
            "Duplicate a saved original or a temporary recording."
        );
        let destination = self.1.join(format!("{}.{}", random_name()?, ext));
        // Only pinned originals are immutable. Appends always go to work/.
        // Each project owns one name, so either can be deleted independently.
        if recording || fs::hard_link(&source, &destination).is_err() {
            copy_original(&source, &destination)?;
        }
        Ok(destination)
    }

    fn append(&self, name: &str, bytes: &[u8]) -> Result<()> {
        ensure!(valid_name(name), "Invalid work file.");
        ensure!(
            (1..=MAX_CHUNK).contains(&bytes.len()),
            "A chunk must be between 1 byte and 4 MiB."
        );
        let path = self.checked(&self.staging_path(name))?;
        let mut f = OpenOptions::new().append(true).open(path)?;
        let length = f.metadata()?.len().saturating_add(bytes.len() as u64);
        if name.ends_with(".srt") {
            ensure!(
                length <= MAX_SUBTITLES && !bytes.contains(&0),
                "Use UTF-8 subtitle text up to 8 MiB."
            );
        }
        ensure!(length <= MAX_STAGED, "This file is larger than 4 GiB.");
        f.write_all(bytes)?;
        Ok(())
    }
}

// Filesystems such as exFAT cannot create hard links. Create the fallback
// exclusively and clean up only a partial file owned by this operation.
fn copy_original(source: &Path, destination: &Path) -> Result<()> {
    let mut input = File::open(source)?;
    let length = input.metadata()?.len();
    let mut output = private_file(destination)?;
    let result = (|| -> Result<()> {
        ensure!(
            io::copy(&mut input, &mut output)? == length,
            "The project copy is incomplete."
        );
        output.flush()?;
        Ok(())
    })();
    drop(output);
    if result.is_err() {
        let _ = remove_if_present(destination);
    }
    result
}

fn valid_name(s: &str) -> bool {
    s.split_once('.').is_some_and(|(stem, ext)| {
        stem.len() == 22
            && stem
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
            && EXTS.contains(&ext)
    })
}

#[tauri::command]
pub(crate) fn work_new(work: State<'_, Work>, extension: String) -> Cmd<PathBuf> {
    friendly((|| {
        let path = work.allocate(&extension)?;
        private_file(&path)?;
        Ok(path)
    })())
}

#[tauri::command]
pub(crate) async fn work_append(work: State<'_, Work>, request: Request<'_>) -> Cmd<()> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Expected binary capture data.".into());
    };
    let name = request
        .headers()
        .get("x-file")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    friendly(work.append(name, data))
}

// Canvas crops usually fit in one binary request. Large files and uncommon
// imported PNG formats stay on the bounded work_append path.
const MAX_PROJECT_PNG: usize = 8 << 20;

async fn store_png(work: &Work, bytes: &[u8]) -> Result<Option<PathBuf>> {
    use tokio::io::AsyncWriteExt;

    if bytes.len() > MAX_PROJECT_PNG || check_png(bytes).is_err() {
        return Ok(None);
    }
    let path = work.1.join(format!("{}.png", random_name()?));
    let mut file = tokio::fs::File::from_std(private_file(&path)?);
    let result = async {
        file.write_all(bytes).await?;
        file.flush().await
    }
    .await;
    drop(file);
    if let Err(e) = result {
        let _ = remove_if_present(&path);
        return Err(e.into());
    }
    Ok(Some(path))
}

#[tauri::command]
pub(crate) async fn persist_png(
    work: State<'_, Work>,
    request: Request<'_>,
) -> Cmd<Option<PathBuf>> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected binary PNG data.".into());
    };
    friendly(store_png(&work, bytes).await)
}

#[tauri::command]
pub(crate) async fn persist_work(work: State<'_, Work>, path: PathBuf) -> Cmd<PathBuf> {
    let path = friendly(work.checked_media(&path))?;
    if path.parent() == Some(&work.1) {
        return Ok(path);
    }
    let destination = work.1.join(path.file_name().unwrap());
    if destination.exists() {
        return Err("This project file already exists.".into());
    }
    if let Err(e) = tokio::fs::rename(&path, &destination).await {
        if e.kind() != io::ErrorKind::CrossesDevices {
            return Err(format!("Could not store the project file. {e}"));
        }
        if let Err(error) = tokio::fs::copy(&path, &destination).await {
            let _ = tokio::fs::remove_file(&destination).await;
            return Err(format!("Could not store the project file. {error}"));
        }
        let _ = tokio::fs::remove_file(path).await;
    }
    Ok(destination)
}

#[tauri::command]
pub(crate) async fn duplicate_work(work: State<'_, Work>, path: PathBuf) -> Cmd<PathBuf> {
    let store = work.inner().clone();
    tauri::async_runtime::spawn_blocking(move || friendly(store.duplicate(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn work_remove(app: AppHandle, work: State<'_, Work>, path: PathBuf) -> Cmd<()> {
    if let Some(recorder) = app.try_state::<crate::capture::Recorder>() {
        recorder.forget_selection(&path);
    }
    let store = work.inner().clone();
    tauri::async_runtime::spawn_blocking(move || friendly(store.remove(&path)))
        .await
        .map_err(|e| e.to_string())?
}

fn clean_name(name: &str, ext: &str) -> String {
    let name = name
        .trim()
        .trim_end_matches('.')
        .rsplit_once('.')
        .filter(|(_, suffix)| suffix.eq_ignore_ascii_case(ext))
        .map_or_else(|| name.trim(), |(stem, _)| stem);
    let mut name = name
        .chars()
        .filter(|c| !c.is_control() && !"/\\:<>\"|?*".contains(*c))
        .take(100)
        .collect::<String>();
    while name.len() > 200 {
        name.pop();
    }
    let stem = name.trim().trim_matches('.');
    let stem = if stem.is_empty() { "Stillcut" } else { stem };
    format!("{stem}.{ext}")
}

fn subtitle_text(path: &Path) -> Result<String> {
    let mut text = String::new();
    // An IPC chunk can end in the middle of a UTF-8 character. Validate the
    // completed export once, then write exactly those bytes after selection.
    File::open(path)?
        .take(MAX_SUBTITLES + 1)
        .read_to_string(&mut text)
        .context("Subtitles must contain UTF-8 text.")?;
    ensure!(
        !text.trim().is_empty()
            && text.len() as u64 <= MAX_SUBTITLES
            && text
                .chars()
                .all(|c| !c.is_control() || matches!(c, '\r' | '\n' | '\t')),
        "Use plain subtitle text up to 8 MiB."
    );
    Ok(text)
}

// Raw editor PNGs make one IPC trip. The original, large-video and subtitle
// paths still go through Work and cannot reference arbitrary local files.
const MAX_INLINE_PNG: usize = 68 << 20;
const BUSY: &str = "Finish saving the current file first.";
const CLIPBOARD_ERROR: &str = "Couldn’t copy the image. Try again or save it as a file.";
static SAVE_SLOT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
static COPY_SLOT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

enum Output {
    File(PathBuf),
    Png(Vec<u8>),
}

pub(crate) fn check_png(bytes: &[u8]) -> Result<(u32, u32)> {
    use image::{ColorType, ImageDecoder, codecs::png::PngDecoder};
    ensure!(bytes.len() <= MAX_INLINE_PNG, "Choose a smaller PNG.");
    ensure!(
        bytes.ends_with(b"\0\0\0\0IEND\xae\x42\x60\x82"),
        "This PNG is incomplete. Try again."
    );
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    limits.max_alloc = Some(256 << 20);
    let png = PngDecoder::with_limits(io::Cursor::new(bytes), limits)?;
    let (w, h) = png.dimensions();
    ensure!(
        u64::from(w) * u64::from(h) <= 64 * 1024 * 1024
            && matches!(png.color_type(), ColorType::Rgb8 | ColorType::Rgba8)
            && !png.is_apng().unwrap_or(true),
        "Choose a still RGB or RGBA screenshot."
    );
    Ok((w, h))
}

// If the native writer ever starts embedding EXIF, text or other ancillary
// chunks, fall back to the existing decode-to-pixels path.
#[cfg(target_os = "macos")]
fn pixels_only_png(bytes: &[u8]) -> bool {
    if check_png(bytes).is_err() {
        return false;
    }
    let mut chunks = &bytes[8..];
    let mut data = false;
    while let Some(header) = chunks.get(..8) {
        let len = u32::from_be_bytes(header[..4].try_into().unwrap()) as usize;
        match &header[4..] {
            b"IHDR" if !data => (),
            b"IDAT" => data = true,
            b"IEND" => return data && chunks.len() == 12,
            _ => return false,
        }
        let Some(rest) = chunks.get(12 + len..) else {
            return false;
        };
        chunks = rest;
    }
    false
}

fn export_input(work: &Work, body: &InvokeBody) -> Result<Output> {
    match body {
        InvokeBody::Json(v) => {
            let path = v
                .get("path")
                .and_then(|path| path.as_str())
                .context("Choose a capture file.")?;
            Ok(Output::File(work.checked(Path::new(path))?))
        }
        InvokeBody::Raw(bytes) => {
            check_png(bytes)?;
            Ok(Output::Png(bytes.clone()))
        }
    }
}

fn suggested_name(body: &InvokeBody, encoded: Option<&str>) -> String {
    match body {
        InvokeBody::Json(v) => v
            .get("name")
            .and_then(|n| n.as_str())
            .unwrap_or("Stillcut")
            .to_owned(),
        InvokeBody::Raw(_) => encoded
            .filter(|s| s.len() <= 2048)
            .and_then(|s| url::form_urlencoded::parse(s.as_bytes()).next())
            .map(|(stem, _)| stem.into_owned())
            .unwrap_or_else(|| "Stillcut".into()),
    }
}

// Write a private sibling first. A failed operation must never truncate the
// existing file that the user chose to replace in the system dialog.
fn save_atomic(dst: &Path, write: impl FnOnce(&mut File) -> Result<()>) -> Result<()> {
    let dir = dst.parent().context("Choose a destination folder.")?;
    match fs::symlink_metadata(dst) {
        Ok(meta) => ensure!(meta.is_file(), "Choose a regular file."),
        Err(e) if e.kind() == io::ErrorKind::NotFound => (),
        Err(e) => return Err(e.into()),
    }
    let temp = dir.join(format!(".stillcut-{}.tmp", random_name()?));
    let mut file = private_file(&temp)?;
    let save = write(&mut file).and_then(|()| file.flush().map_err(Into::into));
    drop(file);
    let result = save.and_then(|()| fs::rename(&temp, dst).map_err(Into::into));
    if result.is_err() {
        let _ = remove_if_present(&temp);
    }
    result
}

fn write_output(work: &Work, source: &Output, dst: &Path, subtitles: Option<&str>) -> Result<()> {
    let directory = dst
        .parent()
        .context("Choose a destination folder.")?
        .canonicalize()?;
    for root in [&work.0, &work.1, &work.subtitles()] {
        if let Ok(folder) = root.canonicalize() {
            ensure!(
                !directory.starts_with(folder),
                "Save outside Stillcut’s work and project folders."
            );
        }
    }
    if let Output::File(path) = source {
        ensure!(dst != path, "Choose another destination.");
        #[cfg(unix)]
        if let Ok(meta) = fs::symlink_metadata(dst) {
            use std::os::unix::fs::MetadataExt;
            let src = fs::metadata(path)?;
            ensure!(
                meta.ino() != src.ino() || meta.dev() != src.dev(),
                "Choose another destination."
            );
        }
    }
    if subtitles.is_some() {
        ensure!(
            dst.extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("srt")),
            "Save subtitles as an .srt file."
        );
    }
    if matches!(source, Output::Png(_)) {
        ensure!(
            dst.extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("png")),
            "Save the screenshot as a .png file."
        );
    }
    save_atomic(dst, |output| {
        if let Some(text) = subtitles {
            output.write_all(text.as_bytes())?;
        } else {
            match source {
                Output::Png(bytes) => output.write_all(bytes)?,
                Output::File(path) => {
                    let mut input = File::open(path)?;
                    let len = input.metadata()?.len();
                    ensure!(
                        io::copy(&mut input, output)? == len,
                        "The saved file is incomplete."
                    );
                }
            }
        }
        Ok(())
    })
    .context("Could not save your file. Check free space and folder permissions.")
}

#[tauri::command]
pub(crate) async fn save_file(
    app: AppHandle,
    work: State<'_, Work>,
    request: Request<'_>,
) -> Cmd<bool> {
    let permit = SAVE_SLOT.try_acquire().map_err(|_| BUSY)?;
    let source = friendly(export_input(&work, request.body()))?;
    let name = suggested_name(
        request.body(),
        request
            .headers()
            .get("x-name")
            .and_then(|v| v.to_str().ok()),
    );
    let store = work.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        friendly((|| {
            let (ext, subtitles) = match &source {
                Output::Png(_) => ("png", None),
                Output::File(path) => {
                    let ext = path
                        .extension()
                        .and_then(|s| s.to_str())
                        .context("Invalid file extension")?;
                    (
                        ext,
                        (ext == "srt").then(|| subtitle_text(path)).transpose()?,
                    )
                }
            };
            let label = match ext {
                "srt" => "SubRip subtitles",
                "png" => "PNG image",
                _ => "Capture",
            };
            let mut dialog = app
                .dialog()
                .file()
                .set_title(if ext == "png" {
                    "Save screenshot"
                } else {
                    "Save file"
                })
                .set_file_name(clean_name(&name, ext))
                .add_filter(label, &[ext]);
            if let Some(parent) = app.get_webview_window("main") {
                dialog = dialog.set_parent(&parent);
            }
            let Some(dst) = dialog.blocking_save_file() else {
                return Ok(false);
            };
            write_output(&store, &source, &dst.into_path()?, subtitles.as_deref())?;
            Ok(true)
        })())
    })
    .await
    .map_err(|_| "Could not finish saving the file.")?
}

#[tauri::command]
pub(crate) async fn copy_link(app: AppHandle, text: String) -> Cmd<()> {
    if text.len() > 65536 || text.is_empty() {
        return Err("Use up to 64 KB of text.".into());
    }
    tauri::async_runtime::spawn_blocking(move || app.clipboard().write_text(text).is_ok())
        .await
        .ok()
        .filter(|ok| *ok)
        .map(|_| ())
        .ok_or_else(|| "Clipboard unavailable. Select the text to copy it instead.".into())
}

#[cfg(target_os = "macos")]
fn paste_png(bytes: Vec<u8>) -> Result<()> {
    use objc2::{
        class, msg_send,
        rc::{Retained, autoreleasepool},
        runtime::AnyObject,
    };
    use objc2_foundation::{NSData, NSString};
    // SAFETY: AppKit's NSPasteboard and NSPasteboardItem methods use the
    // declared signatures. The item's NSData owns the complete flattened PNG.
    // Stage it before clearing the pasteboard. No read capability is needed.
    autoreleasepool(|_| unsafe {
        let item: Retained<AnyObject> = msg_send![class!(NSPasteboardItem), new];
        let kind = NSString::from_str("public.png");
        let data = NSData::from_vec(bytes);
        let prepared: bool = msg_send![&*item, setData: &*data, forType: &*kind];
        ensure!(prepared, CLIPBOARD_ERROR);
        let objects: Retained<AnyObject> = msg_send![class!(NSArray), arrayWithObject: &*item];
        #[cfg(not(stillcut_mac_fixture))]
        let board: Option<Retained<AnyObject>> = msg_send![class!(NSPasteboard), generalPasteboard];
        // The isolated harness can only address a new, private pasteboard.
        // Never save, inspect or change the system clipboard during a test.
        #[cfg(stillcut_mac_fixture)]
        let board: Option<Retained<AnyObject>> =
            msg_send![class!(NSPasteboard), pasteboardWithUniqueName];
        let board = board.context(CLIPBOARD_ERROR)?;
        let _: isize = msg_send![&*board, clearContents];
        let ok: bool = msg_send![&*board, writeObjects: &*objects];
        #[cfg(stillcut_mac_fixture)]
        {
            let echo: Option<Retained<NSData>> = msg_send![&*board, dataForType: &*kind];
            let _: () = msg_send![&*board, releaseGlobally];
            ensure!(
                echo.context(CLIPBOARD_ERROR)?.to_vec() == data.to_vec(),
                CLIPBOARD_ERROR
            );
        }
        ensure!(ok, CLIPBOARD_ERROR);
        Ok(())
    })
}

#[cfg(stillcut_mac_fixture)]
#[tauri::command(rename = "copy_image")]
pub(crate) async fn smoke_copy_png(work: State<'_, Work>, path: PathBuf) -> Cmd<()> {
    // Restrict the fixture to the single freshly generated frame. The plugin
    // clipboard and the imported-file fallback are deliberately unreachable.
    let bytes = work.take_screen_png(&path).ok_or("Missing fixture PNG")?;
    friendly(paste_png(bytes))
}

#[tauri::command]
pub(crate) async fn copy_image(
    app: AppHandle,
    work: State<'_, Work>,
    request: Request<'_>,
) -> Cmd<()> {
    let permit = COPY_SLOT
        .try_acquire()
        .map_err(|_| "Already copying an image.")?;
    let source = friendly(export_input(&work, request.body()))?;
    #[cfg(target_os = "macos")]
    let store = work.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        friendly((|| {
            let mut limits = image::Limits::default();
            limits.max_alloc = Some(256 << 20);
            limits.max_image_width = Some(16384);
            limits.max_image_height = Some(16384);
            let image = match source {
                // Imported and project files may carry metadata. Only a fresh
                // native screenshot can skip decoding and copying the raster.
                Output::File(path) => {
                    ensure!(
                        path.extension().is_some_and(|v| v == "png"),
                        "Copy a PNG image."
                    );
                    #[cfg(target_os = "macos")]
                    if let Some(bytes) = store.take_screen_png(&path) {
                        return paste_png(bytes);
                    }
                    let mut reader = image::ImageReader::open(path)?;
                    reader.limits(limits);
                    reader.decode()?
                }
                #[cfg(target_os = "macos")]
                Output::Png(bytes) => return paste_png(bytes),
                #[cfg(not(target_os = "macos"))]
                Output::Png(bytes) => {
                    let mut reader = image::ImageReader::with_format(
                        io::Cursor::new(bytes),
                        image::ImageFormat::Png,
                    );
                    reader.limits(limits);
                    reader.decode()?
                }
            };
            let decoded = image.into_rgba8();
            let (w, h) = decoded.dimensions();
            app.clipboard()
                .write_image(&tauri::image::Image::new_owned(decoded.into_raw(), w, h))
                .map_err(|_| anyhow::anyhow!(CLIPBOARD_ERROR))?;
            Ok(())
        })())
    })
    .await
    .map_err(|_| CLIPBOARD_ERROR)?
}

#[tauri::command]
pub(crate) fn open_link(app: AppHandle, url: String) -> Cmd<()> {
    friendly((|| {
        let v = url::Url::parse(&url)?;
        ensure!(
            matches!(v.scheme(), "http" | "https")
                && v.has_host()
                && v.username().is_empty()
                && v.password().is_none(),
            "Choose an HTTP or HTTPS link."
        );
        app.opener().open_url(v.as_str(), None::<String>)?;
        Ok(())
    })())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_png() -> Vec<u8> {
        let mut png = Vec::new();
        image::DynamicImage::new_rgba8(32, 24)
            .write_to(&mut io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        png
    }

    #[tokio::test]
    async fn one_request_png_storage_is_private_and_never_uses_staging() {
        let dir = std::env::temp_dir().join(random_name().unwrap());
        let work = Work::from_dirs(dir.join("work"), dir.join("projects"));
        private_dir(&work.0).unwrap();
        private_dir(&work.1).unwrap();
        let png = sample_png();
        let path = store_png(&work, &png).await.unwrap().unwrap();
        assert_eq!(path.parent(), Some(work.1.as_path()));
        assert_eq!(fs::read(work.checked_media(&path).unwrap()).unwrap(), png);
        assert_eq!(fs::read_dir(&work.0).unwrap().count(), 0);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o077, 0);
        }
        work.remove(&path).unwrap();
        assert!(store_png(&work, b"wrong format").await.unwrap().is_none());
        assert!(
            store_png(&work, &png[..png.len() - 1])
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            store_png(&work, &vec![0; MAX_PROJECT_PNG + 1])
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(fs::read_dir(&work.1).unwrap().count(), 0);
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn direct_paste_is_one_shot_for_unmodified_native_screen_pixels_only() {
        use image::{ExtendedColorType, ImageEncoder, codecs::png::PngEncoder};

        let dir = std::env::temp_dir().join(random_name().unwrap());
        let work = Work::from_dirs(dir.join("work"), dir.join("projects"));
        private_dir(&work.0).unwrap();
        private_dir(&work.1).unwrap();
        let screen = work.allocate("png").unwrap();
        let imported = work.allocate("png").unwrap();
        let project = work.1.join(screen.file_name().unwrap());
        let png = sample_png();
        for path in [&screen, &imported, &project] {
            fs::write(path, &png).unwrap();
        }
        work.remember_screen_png(&screen);
        assert!(work.take_screen_png(&imported).is_none());
        assert!(work.take_screen_png(&project).is_none());
        assert_eq!(work.clone().take_screen_png(&screen).unwrap(), png);
        assert!(work.take_screen_png(&screen).is_none());

        // Even a replacement with identical bytes no longer has provenance.
        work.remember_screen_png(&screen);
        fs::rename(&imported, &screen).unwrap();
        assert!(work.take_screen_png(&screen).is_none());
        work.remember_screen_png(&project);
        assert!(work.take_screen_png(&project).is_none());

        let mut tagged = Vec::new();
        let mut encoder = PngEncoder::new(&mut tagged);
        encoder.set_exif_metadata(b"private".to_vec()).unwrap();
        encoder
            .write_image(&[3, 5, 6, 255], 1, 1, ExtendedColorType::Rgba8)
            .unwrap();
        assert!(check_png(&tagged).is_ok());
        fs::write(&screen, tagged).unwrap();
        work.remember_screen_png(&screen);
        assert!(work.take_screen_png(&screen).is_none());
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn camera_cache_is_private_and_never_purged_while_in_use() {
        let dir = std::env::temp_dir().join(random_name().unwrap());
        let work = Work::from_dirs(dir.join("work"), dir.join("projects"));
        private_dir(&work.0).unwrap();
        let (raw, guard) = camera_file(&work.0).unwrap();
        let (paused, lease) = camera_file(&work.0).unwrap();
        fs::write(&raw, b"active").unwrap();
        fs::write(&paused, b"paused").unwrap();
        assert!(work.existing(&raw).is_err());
        let unrelated = raw.with_file_name("other.mov");
        fs::write(&unrelated, b"retain").unwrap();
        let link = raw.with_file_name(format!("{}.mov", random_name().unwrap()));
        std::os::unix::fs::symlink(&unrelated, &link).unwrap();
        work.purge_old();
        drop(guard);
        work.purge_old();
        assert!(raw.exists() && paused.exists());
        drop(lease);
        work.purge_old();
        assert!(!raw.exists() && !paused.exists());
        assert!(link.is_symlink() && unrelated.exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn raw_png_roundtrip_does_not_stage_files() {
        let dir = std::env::temp_dir().join(random_name().unwrap());
        let work = Work::from_dirs(dir.join("work"), dir.join("projects"));
        private_dir(&work.0).unwrap();
        private_dir(&work.1).unwrap();
        let png = sample_png();
        let request = InvokeBody::Raw(png.clone());
        let output = export_input(&work, &request).unwrap();
        let title = suggested_name(&request, Some("R%C3%A9sum%C3%A9%20%2B%20Chart.png"));
        assert_eq!(title, "Résumé + Chart.png");
        let target = dir.join(clean_name(&title, "png"));
        write_output(&work, &output, &target, None).unwrap();
        assert_eq!(fs::read(&target).unwrap(), png);
        assert_eq!(fs::read_dir(&work.0).unwrap().count(), 0);
        assert_eq!(fs::read_dir(&work.1).unwrap().count(), 0);
        assert!(write_output(&work, &output, &work.1.join("project.png"), None).is_err());
        assert!(write_output(&work, &output, &dir.join("bad.txt"), None).is_err());
        assert!(export_input(&work, &InvokeBody::Raw(png[..png.len() - 1].to_vec())).is_err());
        assert!(export_input(&work, &InvokeBody::Raw(b"not an image".to_vec())).is_err());
        assert!(
            export_input(
                &work,
                &InvokeBody::Json(serde_json::json!({"path": target}))
            )
            .is_err()
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn save_preserves_the_old_destination_on_failure() {
        let dir = std::env::temp_dir().join(random_name().unwrap());
        private_dir(&dir).unwrap();
        let target = dir.join("sample.png");
        fs::write(&target, b"prior").unwrap();
        let failed = save_atomic(&target, |file| {
            file.write_all(b"partial")?;
            anyhow::bail!("Synthetic failed write.")
        });
        assert!(failed.is_err());
        assert_eq!(fs::read(&target).unwrap(), b"prior");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        save_atomic(&target, |file| Ok(file.write_all(b"new")?)).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"new");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        #[cfg(unix)]
        {
            let link = dir.join("linked.png");
            std::os::unix::fs::symlink(&target, &link).unwrap();
            assert!(save_atomic(&link, |_| Ok(())).is_err());
            assert_eq!(fs::read(&target).unwrap(), b"new");
        }
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn restrict_names() {
        let name = format!("{}.png", random_name().unwrap());
        assert!(valid_name(&name));
        for v in [
            name.clone() + ".exe",
            format!("../{name}"),
            "file.png".into(),
            format!("/{name}"),
            name.to_uppercase(),
        ] {
            assert!(!valid_name(&v));
        }
    }
    #[test]
    fn safe_export_name() {
        assert_eq!(clean_name("Project.png", "png"), "Project.png");
        assert_eq!(clean_name("Résumé.srt", "srt"), "Résumé.srt");
        assert_eq!(clean_name(".././//", "mp4"), "Stillcut.mp4");
        assert_eq!(clean_name("résumé : 4/6", "png"), "résumé  46.png");
        assert!(clean_name(&"📷".repeat(98), "png").len() <= 204);
    }

    #[test]
    fn subtitles_are_local_text_exports_only() {
        let dir = std::env::temp_dir().join(random_name().unwrap());
        let work = Work::from_dirs(dir.join("work"), dir.join("projects"));
        private_dir(&work.subtitles()).unwrap();
        let path = work.allocate("srt").unwrap();
        assert_eq!(path.parent(), Some(work.subtitles().as_path()));
        private_file(&path).unwrap();
        let name = path.file_name().unwrap().to_str().unwrap();
        work.append(name, b"1\n00:00:00,000 --> 00:00:01,000\nR\xc3")
            .unwrap();
        work.append(name, b"\xa9sum\xc3\xa9\n\n").unwrap();
        assert!(subtitle_text(&path).unwrap().ends_with("Résumé\n\n"));
        assert!(work.checked_media(&path).is_err());
        assert!(work.duplicate(&path).is_err());
        assert!(work.checked(&work.0.join(name)).is_err());
        assert!(work.append(name, b"\0").is_err());
        work.append(name, b"\xff").unwrap();
        assert!(subtitle_text(&path).is_err());
        work.purge_old();
        assert!(!path.exists());
        work.remove(&path).unwrap();
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn guard_directory_and_links() {
        let dir = std::env::temp_dir().join(random_name().unwrap());
        private_dir(&dir).unwrap();
        let work = Work::from_dirs(dir.clone(), dir.join("saved"));
        let target = work.allocate("png").unwrap();
        assert!(work.allocate("../x").is_err());
        private_file(&target).unwrap();
        assert!(work.checked(&target).is_ok());
        let name = target.file_name().unwrap().to_str().unwrap();
        work.append(name, b"123").unwrap();
        work.append(name, b"4").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"1234");
        assert!(work.append(name, &[]).is_err());
        assert!(work.append(&format!("../{name}"), b"x").is_err());
        assert!(work.checked(&dir.join("..").join(name)).is_err());
        #[cfg(unix)]
        {
            let link = work.allocate("webm").unwrap();
            std::os::unix::fs::symlink(&target, &link).unwrap();
            assert!(work.checked(&link).is_err());
            assert!(work.remove(&link).is_err());
            fs::remove_file(link).unwrap();
            let dangling = work.allocate("mp4").unwrap();
            std::os::unix::fs::symlink(dir.join("missing"), &dangling).unwrap();
            assert!(work.remove(&dangling).is_err());
            fs::remove_file(dangling).unwrap();
        }
        fs::remove_file(target).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn project_copies_have_independent_names_and_removal() {
        let dir = std::env::temp_dir().join(random_name().unwrap());
        let work = Work::from_dirs(dir.join("work"), dir.join("projects"));
        private_dir(&work.0).unwrap();
        private_dir(&work.1).unwrap();
        let staged = work.allocate("png").unwrap();
        private_file(&staged)
            .unwrap()
            .write_all(b"original")
            .unwrap();
        assert!(work.duplicate(&staged).is_err());
        let name = staged.file_name().unwrap();
        let original = work.1.join(name);
        fs::rename(&staged, &original).unwrap();
        let copy = work.duplicate(&original).unwrap();
        assert_ne!(original, copy);
        assert_eq!(copy.parent(), Some(work.1.as_path()));
        assert_eq!(copy.extension(), original.extension());
        assert_eq!(work.checked(&copy).unwrap(), copy);
        assert!(work.append(name.to_str().unwrap(), b"change").is_err());
        work.remove(&original).unwrap();
        work.remove(&original).unwrap();
        work.remove(&staged).unwrap();
        assert!(work.checked(&original).is_err());
        assert!(work.duplicate(&original).is_err());
        assert!(work.remove(&dir.join(name)).is_err());
        assert!(work.remove(&work.1.join("forbidden.mp4")).is_err());
        assert_eq!(fs::read(&copy).unwrap(), b"original");
        let other = work.1.join(format!("{}.png", random_name().unwrap()));
        copy_original(&copy, &other).unwrap();
        assert!(copy_original(&copy, &other).is_err());
        work.remove(&copy).unwrap();
        assert_eq!(fs::read(&other).unwrap(), b"original");
        work.remove(&other).unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn temporary_recording_copy_stays_private_and_independent() {
        let dir = std::env::temp_dir().join(random_name().unwrap());
        let work = Work::from_dirs(dir.join("work"), dir.join("projects"));
        private_dir(&work.0).unwrap();
        private_dir(&work.1).unwrap();
        let staged = work.allocate("mp4").unwrap();
        let name = staged.file_name().unwrap();
        let outside = dir.join(name);
        fs::write(&outside, b"outside").unwrap();
        assert!(work.duplicate(&outside).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, &staged).unwrap();
            assert!(work.duplicate(&staged).is_err());
            fs::remove_file(&staged).unwrap();
        }
        fs::write(&staged, b"original").unwrap();
        let copy = work.duplicate(&staged).unwrap();
        assert_eq!(copy.parent(), Some(work.1.as_path()));
        assert_eq!(copy.extension(), staged.extension());
        work.append(name.to_str().unwrap(), b"change").unwrap();
        assert_eq!(fs::read(&staged).unwrap(), b"originalchange");
        work.remove(&staged).unwrap();
        assert_eq!(fs::read(&copy).unwrap(), b"original");
        assert_eq!(fs::read(&outside).unwrap(), b"outside");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn expiry_only_removes_stale_unpinned_captures() {
        let dir = std::env::temp_dir().join(random_name().unwrap());
        let work = Work::from_dirs(dir.join("work"), dir.join("projects"));
        private_dir(&work.0).unwrap();
        private_dir(&work.1).unwrap();
        let expired = work.allocate("mp4").unwrap();
        let pinned = work.1.join(expired.file_name().unwrap());
        let other = work.0.join("other.mp4");
        let current = work.allocate("png").unwrap();
        for path in [&expired, &pinned, &other] {
            private_file(path)
                .unwrap()
                .set_modified(SystemTime::now() - WEEK - Duration::from_secs(60))
                .unwrap();
        }
        private_file(&current).unwrap();
        work.purge_old();
        assert!(!expired.exists());
        assert!(pinned.exists() && other.exists() && current.exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
