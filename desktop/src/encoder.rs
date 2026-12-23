//! Optional FFmpeg. The webview never supplies a path, argument, URL or
//! installer. New files come from the native chooser or the pinned Windows build.
#[cfg(any(windows, test))]
mod package;

use crate::{
    Cmd,
    files::{private_dir, private_file, random_name, remove_if_present},
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime},
};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;
use tokio::{io::AsyncReadExt, process::Command, sync::Semaphore, time::timeout};
use tokio_util::sync::CancellationToken;

const NAME: &str = if cfg!(windows) {
    "ffmpeg.exe"
} else {
    "ffmpeg"
};
const LIMIT: u64 = 512 << 20;
const OUTPUT: usize = 512 << 10;
const CHANGED: &str =
    "The selected FFmpeg has changed. Choose the updated file again to approve it.";
const BUSY: &str = "Finish the current encoder setup first.";
const READ_ERROR: &str = "Couldn’t read this program. Check its permissions and try again.";
static OPERATION: Semaphore = Semaphore::const_new(1);

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Approved {
    path: PathBuf,
    sha256: String,
}

#[derive(Clone, PartialEq, Eq)]
struct Stamp {
    path: PathBuf,
    size: u64,
    modified: SystemTime,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
    #[cfg(windows)]
    created: u64,
}

#[derive(Default)]
struct State {
    profile: Option<PathBuf>,
    approved: Option<Approved>,
    invalid: bool,
    choice: Option<(Stamp, Instant)>,
    verified: Option<(Stamp, String)>,
    checked: Option<(Stamp, Report)>,
}

fn state() -> std::sync::MutexGuard<'static, State> {
    static DATA: OnceLock<Mutex<State>> = OnceLock::new();
    DATA.get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

pub(crate) fn init(app: &AppHandle) {
    if cfg!(target_os = "macos") {
        return;
    }
    let Ok(dir) = app.path().app_config_dir() else {
        return;
    };
    let profile = dir.join("recording").join("ffmpeg.json");
    let (approved, invalid) = match fs::symlink_metadata(&profile) {
        Ok(meta) if meta.is_file() && meta.len() <= 16_384 => {
            let config = fs::read(&profile)
                .ok()
                .and_then(|b| serde_json::from_slice::<Approved>(&b).ok());
            let valid = config.as_ref().is_some_and(|c| {
                named_local(&c.path)
                    && c.sha256.len() == 64
                    && c.sha256.bytes().all(|v| v.is_ascii_hexdigit())
            });
            (config.filter(|_| valid), !valid)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (None, false),
        _ => (None, true),
    };
    *state() = State {
        profile: Some(profile),
        approved,
        invalid,
        ..State::default()
    };
}

fn persist(path: &Path, choice: &Approved) -> Result<()> {
    let dir = path.parent().context("Encoder settings unavailable.")?;
    private_dir(dir)?;
    let temp = dir.join(format!(".{}.tmp", random_name()?));
    let bytes = serde_json::to_vec(choice)?;
    ensure!(bytes.len() <= 16_384, "The selected path is too long.");
    let mut file = private_file(&temp)?;
    let result = file.write_all(&bytes).and_then(|_| file.flush());
    drop(file);
    let result = result.and_then(|_| fs::rename(&temp, path));
    if result.is_err() {
        let _ = remove_if_present(&temp);
    }
    result.map_err(Into::into)
}

fn local(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        let Some(Component::Prefix(root)) = path.components().next() else {
            return false;
        };
        path.is_absolute() && matches!(root.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
    }
    #[cfg(not(windows))]
    {
        path.is_absolute()
    }
}

fn named_local(path: &Path) -> bool {
    local(path)
        && path.to_str().is_some_and(|text| {
            !text.chars().any(|ch| {
                ch.is_control() || matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            })
        })
        && path.file_name().is_some_and(|v| {
            if cfg!(windows) {
                v.eq_ignore_ascii_case(NAME)
            } else {
                v == NAME
            }
        })
}

fn stamp(path: &Path) -> Result<Stamp> {
    ensure!(local(path), "Choose a local absolute path.");
    let path = path.canonicalize()?;
    ensure!(local(&path), "Choose a local executable.");
    let meta = fs::metadata(&path)?;
    ensure!(
        meta.is_file() && (1..=LIMIT).contains(&meta.len()),
        "Select a regular FFmpeg executable."
    );
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    #[cfg(unix)]
    ensure!(meta.mode() & 0o111 != 0, "Select an executable file.");
    #[cfg(windows)]
    use std::os::windows::fs::MetadataExt;
    Ok(Stamp {
        path,
        size: meta.len(),
        modified: meta.modified()?,
        #[cfg(unix)]
        identity: (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec()),
        #[cfg(windows)]
        created: meta.creation_time(),
    })
}

fn sha256(file: &Stamp) -> Result<String> {
    let mut hash = ring::digest::Context::new(&ring::digest::SHA256);
    let mut bytes = fs::File::open(&file.path)?.take(LIMIT + 1);
    let mut block = [0; 65536];
    let mut total = 0;
    loop {
        let n = bytes.read(&mut block)?;
        if n == 0 {
            break;
        }
        hash.update(&block[..n]);
        total += n as u64;
    }
    ensure!(total == file.size && stamp(&file.path)? == *file, CHANGED);
    Ok(hash
        .finish()
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}

#[derive(Clone)]
struct Candidate {
    origin: &'static str,
    path: PathBuf,
    pin: Option<String>,
}

fn automatic() -> Option<PathBuf> {
    let mut folders = Vec::new();
    if let Ok(app) = env::current_exe()
        && let Some(parent) = app.parent()
    {
        folders.push(parent.to_owned());
    }
    if let Some(paths) = env::var_os("PATH") {
        folders.extend(env::split_paths(&paths));
    }
    // A running app does not inherit changes that WinGet just made to PATH.
    #[cfg(windows)]
    {
        if let Some(path) = env::var_os("LOCALAPPDATA") {
            folders.push(
                PathBuf::from(path)
                    .join("Microsoft")
                    .join("WinGet")
                    .join("Links"),
            );
        }
        if let Some(path) = env::var_os("ProgramFiles") {
            folders.push(PathBuf::from(path).join("WinGet").join("Links"));
        }
    }
    folders
        .into_iter()
        .filter(|dir| local(dir))
        .map(|dir| dir.join(NAME))
        .find(|p| p.is_file())
}

fn discover() -> Candidate {
    if let Some(path) = env::var_os("STILLCUT_FFMPEG") {
        return Candidate {
            origin: "environment",
            path: path.into(),
            pin: None,
        };
    }
    {
        let slot = state();
        if let Some(saved) = &slot.approved {
            return Candidate {
                origin: "selected",
                path: saved.path.clone(),
                pin: Some(saved.sha256.clone()),
            };
        }
        if slot.invalid {
            return Candidate {
                origin: "selected",
                path: PathBuf::new(),
                pin: None,
            };
        }
    }
    Candidate {
        origin: "system",
        path: automatic().unwrap_or_default(),
        pin: None,
    }
}

fn verified(candidate: &Candidate) -> Result<Stamp> {
    let file = stamp(&candidate.path)?;
    if let Some(pin) = &candidate.pin {
        let cached = state()
            .verified
            .as_ref()
            .is_some_and(|(stamp, digest)| *stamp == file && digest == pin);
        if !cached {
            ensure!(sha256(&file)? == *pin, CHANGED);
            state().verified = Some((file.clone(), pin.clone()));
        }
    }
    Ok(file)
}

/// Use this resolver for start, device menus, resume and segment stitching.
/// Never give Windows an unqualified program name to resolve from the CWD.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) fn program_path() -> PathBuf {
    verified(&discover())
        .map(|file| file.path)
        .unwrap_or_default()
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Backend {
    Windows,
    X11,
    Wayland,
}
impl Backend {
    fn current() -> Self {
        if cfg!(windows) {
            Self::Windows
        } else if cfg!(target_os = "linux")
            && (env::var_os("WAYLAND_DISPLAY").is_some()
                || env::var("XDG_SESSION_TYPE").is_ok_and(|v| v == "wayland"))
        {
            Self::Wayland
        } else {
            Self::X11
        }
    }
    fn input(self) -> &'static str {
        match self {
            Self::Windows => "gdigrab",
            Self::X11 => "x11grab",
            Self::Wayland => "rawvideo",
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Report {
    source: &'static str,
    state: &'static str,
    path: Option<String>,
    ready: bool,
    version: Option<String>,
    audio: Option<bool>,
    backend: &'static str,
    arm64: bool,
    #[cfg(windows)]
    #[serde(skip_serializing_if = "Option::is_none")]
    package: Option<package::Offer>,
    message: String,
}

impl Report {
    fn new(candidate: &Candidate) -> Self {
        let path = candidate.path.to_string_lossy();
        let display = path.strip_prefix(r"\\?\").unwrap_or(&path);
        Self {
            source: candidate.origin,
            state: "found",
            ready: false,
            version: None,
            audio: None,
            path: (!display.is_empty())
                .then(|| display.chars().filter(|ch| !ch.is_control()).collect()),
            arm64: cfg!(target_arch = "aarch64"),
            #[cfg(windows)]
            package: package::offer(),
            backend: Backend::current().input(),
            message: "FFmpeg found. Check its recording capabilities.".into(),
        }
    }
    fn issue(mut self, state: &'static str, text: &str) -> Self {
        self.ready = false;
        self.state = state;
        self.message = text.to_owned();
        self
    }
    fn missing(self) -> Self {
        let text = match self.source {
            "selected" => {
                "The saved encoder is unavailable. Choose it again or forget this selection."
            }
            "environment" => {
                "STILLCUT_FFMPEG must point to an existing local executable. Update the environment and restart."
            }
            _ => "Install FFmpeg or choose an existing copy to record your screen.",
        };
        self.issue("missing", text)
    }
}

fn status() -> Report {
    let candidate = discover();
    let report = Report::new(&candidate);
    let Ok(file) = stamp(&candidate.path) else {
        return report.missing();
    };
    let slot = state();
    if let Some((stamp, checked)) = &slot.checked
        && stamp == &file
        && checked.source == candidate.origin
    {
        return checked.clone();
    }
    report
}

// Match a table column, not arbitrary build flags or localized descriptions.
// FFmpeg 7+ can put a separate 'd' marker in the device column of -formats.
fn has(table: &str, flag: Option<char>, name: &str) -> bool {
    table.lines().any(|line| {
        let mut tokens = line.split_ascii_whitespace();
        let Some(flags) = tokens.next() else {
            return false;
        };
        if !flag.is_none_or(|f| flags.contains(f)) {
            return false;
        }
        let mut col = tokens.next();
        if col == Some("d") {
            col = tokens.next();
        }
        col.is_some_and(|v| v.split(',').any(|entry| entry == name))
    })
}

fn analyze(
    mut report: Report,
    backend: Backend,
    version: &str,
    formats: &str,
    encoders: &str,
    filters: &str,
) -> Report {
    let Some(release) = version
        .lines()
        .next()
        .and_then(|s| s.strip_prefix("ffmpeg version "))
        .and_then(|s| s.split_ascii_whitespace().next())
    else {
        return report.issue("invalid", "This file did not identify itself as FFmpeg.");
    };
    report.version = Some(
        release
            .chars()
            .filter(|ch| ch.is_ascii_alphanumeric() || ".-_+".contains(*ch))
            .take(40)
            .collect(),
    );
    let number = |name: &str| {
        let mut parts = name.trim().split('.');
        let major = parts.next()?.trim().parse::<u32>().ok()?;
        let minor = parts
            .next()?
            .trim()
            .split(|c: char| !c.is_ascii_digit())
            .next()?
            .parse::<u32>()
            .ok()?;
        Some((major, minor))
    };
    let build = number(release.trim_start_matches('n'));
    let library = version
        .lines()
        .find_map(|s| s.strip_prefix("libavformat").and_then(number));
    if backend == Backend::Windows
        && !build.map_or_else(|| library.is_some_and(|v| v.0 >= 61), |v| v.0 >= 7)
    {
        return report.issue(
            "invalid",
            "Windows screen recording needs FFmpeg 7.0 or later.",
        );
    }
    // The recorder uses -fps_mode:v, introduced in FFmpeg 5.1.
    if backend != Backend::Windows
        && !build.map_or_else(|| library.is_some_and(|v| v >= (59, 27)), |v| v >= (5, 1))
    {
        return report.issue(
            "invalid",
            "Linux screen recording needs FFmpeg 5.1 or later.",
        );
    }
    if !has(formats, Some('D'), backend.input()) {
        return report.issue(
            "invalid",
            &format!("This build needs the {} screen input.", backend.input()),
        );
    }
    if !has(encoders, Some('V'), "libx264") {
        return report.issue(
            "invalid",
            "This build is missing the libx264 video encoder.",
        );
    }
    if !has(formats, Some('E'), "mp4") || !has(formats, Some('D'), "concat") {
        return report.issue(
            "invalid",
            "This build needs MP4 output and the concat input for paused recordings.",
        );
    }
    let bounds_filter = if backend == Backend::Wayland {
        "crop"
    } else {
        "pad"
    };
    if !has(filters, None, "scale") || !has(filters, None, bounds_filter) {
        return report.issue(
            "invalid",
            &format!("This build needs the scale and {bounds_filter} video filters."),
        );
    }
    let sound = if backend == Backend::Windows {
        "dshow"
    } else {
        "pulse"
    };
    let audio = has(formats, Some('D'), sound) && has(encoders, Some('A'), "aac");
    report.audio = Some(audio);
    report.ready = true;
    report.state = "ready";
    report.message = if audio {
        "Screen recording is ready.".into()
    } else {
        format!("Screen recording is ready. Audio needs {sound} and AAC.")
    };
    report
}

async fn listing(file: &Stamp, query: &str, stop: &CancellationToken) -> Result<String> {
    ensure!(!stop.is_cancelled(), READ_ERROR);
    ensure!(stamp(&file.path)? == *file, CHANGED);
    let mut cmd = Command::new(&file.path);
    cmd.args(["-hide_banner", "-nostdin", query])
        .env_remove("FFREPORT")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let mut child = cmd.spawn()?;
    let mut out = Vec::new();
    let read = tokio::select! {
        biased;
        _ = stop.cancelled() => Err(anyhow::anyhow!(READ_ERROR)),
        result = async {
            child
                .stdout
                .take()
                .context(READ_ERROR)?
                .take(OUTPUT as u64 + 1)
                .read_to_end(&mut out)
                .await?;
            ensure!(out.len() <= OUTPUT && child.wait().await?.success(), READ_ERROR);
            Result::<()>::Ok(())
        } => result,
    };
    if read.is_err() {
        // Wait for the process to release its Windows image before cleanup.
        let _ = child.kill().await;
    }
    read?;
    Ok(String::from_utf8_lossy(&out).into_owned())
}

// Only list compiled-in capabilities. No input, microphone, camera, screen or
// network protocol is opened. Do not pipe raw diagnostics to the webview.
async fn diagnose(file: &Stamp, report: Report, stop: &CancellationToken) -> Report {
    let check = async {
        let version = listing(file, "-version", stop).await?;
        ensure!(version.starts_with("ffmpeg version "), READ_ERROR);
        let formats = listing(file, "-formats", stop).await?;
        let encoders = listing(file, "-encoders", stop).await?;
        let filters = listing(file, "-filters", stop).await?;
        Result::<_>::Ok((version, formats, encoders, filters))
    };
    match timeout(Duration::from_secs(12), check).await {
        Ok(Ok((version, formats, encoders, filters))) => analyze(
            report,
            Backend::current(),
            &version,
            &formats,
            &encoders,
            &filters,
        ),
        Ok(Err(_)) => report.issue(
            "invalid",
            "Couldn’t run this FFmpeg. Check the version, architecture and file permissions.",
        ),
        Err(_) => report.issue("invalid", "The encoder check timed out. Try another build."),
    }
}

fn setup_allowed(app: &AppHandle) -> Cmd<()> {
    if cfg!(target_os = "macos") {
        return Err("macOS uses its built-in screen recorder.".into());
    }
    if app
        .try_state::<crate::capture::Recorder>()
        .is_some_and(|r| r.active())
    {
        return Err("Stop the recording before changing encoders.".into());
    }
    if env::var_os("STILLCUT_FFMPEG").is_some() {
        return Err(
            "STILLCUT_FFMPEG overrides the selected encoder. Unset it and restart first.".into(),
        );
    }
    Ok(())
}

// Both the file chooser and the fixed Windows package must pass the same
// capability test before changing the current selection. Exclude capture
// only for the commit, never for a network transfer or a capability query.
fn approve(app: &AppHandle, file: &Stamp, approved: Approved, report: &mut Report) -> Cmd<()> {
    if !report.ready || !stamp(&file.path).is_ok_and(|now| now == *file) {
        return Err(CHANGED.into());
    }
    setup_allowed(app)?;
    let recorder = app.try_state::<crate::capture::Recorder>();
    let _claim = recorder
        .as_ref()
        .map(|r| r.begin())
        .transpose()
        .map_err(|_| "Finish the current capture before changing encoders.")?;
    let path = state().profile.clone().ok_or(READ_ERROR)?;
    persist(&path, &approved)
        .map_err(|_| "Couldn’t save the encoder setting. Check folder permissions.")?;
    let mut slot = state();
    slot.verified = Some((file.clone(), approved.sha256.clone()));
    slot.approved = Some(approved);
    slot.invalid = false;
    slot.choice = None;
    report.source = "selected";
    slot.checked = Some((file.clone(), report.clone()));
    Ok(())
}

#[tauri::command]
pub(crate) async fn encoder_install(
    app: AppHandle,
    id: String,
    progress: tauri::ipc::Channel<u8>,
) -> Cmd<Report> {
    #[cfg(windows)]
    {
        package::install(app, id, progress).await
    }
    #[cfg(not(windows))]
    {
        let _ = (app, id, progress);
        Err("In-app FFmpeg setup is available on Windows only.".into())
    }
}

#[tauri::command]
pub(crate) fn encoder_cancel(id: String) {
    #[cfg(windows)]
    package::cancel(&id);
    #[cfg(not(windows))]
    let _ = id;
}

#[tauri::command]
pub(crate) async fn encoder_status() -> Cmd<Report> {
    if cfg!(target_os = "macos") {
        return Err("macOS uses its built-in screen recorder.".into());
    }
    tauri::async_runtime::spawn_blocking(status)
        .await
        .map_err(|_| READ_ERROR.into())
}

#[tauri::command]
pub(crate) async fn encoder_choose(app: AppHandle) -> Cmd<Option<Report>> {
    setup_allowed(&app)?;
    let _guard = OPERATION.try_acquire().map_err(|_| BUSY)?;
    state().choice = None;
    let path = tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app.dialog().file().set_title(format!("Choose {NAME}"));
        #[cfg(windows)]
        {
            dialog = dialog.add_filter("FFmpeg", &["exe"]);
        }
        if let Some(parent) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&parent);
        }
        dialog
            .blocking_pick_file()
            .and_then(|file| file.into_path().ok())
    })
    .await
    .map_err(|_| READ_ERROR)?;
    let Some(path) = path else {
        return Ok(None);
    };
    let expected = format!("Choose a trusted executable named {NAME}.");
    if !named_local(&path) {
        return Err(expected);
    }
    let file = stamp(&path).map_err(|_| expected.clone())?;
    if !named_local(&file.path) {
        return Err(expected);
    }
    let mut report = Report::new(&Candidate {
        origin: "choice",
        path: file.path.clone(),
        pin: None,
    });
    report.message = "Check the path. Only run a program you trust.".into();
    state().choice = Some((file, Instant::now()));
    Ok(Some(report))
}

#[tauri::command]
pub(crate) async fn encoder_forget(app: AppHandle) -> Cmd<Report> {
    setup_allowed(&app)?;
    let _guard = OPERATION.try_acquire().map_err(|_| BUSY)?;
    let path = state().profile.clone().ok_or(READ_ERROR)?;
    remove_if_present(&path).map_err(|_| "Couldn’t reset encoder settings.")?;
    let mut slot = state();
    slot.approved = None;
    slot.choice = None;
    slot.checked = None;
    slot.verified = None;
    slot.invalid = false;
    drop(slot);
    Ok(status())
}

#[tauri::command]
pub(crate) async fn encoder_check(
    app: AppHandle,
    selected: Option<bool>,
    force: Option<bool>,
) -> Cmd<Report> {
    if cfg!(target_os = "macos") {
        return Err("macOS uses its built-in screen recorder.".into());
    }
    let _guard = OPERATION.try_acquire().map_err(|_| BUSY)?;
    let selected = selected.unwrap_or(false);
    let (candidate, expected) = if selected {
        setup_allowed(&app)?;
        let (choice, created) = state().choice.take().ok_or("Choose FFmpeg again.")?;
        if created.elapsed() > Duration::from_secs(300) {
            return Err("The selection expired. Choose FFmpeg again.".into());
        }
        (
            Candidate {
                origin: "choice",
                path: choice.path.clone(),
                pin: None,
            },
            Some(choice),
        )
    } else {
        (discover(), None)
    };
    let mut report = Report::new(&candidate);
    let check = candidate.clone();
    let file = match tauri::async_runtime::spawn_blocking(move || verified(&check))
        .await
        .map_err(|_| READ_ERROR)?
    {
        Ok(file) => file,
        Err(_) if candidate.pin.is_some() => {
            if let Ok(file) = stamp(&candidate.path) {
                let issue = report.issue("changed", CHANGED);
                state().checked = Some((file, issue.clone()));
                return Ok(issue);
            }
            return Ok(report.missing());
        }
        Err(_) => return Ok(report.missing()),
    };
    if expected.is_some_and(|value| value != file) {
        return Err(CHANGED.into());
    }
    if !selected && !force.unwrap_or(false) {
        let slot = state();
        if let Some((key, existing)) = &slot.checked
            && key == &file
            && existing.ready
            && existing.source == candidate.origin
        {
            return Ok(existing.clone());
        }
    }
    let approved = if selected {
        let file = file.clone();
        let hash = tauri::async_runtime::spawn_blocking(move || sha256(&file))
            .await
            .map_err(|_| READ_ERROR)?
            .map_err(|_| READ_ERROR)?;
        Some(Approved {
            path: candidate.path.clone(),
            sha256: hash,
        })
    } else {
        None
    };
    report = diagnose(&file, report, &CancellationToken::new()).await;
    if !stamp(&file.path).is_ok_and(|now| now == file) {
        return Ok(report.issue("changed", CHANGED));
    }
    if let Some(approved) = approved {
        if !report.ready {
            return Ok(report);
        }
        approve(&app, &file, approved, &mut report)?;
    } else {
        state().checked = Some((file, report.clone()));
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    const FORMATS: &str = " D d gdigrab GDI\n D d x11grab X11\n DE rawvideo\n DEd pulse\n D d dshow\n DE mov,mp4,m4a,3gp\n E mp4\n D concat\n";
    const ENCODERS: &str = " V....D libx264 H.264\n A..... aac AAC\n";
    const FILTERS: &str = " ... scale V->V\n ..C crop V->V\n ... pad V->V\n";

    fn check(
        backend: Backend,
        release: &str,
        formats: &str,
        encoders: &str,
        filters: &str,
    ) -> Report {
        let report = Report::new(&Candidate {
            origin: "system",
            path: PathBuf::new(),
            pin: None,
        });
        analyze(
            report,
            backend,
            &format!("ffmpeg version {release} Copyright…\n"),
            formats,
            encoders,
            filters,
        )
    }

    #[test]
    fn supported_builds_and_audio_capabilities() {
        for (backend, name) in [
            (Backend::Windows, "7.0.2-essentials_build-www.gyan.dev"),
            (
                Backend::Windows,
                "N-117497-gd76f\nlibavformat   61.  3.100 / 61.  3.100",
            ),
            (Backend::X11, "5.1.6-0+deb12u1"),
            (Backend::Wayland, "n6.1.1"),
            (
                Backend::Wayland,
                "N-108413\nlibavformat   59. 27.100 / 59. 27.100",
            ),
        ] {
            let ok = check(backend, name, FORMATS, ENCODERS, FILTERS);
            assert!(ok.ready, "{} - {}", name, ok.message);
            assert_eq!(ok.audio, Some(true));
            let silent = check(backend, name, FORMATS, " V..... libx264", FILTERS);
            assert!(silent.ready);
            assert_eq!(silent.audio, Some(false));
        }
    }

    #[test]
    fn incompatible_builds_fail_before_capture() {
        let failures = [
            (Backend::Windows, "6.1.1", FORMATS, ENCODERS, FILTERS, "7.0"),
            (
                Backend::Windows,
                "N-2024\nlibavformat 60.20.100",
                FORMATS,
                ENCODERS,
                FILTERS,
                "7.0",
            ),
            (Backend::X11, "5.0.8", FORMATS, ENCODERS, FILTERS, "5.1"),
            (
                Backend::X11,
                "7.0",
                " D d x11grab-old x11grab",
                ENCODERS,
                FILTERS,
                "x11grab",
            ),
            (
                Backend::Windows,
                "7.1",
                " E d gdigrab",
                ENCODERS,
                FILTERS,
                "gdigrab",
            ),
            (
                Backend::Windows,
                "7.1",
                FORMATS,
                " V....D libx264rgb libx264",
                FILTERS,
                "libx264",
            ),
            (
                Backend::Windows,
                "7.1",
                " D gdigrab\n E mp4",
                ENCODERS,
                FILTERS,
                "concat",
            ),
            (
                Backend::Wayland,
                "7.1",
                FORMATS,
                ENCODERS,
                "... scale",
                "crop",
            ),
        ];
        for (backend, name, formats, encoders, filters, reason) in failures {
            let report = check(backend, name, formats, encoders, filters);
            assert!(!report.ready);
            assert_eq!(report.state, "invalid");
            assert!(report.message.contains(reason), "{}", report.message);
        }
    }

    #[test]
    fn a_replaced_selection_requires_fresh_approval() -> Result<()> {
        // Synthetic bytes only. No command, device or application profile is opened.
        let dir = env::temp_dir().join(random_name()?);
        private_dir(&dir)?;
        let binary = dir.join(NAME);
        private_file(&binary)?.write_all(b"sample")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&binary, fs::Permissions::from_mode(0o700))?;
        }
        let file = stamp(&binary)?;
        let approved = Approved {
            path: file.path.clone(),
            sha256: sha256(&file)?,
        };
        assert_eq!(approved.sha256.len(), 64);
        let path = dir.join("ffmpeg.json");
        persist(&path, &approved)?;
        let config: Approved = serde_json::from_slice(&fs::read(&path)?)?;
        let candidate = Candidate {
            origin: "selected",
            path: config.path,
            pin: Some(config.sha256),
        };
        assert!(verified(&candidate)? == file);
        assert!(verified(&candidate)? == file);
        fs::write(&binary, b"replacement")?;
        assert!(verified(&candidate).is_err());
        assert!(!named_local(Path::new(NAME)));
        assert!(!named_local(&dir.join("ffplay.exe")));
        fs::remove_dir_all(dir)?;
        Ok(())
    }
}
