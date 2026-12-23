//! An explicitly armed, volatile replay. Recording controls and the server
//! never receive raw segments. A saved clip is a normal local project.
mod buffer;
mod storage;

#[cfg(target_os = "macos")]
use super::replay_mac as backend;
#[cfg(not(target_os = "macos"))]
use super::replay_system as backend;

use super::{Options, Quality, Recorder, Target, os};
use crate::{Cmd, friendly, ui};
use anyhow::{Context, Result, bail, ensure};
use buffer::{Buffer, LIMIT};
use serde::Serialize;
use std::{
    fs,
    path::PathBuf,
    sync::{Arc, Mutex, mpsc},
    thread,
    time::{Duration, Instant},
};
use storage::{Saved, Spool, Store};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::oneshot;

#[derive(Clone, Debug)]
pub(super) struct Chunk {
    pub path: PathBuf,
    pub start: f64,
    pub end: f64,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    active: bool,
    starting: bool,
    stopping: bool,
    saving: bool,
    seconds: u32,
    available: f64,
    bytes: u64,
    mic: bool,
    system_audio: bool,
    error: Option<String>,
}

enum Command {
    Save(Instant),
    Stop,
}

#[derive(Default)]
struct Slot {
    state: Status,
    tx: Option<mpsc::Sender<Command>>,
    quit: bool,
}

#[derive(Default)]
pub(crate) struct Replay(Mutex<Slot>);
impl Replay {
    pub fn active(&self) -> bool {
        self.0.lock().unwrap().tx.is_some()
    }
    fn update(&self, app: &AppHandle, f: impl FnOnce(&mut Status)) {
        let status = {
            let mut slot = self.0.lock().unwrap();
            f(&mut slot.state);
            slot.state.clone()
        };
        let _ = app.emit_to("main", "stillcut-replay", &status);
    }
}

fn storage(app: &AppHandle) -> Result<Store> {
    Store::new(&app.path().app_local_data_dir()?)
}
pub(crate) fn prepare(app: &AppHandle) {
    if let Err(e) = storage(app).and_then(|store| store.sweep()) {
        eprintln!("Replay cleanup could not finish: {e}");
    }
}

pub(crate) fn active(app: &AppHandle) -> bool {
    app.try_state::<Replay>()
        .is_some_and(|state| state.active())
}

#[tauri::command]
pub(crate) fn replay_status(replay: State<'_, Replay>) -> Status {
    replay.0.lock().unwrap().state.clone()
}

#[tauri::command]
pub(crate) async fn replay_inbox(app: AppHandle) -> Cmd<Vec<Saved>> {
    tauri::async_runtime::spawn_blocking(move || {
        friendly(storage(&app).and_then(|store| store.pending()))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub(crate) fn replay_ack(app: AppHandle, id: String) -> Cmd<()> {
    friendly(storage(&app).and_then(|store| store.ack(&id)))
}

fn alarm(app: &AppHandle, message: &str) {
    let _ = app.emit_to("main", "stillcut-replay-alert", message);
}

fn update_save(app: &AppHandle, result: Cmd<Saved>) {
    let replay = app.state::<Replay>();
    replay.update(app, |s| s.saving = false);
    match result {
        Ok(saved) => {
            let _ = app.emit_to("main", "stillcut-replay-saved", saved);
        }
        Err(error) => alarm(app, &error),
    }
}

pub(crate) fn save(app: &AppHandle) -> Cmd<()> {
    let source = app.state::<Replay>();
    let status = {
        let mut slot = source.0.lock().unwrap();
        if !slot.state.active || slot.state.starting || slot.state.stopping {
            return Err("Turn on Instant replay before saving a clip.".into());
        }
        if slot.state.saving {
            return Err("Your previous replay is still saving.".into());
        }
        let tx = slot.tx.as_ref().ok_or("Replay has stopped.")?;
        tx.send(Command::Save(Instant::now()))
            .map_err(|_| "Replay has stopped.")?;
        slot.state.saving = true;
        slot.state.clone()
    };
    let _ = app.emit_to("main", "stillcut-replay", &status);
    Ok(())
}

pub(crate) fn shortcut(app: &AppHandle) {
    if let Err(e) = save(app) {
        alarm(app, &e);
    }
}

#[tauri::command]
pub(crate) fn replay_save(app: AppHandle) -> Cmd<()> {
    save(&app)
}

pub(crate) fn stop(app: &AppHandle, quit: bool) -> bool {
    let Some(source) = app.try_state::<Replay>() else {
        return false;
    };
    let status = {
        let mut slot = source.0.lock().unwrap();
        if slot.tx.is_none() {
            return false;
        }
        slot.quit |= quit;
        if slot.state.stopping {
            return true;
        }
        slot.state.stopping = true;
        if let Some(tx) = slot.tx.as_ref() {
            let _ = tx.send(Command::Stop);
        }
        slot.state.clone()
    };
    let _ = app.emit_to("main", "stillcut-replay", &status);
    true
}

#[tauri::command]
pub(crate) fn replay_stop(app: AppHandle) {
    stop(&app, false);
}

fn retire(app: &AppHandle, error: Option<String>) {
    let replay = app.state::<Replay>();
    let _ = ui::replaying(app, None);
    let status = Status {
        error,
        ..Status::default()
    };
    let quit = {
        let mut slot = replay.0.lock().unwrap();
        slot.state = status.clone();
        slot.tx = None;
        std::mem::take(&mut slot.quit)
    };
    let _ = app.emit_to("main", "stillcut-replay", &status);
    if quit {
        app.exit(0)
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn replay_start(
    app: AppHandle,
    id: String,
    seconds: u32,
    height: u32,
    fps: u32,
    quality: Quality,
    cursor: bool,
    mic: bool,
    microphone_id: Option<String>,
    system_audio: bool,
) -> Cmd<()> {
    let recorder = app.state::<Recorder>();
    let _claim = friendly(recorder.begin())?;
    if active(&app) {
        return Err("Instant replay is already on.".into());
    }
    let window = app.get_webview_window("main").ok_or("Open the recorder.")?;
    if !window.is_visible().unwrap_or(false)
        || window.is_minimized().unwrap_or(true)
        || ui::selecting(&app)
    {
        return Err("Open the recorder to start Instant replay.".into());
    }
    if !matches!(seconds, 15 | 30 | 60 | 120 | 300)
        || !matches!(height, 720 | 1080 | 1440 | 2160)
        || fps > 120
    {
        return Err("Check the replay length, resolution and frame rate.".into());
    }
    let target = friendly(Target::parse(&id))?;
    if matches!(target, Target::Window(_)) {
        return Err("Choose a display for Instant replay.".into());
    }
    #[cfg(target_os = "macos")]
    let target = super::mac::pin_source(target)?;
    let caps = os::caps();
    if (mic && !caps.supports_mic) || (system_audio && !caps.supports_system_audio) {
        return Err("This audio source is unavailable.".into());
    }
    // No implicit camera, pointer sampling or click logging in replay.
    #[cfg(windows)]
    let microphone_id = if mic {
        Some(friendly(
            super::system::windows_microphone(microphone_id.as_deref()).await,
        )?)
    } else {
        None
    };
    #[cfg(all(target_os = "macos", not(test)))]
    let _ = quality;
    let opts = Options {
        #[cfg(target_os = "macos")]
        picked: super::mac::choose(&app, target, false).await?,
        #[cfg(target_os = "macos")]
        rates: super::mac::screen_rates(&app).await,
        anchor: None,
        target,
        region: None,
        selection: None,
        mic,
        system: system_audio,
        #[cfg(windows)]
        output: std::sync::OnceLock::new(),
        mic_id: microphone_id,
        overlay: None,
        #[cfg(any(not(target_os = "macos"), test))]
        quality,
        height,
        fps,
        cursor,
        track_clicks: false,
        track_cursor: false,
        max_seconds: seconds.into(),
        max_bytes: LIMIT,
    };
    let (tx, rx) = mpsc::channel();
    let (ready, started) = oneshot::channel();
    let replay = app.state::<Replay>();
    let status = Status {
        starting: true,
        seconds,
        mic,
        system_audio,
        ..Status::default()
    };
    *replay.0.lock().unwrap() = Slot {
        tx: Some(tx),
        state: status.clone(),
        quit: false,
    };
    let _ = app.emit_to("main", "stillcut-replay", &status);
    let host = app.clone();
    if let Err(e) = thread::Builder::new()
        .name("stillcut-replay".into())
        .spawn(move || {
            let mut ready = Some(ready);
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                friendly(run(&host, opts, seconds, rx, &mut ready))
            }))
            .unwrap_or_else(|_| Err("The replay recorder stopped unexpectedly.".to_string()));
            retire(&host, result.as_ref().err().cloned());
            if let Some(tx) = ready {
                let _ = tx.send(result);
            }
        })
    {
        retire(&app, None);
        return Err(e.to_string());
    }
    started
        .await
        .unwrap_or_else(|_| Err("The replay recorder could not start.".into()))
}

type Export = thread::JoinHandle<Cmd<Saved>>;
fn save_snapshot(buffer: &Buffer, end: f64, store: &Store, spool: &Arc<Spool>) -> Result<Export> {
    let lease = buffer.snapshot(end)?;
    let seconds = buffer.seconds;
    let local = store.clone();
    let spool = spool.clone();
    Ok(thread::Builder::new()
        .name("stillcut-save-replay".into())
        .spawn(move || {
            let chunks: Vec<_> = lease.iter().map(|p| p.chunk.clone()).collect();
            let result = friendly(local.save(&spool, &chunks, end, seconds));
            drop(lease);
            result
        })?)
}

fn complete(app: &AppHandle, export: Export) {
    let result = export
        .join()
        .unwrap_or_else(|_| Err("Could not save this replay.".to_string()));
    update_save(app, result);
}

fn spool_size(spool: &Spool) -> Result<u64> {
    let mut total = 0u64;
    for entry in fs::read_dir(&spool.chunks)?.take(1025) {
        let e = entry?;
        let Ok(meta) = fs::symlink_metadata(e.path()) else {
            continue;
        };
        if meta.is_file() {
            total = total.saturating_add(meta.len())
        }
    }
    Ok(total)
}

fn run(
    app: &AppHandle,
    opts: Options,
    seconds: u32,
    rx: mpsc::Receiver<Command>,
    ready: &mut Option<oneshot::Sender<Cmd<()>>>,
) -> Result<()> {
    let store = storage(app)?;
    let spool = Arc::new(store.start()?);
    let mut driver = backend::Driver::start(&opts, &spool.chunks)?;
    let replay = app.state::<Replay>();
    ui::replaying(app, Some(seconds))?;
    replay.update(app, |status| {
        status.active = true;
        status.starting = false;
    });
    if let Some(tx) = ready.take() {
        let _ = tx.send(Ok(()));
    }
    let mut buffer = Buffer::new(seconds);
    let mut pending = None;
    let mut export: Option<Export> = None;
    let mut update = Instant::now();
    let mut capture = || -> Result<()> {
        loop {
            if export.as_ref().is_some_and(Export::is_finished) {
                complete(app, export.take().unwrap());
            }
            let request = match rx.recv_timeout(Duration::from_millis(140)) {
                Ok(Command::Save(when)) => Some(when),
                Ok(Command::Stop) | Err(mpsc::RecvTimeoutError::Disconnected) => return Ok(()),
                Err(mpsc::RecvTimeoutError::Timeout) => None,
            };
            let now = driver.elapsed();
            ensure!(now.is_finite() && now >= 0., "Replay lost its video clock.");
            if let Some(when) = request {
                let end = now - when.elapsed().as_secs_f64();
                if end < 0.4 {
                    update_save(
                        app,
                        Err("Replay is warming up. Try again in a moment.".into()),
                    );
                } else {
                    pending = Some((end, when));
                }
            }
            let flush =
                request.is_some() && pending.is_some_and(|(end, _)| end > buffer.end() + 0.001);
            for part in driver.poll(flush)? {
                buffer.push(part, &spool.chunks)?;
            }
            if let Some((end, at)) = pending
                && (buffer.end() + 0.001 >= end || at.elapsed() > Duration::from_secs(5))
            {
                let until = end.min(buffer.end());
                if end - until > 3. {
                    update_save(
                        app,
                        Err(
                            "No recent frames were available to save. Check the recording source."
                                .into(),
                        ),
                    );
                } else {
                    match save_snapshot(&buffer, until, &store, &spool) {
                        Ok(job) => export = Some(job),
                        Err(e) => update_save(app, Err(e.to_string())),
                    }
                }
                pending = None;
            }
            buffer.trim(pending.map_or(now, |(end, _)| end));
            if update.elapsed() >= Duration::from_secs(1) {
                let disk = spool_size(&spool)?;
                // One in-progress segment and asynchronously leased chunks
                // can coexist briefly with the active rolling window.
                if disk > LIMIT.saturating_mul(if export.is_some() { 2 } else { 1 }) + (64 << 20) {
                    bail!("Replay stopped because the encoder exceeded its storage budget.");
                }
                replay.update(app, |s| {
                    s.bytes = disk;
                    s.available = buffer.available();
                });
                update = Instant::now();
            }
        }
    };
    let result = capture();
    // Closing means stop collecting frames immediately. A pending export
    // can still finish using only the already sealed, leased files.
    driver.stop();
    if let Some((end, _)) = pending {
        match save_snapshot(&buffer, end.min(buffer.end()), &store, &spool) {
            Ok(job) => export = Some(job),
            Err(e) => update_save(app, Err(e.to_string())),
        }
    }
    drop(buffer);
    if let Some(job) = export {
        complete(app, job);
    }
    drop(spool);
    result.context("Instant replay stopped")
}
