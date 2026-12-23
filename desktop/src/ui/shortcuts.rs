//! One local profile per desktop account. The tray and browser never receive
//! raw keyboard input. Only registered accelerators enter this module.
use crate::{
    Cmd,
    files::{private_dir, private_file, random_name},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Action {
    Screenshot,
    Display,
    Record,
    Replay,
    ToggleReplay,
}

impl Action {
    fn event(self) -> &'static str {
        match self {
            Self::Screenshot => "screenshot",
            Self::Display => "display",
            Self::Record => "record",
            Self::Replay => "replay",
            Self::ToggleReplay => "toggle-replay",
        }
    }
}

pub(crate) type Bindings = BTreeMap<Action, Option<String>>;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Entry {
    binding: Option<String>,
    global: bool,
}
pub(crate) type ShortcutMap = BTreeMap<Action, Entry>;

const BUSY: &str = "Shortcuts are being updated. Try again in a moment.";
const INVALID: &str = "Use a function key or a letter or number with a modifier.";
const SAVE_ERROR: &str =
    "Could not save shortcuts. Check that the app can write to its settings folder.";

fn defaults() -> Bindings {
    BTreeMap::from([
        (Action::Screenshot, Some("CmdOrCtrl+Shift+2".into())),
        (Action::Display, None),
        (Action::Record, Some("CmdOrCtrl+Shift+6".into())),
        (Action::Replay, Some("CmdOrCtrl+Shift+7".into())),
        (Action::ToggleReplay, None),
    ])
}

// Accept a single canonical spelling and order. The physical key, not the
// character produced by Shift or Option, is shared with the webview.
fn valid_key(binding: &str) -> bool {
    if !binding.is_ascii() || binding.len() > 40 {
        return false;
    }
    let mut key = binding;
    for prefix in ["CmdOrCtrl+", "Control+", "Alt+", "Shift+"] {
        if prefix == "Control+" && !cfg!(target_os = "macos") {
            continue;
        }
        key = key.strip_prefix(prefix).unwrap_or(key);
    }
    let common = matches!(
        binding,
        "CmdOrCtrl+A"
            | "CmdOrCtrl+C"
            | "CmdOrCtrl+V"
            | "CmdOrCtrl+X"
            | "CmdOrCtrl+Z"
            | "CmdOrCtrl+Y"
            | "CmdOrCtrl+Q"
            | "CmdOrCtrl+W"
            | "CmdOrCtrl+R"
            | "CmdOrCtrl+S"
            | "CmdOrCtrl+Shift+Z"
            | "Alt+F4"
    );
    let alpha = key.len() == 1
        && key
            .bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit());
    let function = key.strip_prefix('F').is_some_and(|number| {
        !number.starts_with('0') && number.parse::<u8>().is_ok_and(|n| (1..=24).contains(&n))
    });
    let print_screen = !cfg!(target_os = "macos") && key == "PrintScreen";
    !common
        && (function || print_screen || (alpha && key != binding && !binding.starts_with("Shift+")))
        && binding.parse::<Shortcut>().is_ok()
}

fn validate(bindings: &Bindings) -> Cmd<()> {
    if !bindings.keys().eq(defaults().keys()) {
        return Err("Supply all five shortcut actions.".into());
    }
    let mut seen = BTreeSet::new();
    for key in bindings.values().flatten() {
        if !valid_key(key) {
            return Err(INVALID.into());
        }
        if !seen.insert(key) {
            return Err("Each action needs a different shortcut.".into());
        }
    }
    Ok(())
}

fn read(file: &Path) -> Option<Bindings> {
    let meta = fs::symlink_metadata(file).ok()?;
    if !meta.is_file() || meta.len() > 2048 {
        return None;
    }
    let parsed = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
    validate(&parsed).ok()?;
    Some(parsed)
}

fn write(file: &Path, bindings: &Bindings) -> anyhow::Result<()> {
    let parent = file.parent().ok_or_else(|| anyhow::anyhow!(SAVE_ERROR))?;
    private_dir(parent)?;
    let temp = parent.join(format!(".{}.tmp", random_name()?));
    let mut output = private_file(&temp)?;
    let result = (|| {
        output.write_all(&serde_json::to_vec(bindings)?)?;
        output.sync_all()?;
        drop(output);
        fs::rename(&temp, file)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

fn global_keys(entries: &ShortcutMap) -> BTreeSet<&str> {
    entries
        .values()
        .filter(|e| e.global)
        .filter_map(|e| e.binding.as_deref())
        .collect()
}

// Save and publish one complete assignment. Keep all accelerator grabs shared
// by the two maps, including swaps. A key claimed by another application still
// works in the focused window. A duplicate inside Stillcut is an error.
fn replace(
    current: &mut ShortcutMap,
    bindings: Bindings,
    register: impl Fn(&str) -> bool,
    unregister: impl Fn(&str) -> bool,
    save: impl FnOnce(&Bindings) -> Cmd<()>,
) -> Cmd<()> {
    validate(&bindings)?;
    let old = global_keys(current);
    let next: ShortcutMap = bindings
        .iter()
        .map(|(&action, binding)| {
            let global = binding
                .as_deref()
                .is_some_and(|key| old.contains(key) || register(key));
            (
                action,
                Entry {
                    binding: binding.clone(),
                    global,
                },
            )
        })
        .collect();
    let new = global_keys(&next);
    let mut removed = BTreeSet::new();
    let commit = || -> Cmd<()> {
        for &key in old.difference(&new) {
            if !unregister(key) {
                return Err("The system could not release a shortcut. Try again.".into());
            }
            removed.insert(key.to_owned());
        }
        save(&bindings)
    };
    if let Err(error) = commit() {
        for key in new.difference(&old) {
            unregister(key);
        }
        for entry in current.values_mut() {
            if let Some(key) = &entry.binding
                && removed.contains(key)
            {
                entry.global = register(key);
            }
        }
        return Err(error);
    }
    *current = next;
    Ok(())
}

#[derive(Default)]
struct Active {
    map: ShortcutMap,
    editing_until: Option<Instant>,
    held: BTreeSet<u32>,
}

pub(crate) struct Registry {
    live: Mutex<Active>,
    system: bool,
    persistent: bool,
}

impl Registry {
    fn new(system: bool, persistent: bool) -> Self {
        Self {
            live: Mutex::default(),
            system,
            persistent,
        }
    }

    #[cfg(debug_assertions)]
    pub(crate) fn isolated() -> Self {
        let registry = Self::new(false, false);
        let mut active = registry.live.lock().unwrap();
        replace(&mut active.map, defaults(), |_| false, |_| true, |_| Ok(())).unwrap();
        drop(active);
        registry
    }
}

fn dispatch(app: &AppHandle, binding: &str, id: u32, state: ShortcutState) {
    let registry = app.state::<Registry>();
    let Ok(mut live) = registry.live.try_lock() else {
        return;
    };
    if state == ShortcutState::Released {
        live.held.remove(&id);
        return;
    }
    if !live.held.insert(id) {
        return;
    }
    if live
        .editing_until
        .is_some_and(|until| Instant::now() < until)
    {
        drop(live);
        let _ = app.emit_to("main", "stillcut-shortcut-input", binding);
        return;
    }
    let event = live.map.iter().find_map(|(action, entry)| {
        (entry.global && entry.binding.as_deref() == Some(binding)).then_some(action.event())
    });
    drop(live);
    if let Some(action) = event {
        // The X11 event thread also services registration requests. It must
        // not block on window APIs while the UI updates its shortcuts.
        let host = app.clone();
        let _ = app.run_on_main_thread(move || super::action(&host, action));
    }
}

fn configure(app: &AppHandle, bindings: Bindings, persist: bool) -> Cmd<ShortcutMap> {
    let registry = app.state::<Registry>();
    // Plugin calls can dispatch to the main thread. Its event callbacks only
    // try-lock the state so they can never block registration or file I/O.
    let mut live = registry.live.try_lock().map_err(|_| BUSY)?;
    live.held.clear();
    live.editing_until = None;
    replace(
        &mut live.map,
        bindings,
        |binding| {
            if !registry.system {
                return false;
            }
            let plugin = app.global_shortcut();
            let key = binding.to_owned();
            plugin.is_registered(binding)
                || plugin
                    .on_shortcut(binding, move |host, shortcut, event| {
                        dispatch(host, &key, shortcut.id(), event.state());
                    })
                    .is_ok()
        },
        |binding| !registry.system || app.global_shortcut().unregister(binding).is_ok(),
        |bindings| {
            if persist && registry.persistent {
                let folder = app.path().app_config_dir().map_err(|_| SAVE_ERROR)?;
                write(&folder.join("shortcuts.json"), bindings).map_err(|_| SAVE_ERROR)?;
            }
            Ok(())
        },
    )?;
    Ok(live.map.clone())
}

pub(super) fn install(app: &AppHandle) {
    let bindings = app
        .path()
        .app_config_dir()
        .ok()
        .and_then(|folder| read(&folder.join("shortcuts.json")))
        .unwrap_or_else(defaults);
    app.manage(Registry::new(!crate::capture::wayland(), true));
    if let Err(err) = configure(app, bindings, false) {
        eprintln!("Could not load Stillcut shortcuts: {err}");
    }
}

#[tauri::command]
pub(crate) fn active_shortcuts(registry: State<'_, Registry>) -> Cmd<ShortcutMap> {
    let live = registry.live.try_lock().map_err(|_| BUSY)?;
    Ok(live.map.clone())
}

#[tauri::command]
pub(crate) async fn set_shortcuts(app: AppHandle, bindings: Bindings) -> Cmd<ShortcutMap> {
    tauri::async_runtime::spawn_blocking(move || configure(&app, bindings, true))
        .await
        .map_err(|_| SAVE_ERROR)?
}

// Registered global accelerators may not generate a DOM key event. Forward
// only these existing bindings to the focused shortcut editor while it listens.
// Never install a keyboard hook or listen to arbitrary system keystrokes.
#[tauri::command]
pub(crate) fn shortcut_capture(registry: State<'_, Registry>, active: bool) -> Cmd<()> {
    let mut live = registry.live.try_lock().map_err(|_| BUSY)?;
    live.editing_until = active.then(|| Instant::now() + Duration::from_secs(30));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn canonical_keys_are_portable_and_cannot_replace_typing() {
        for key in [
            "CmdOrCtrl+Shift+2",
            "Alt+K",
            "CmdOrCtrl+Alt+Shift+8",
            "F8",
            "Shift+F12",
        ] {
            assert!(valid_key(key), "{key}");
        }
        assert_eq!(valid_key("Control+Alt+M"), cfg!(target_os = "macos"));
        assert_eq!(valid_key("PrintScreen"), !cfg!(target_os = "macos"));
        assert_eq!(valid_key("Alt+PrintScreen"), !cfg!(target_os = "macos"));
        for key in [
            "",
            "a",
            "K",
            "Shift+Q",
            "Ctrl+C",
            "CmdOrCtrl+V",
            "CmdOrCtrl+Q",
            "Alt+F4",
            "CmdOrCtrl+CmdOrCtrl+K",
            "Shift+Alt+K",
            "Alt+Digit0",
            "Alt+k",
            "Alt+K+Q",
            "Control",
            "Escape",
            "Alt+Escape",
            "Alt+F01",
            "F25",
            "Fn+7",
            "Alt+é",
        ] {
            assert!(!valid_key(key), "{key}");
        }
        let profile = defaults();
        assert_eq!(
            profile[&Action::Replay].as_deref(),
            Some("CmdOrCtrl+Shift+7")
        );
        assert_eq!(profile[&Action::Display], None);
        assert_eq!(profile[&Action::ToggleReplay], None);
        for action in profile.keys() {
            assert_eq!(serde_json::to_value(action).unwrap(), action.event());
        }
    }

    #[test]
    fn conflicting_or_incomplete_edits_leave_registration_untouched() {
        let mut current = ShortcutMap::new();
        replace(
            &mut current,
            defaults(),
            |_| true,
            |_| unreachable!(),
            |_| Ok(()),
        )
        .unwrap();
        let original = current.clone();
        let mut bad = defaults();
        bad.insert(Action::Display, bad[&Action::Record].clone());
        for attempt in [bad, BTreeMap::new()] {
            assert!(
                replace(
                    &mut current,
                    attempt,
                    |_| unreachable!(),
                    |_| unreachable!(),
                    |_| unreachable!()
                )
                .is_err()
            );
            assert_eq!(current, original);
        }
    }

    #[test]
    fn swaps_reuse_grabs_and_unavailable_bindings_work_locally() {
        let mut current = ShortcutMap::new();
        replace(
            &mut current,
            defaults(),
            |_| true,
            |_| unreachable!(),
            |_| Ok(()),
        )
        .unwrap();
        let mut changed = defaults();
        let first = changed[&Action::Screenshot].clone();
        changed.insert(Action::Screenshot, changed[&Action::Record].clone());
        changed.insert(Action::Record, first.clone());
        changed.insert(Action::Display, Some("Alt+M".to_string()));
        changed.insert(Action::ToggleReplay, Some("F8".to_string()));
        changed.insert(Action::Replay, None);
        replace(
            &mut current,
            changed,
            |key| match key {
                "Alt+M" => false,
                "F8" => true,
                _ => panic!("A shared shortcut was registered twice"),
            },
            |key| {
                assert_eq!(key, "CmdOrCtrl+Shift+7");
                true
            },
            |_| Ok(()),
        )
        .unwrap();
        assert_eq!(current[&Action::Record].binding, first);
        assert!(current[&Action::ToggleReplay].global);
        assert!(!current[&Action::Display].global);
        assert_eq!(current[&Action::Display].binding.as_deref(), Some("Alt+M"));
        assert!(!current[&Action::Replay].global);
        assert_eq!(current[&Action::Replay].binding, None);
        let mut fixture = ShortcutMap::new();
        replace(
            &mut fixture,
            defaults(),
            |_| false,
            |_| unreachable!(),
            |_| Ok(()),
        )
        .unwrap();
        assert!(fixture.values().all(|item| !item.global));
    }

    #[test]
    fn failed_commit_restores_all_previously_registered_keys() {
        let mut current = ShortcutMap::new();
        let keys = RefCell::new(BTreeSet::new());
        let add = |key: &str| keys.borrow_mut().insert(key.to_owned());
        let remove = |key: &str| keys.borrow_mut().remove(key);
        replace(&mut current, defaults(), add, remove, |_| Ok(())).unwrap();
        let original = current.clone();
        let before = keys.borrow().clone();
        let mut changed = defaults();
        changed.insert(Action::Screenshot, Some("Alt+N".into()));
        changed.insert(Action::Record, None);
        assert!(
            replace(&mut current, changed.clone(), add, remove, |_| Err(
                "Write failed".into()
            ))
            .is_err()
        );
        assert_eq!(current, original);
        assert_eq!(*keys.borrow(), before);
        assert!(
            replace(
                &mut current,
                changed,
                add,
                |key| key != "CmdOrCtrl+Shift+6" && remove(key),
                |_| unreachable!()
            )
            .is_err()
        );
        assert_eq!(current, original);
        assert_eq!(*keys.borrow(), before);
    }

    #[test]
    fn persisted_keys_survive_relaunch_and_reset_without_persisting_scope() {
        let dir = std::env::temp_dir().join(random_name().unwrap());
        let path = dir.join("shortcuts.json");
        let mut bindings = defaults();
        bindings.insert(Action::Replay, None);
        bindings.insert(Action::Display, Some("Alt+P".into()));
        write(&path, &bindings).unwrap();
        assert_eq!(read(&path), Some(bindings));
        assert!(!fs::read_to_string(&path).unwrap().contains("global"));
        write(&path, &defaults()).unwrap();
        assert_eq!(read(&path), Some(defaults()));
        fs::write(&path, "{}").unwrap();
        assert!(read(&path).is_none());
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
