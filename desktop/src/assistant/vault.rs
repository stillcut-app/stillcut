//! The only file on disk is a random, non-secret installation UUID. Even pending
//! registrations and account labels stay in the OS credential store.
use crate::Cmd;
use keyring::v1::{Entry, Error};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use uuid::Uuid;
use zeroize::{ZeroizeOnDrop, Zeroizing};

const SERVICE: &str = "app.stillcut.desktop.chatgpt";
const ROOT: &str = "profiles-v1";
const STORE_ERROR: &str = "Unlock your system credential store and reopen Stillcut to use ChatGPT.";

// Keep binary entries under Windows Credential Manager's 2560-byte limit.
// Other platforms usually need just one entry, even with multiple accounts.
const PART_SIZE: usize = if cfg!(windows) { 2048 } else { 16 * 1024 };
const MAX_PARTS: usize = 256;
pub(super) const MAX_ACCOUNTS: usize = 8;

#[derive(Serialize, Deserialize, ZeroizeOnDrop)]
pub(super) struct Session {
    pub access: String,
    pub refresh: String,
    pub identity: String,
    pub scopes: String,
    pub expires: u64,
    pub renewable_until: u64,
    pub earliest_refresh: u64,
}

impl Session {
    pub fn connected(&self, now: u64) -> bool {
        self.expires > now || (!self.refresh.is_empty() && self.renewable_until > now)
    }

    pub fn sharing(&self, now: u64) -> bool {
        self.connected(now)
            && !self.access.is_empty()
            && self
                .scopes
                .split_ascii_whitespace()
                .any(|s| s == "chatgpt.tokens.use.direct")
    }
}

#[derive(Serialize, Deserialize)]
pub(super) struct Profile {
    pub id: String,
    pub client: String,
    pub subject: String,
    pub nickname: String,
    pub session: Option<Session>,
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Accounts {
    pub selected: Option<String>,
    pub pending: Option<String>,
    pub profiles: Vec<Profile>,
}

impl Accounts {
    pub fn lookup(&self, id: Option<&str>) -> Option<usize> {
        let id = id.or(self.selected.as_deref())?;
        self.profiles.iter().position(|p| p.id == id)
    }
}

trait Store {
    fn get(&self, key: &str) -> Cmd<Option<Zeroizing<Vec<u8>>>>;
    fn set(&self, key: &str, data: &[u8]) -> Cmd<()>;
    fn remove(&self, key: &str) -> Cmd<()>;
}

struct System(Uuid);

impl System {
    fn entry(&self, key: &str) -> Cmd<Entry> {
        Entry::new(SERVICE, &format!("{}-{key}", self.0)).map_err(|_| STORE_ERROR.into())
    }
}

impl Store for System {
    fn get(&self, key: &str) -> Cmd<Option<Zeroizing<Vec<u8>>>> {
        match self.entry(key)?.get_secret() {
            Ok(raw) => Ok(Some(Zeroizing::new(raw))),
            Err(Error::NoEntry) => Ok(None),
            Err(_) => Err(STORE_ERROR.into()),
        }
    }

    fn set(&self, key: &str, data: &[u8]) -> Cmd<()> {
        self.entry(key)?
            .set_secret(data)
            .map_err(|_| STORE_ERROR.into())
    }

    fn remove(&self, key: &str) -> Cmd<()> {
        match self.entry(key)?.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(_) => Err(STORE_ERROR.into()),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy)]
struct Parts {
    generation: Uuid,
    count: usize,
}

impl Parts {
    fn key(&self, part: usize) -> String {
        format!("{}-{part}", self.generation)
    }

    fn clear(&self, store: &impl Store) -> Cmd<()> {
        let mut failed = false;
        for i in 0..self.count {
            failed |= store.remove(&self.key(i)).is_err();
        }
        if failed {
            Err("Could not remove older ChatGPT credentials. Check your system credential store and disconnect Stillcut in ChatGPT settings.".into())
        } else {
            Ok(())
        }
    }
}

pub(super) struct Vault {
    pub host: Uuid,
    pub accounts: Accounts,
    parts: Option<Parts>,
}

impl Vault {
    pub async fn open(path: PathBuf, create: bool) -> Cmd<Option<Self>> {
        tauri::async_runtime::spawn_blocking(move || {
            let Some(host) = host_id(path, create)? else {
                return Ok(None);
            };
            let store = System(host);
            let result = read(&store)?;
            let (accounts, parts) = match result {
                Some(loaded) => loaded,
                None if !create => return Ok(None),
                None => {
                    let accounts = Accounts::default();
                    // Confirm storage works before asking for authorization.
                    let parts = replace(&store, None, &encode(&accounts)?)?;
                    (accounts, parts)
                }
            };
            Ok(Some(Self {
                host,
                accounts,
                parts,
            }))
        })
        .await
        .map_err(|_| STORE_ERROR)?
    }

    pub async fn save(&mut self) -> Cmd<()> {
        let data = encode(&self.accounts)?;
        let host = self.host;
        let old = self.parts;
        self.parts =
            tauri::async_runtime::spawn_blocking(move || replace(&System(host), old, &data))
                .await
                .map_err(|_| STORE_ERROR)??;
        Ok(())
    }
}

fn host_id(path: PathBuf, create: bool) -> Cmd<Option<Uuid>> {
    use std::{
        fs,
        io::{ErrorKind, Write},
    };
    match fs::read_to_string(&path) {
        Ok(value) => Uuid::parse_str(value.trim())
            .ok()
            .filter(|id| id.get_version_num() == 4)
            .map(Some)
            .ok_or_else(|| "The Stillcut ChatGPT installation identifier is invalid.".into()),
        Err(e) if e.kind() == ErrorKind::NotFound && !create => Ok(None),
        Err(e) if e.kind() == ErrorKind::NotFound => {
            let id = Uuid::new_v4();
            fs::create_dir_all(path.parent().ok_or(STORE_ERROR)?).map_err(|_| STORE_ERROR)?;
            let mut file = fs::File::create_new(&path).map_err(|_| STORE_ERROR)?;
            if write!(file, "{id}").and_then(|_| file.sync_all()).is_err() {
                drop(file);
                let _ = fs::remove_file(path);
                return Err(STORE_ERROR.into());
            }
            Ok(Some(id))
        }
        Err(_) => Err(STORE_ERROR.into()),
    }
}

fn encode(accounts: &Accounts) -> Cmd<Zeroizing<Vec<u8>>> {
    serde_json::to_vec(accounts)
        .map(Zeroizing::new)
        .map_err(|_| STORE_ERROR.into())
}

fn read(store: &impl Store) -> Cmd<Option<(Accounts, Option<Parts>)>> {
    let Some(raw) = store.get(ROOT)? else {
        return Ok(None);
    };
    let (data, parts) = if let Ok(parts) = serde_json::from_slice::<Parts>(&raw) {
        if !(1..=MAX_PARTS).contains(&parts.count) {
            return Err(STORE_ERROR.into());
        }
        let mut buf = Zeroizing::new(Vec::new());
        for i in 0..parts.count {
            let part = store.get(&parts.key(i))?.ok_or(STORE_ERROR)?;
            if part.len() > PART_SIZE {
                return Err(STORE_ERROR.into());
            }
            buf.extend_from_slice(&part);
        }
        (buf, Some(parts))
    } else {
        (raw, None)
    };
    let accounts = serde_json::from_slice(&data).map_err(|_| STORE_ERROR)?;
    Ok(Some((accounts, parts)))
}

// Each update is committed by replacing ROOT last. A failed write cannot mix
// freshly rotated credentials with a previous access token or another profile.
fn replace(store: &impl Store, old: Option<Parts>, raw: &[u8]) -> Cmd<Option<Parts>> {
    let new = if raw.len() <= PART_SIZE {
        store.set(ROOT, raw)?;
        None
    } else {
        let group = Parts {
            generation: Uuid::new_v4(),
            count: raw.len().div_ceil(PART_SIZE),
        };
        if group.count > MAX_PARTS {
            return Err("ChatGPT credentials exceeded the secure storage limit.".into());
        }
        let pointer = serde_json::to_vec(&group).map_err(|_| STORE_ERROR)?;
        let write = raw
            .chunks(PART_SIZE)
            .enumerate()
            .try_for_each(|(n, chunk)| store.set(&group.key(n), chunk))
            .and_then(|_| store.set(ROOT, &pointer));
        if let Err(error) = write {
            let _ = group.clear(store);
            return Err(error);
        }
        Some(group)
    };
    if let Some(previous) = old {
        previous.clear(store)?;
    }
    Ok(new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        cell::{Cell, RefCell},
        collections::BTreeMap,
    };
    #[derive(Default)]
    struct Memory {
        rows: RefCell<BTreeMap<String, Vec<u8>>>,
        reject_commit: Cell<bool>,
    }
    impl Store for Memory {
        fn set(&self, key: &str, data: &[u8]) -> Cmd<()> {
            assert!(data.len() <= PART_SIZE);
            if self.reject_commit.get() && key == ROOT {
                return Err("busy".into());
            }
            self.rows.borrow_mut().insert(key.into(), data.to_vec());
            Ok(())
        }
        fn get(&self, key: &str) -> Cmd<Option<Zeroizing<Vec<u8>>>> {
            Ok(self.rows.borrow().get(key).cloned().map(Zeroizing::new))
        }
        fn remove(&self, key: &str) -> Cmd<()> {
            self.rows.borrow_mut().remove(key);
            Ok(())
        }
    }
    #[test]
    fn protected_updates_fail_closed_and_cleanup_old_chunks() {
        let db = Memory::default();
        let initial = Accounts {
            pending: Some("a".repeat(PART_SIZE * 2)),
            ..Default::default()
        };
        let part = replace(&db, None, &encode(&initial).unwrap()).unwrap();
        assert_eq!(db.rows.borrow().len(), 4);
        db.reject_commit.set(true);
        assert!(replace(&db, part, &encode(&initial).unwrap()).is_err());
        assert_eq!(db.rows.borrow().len(), 4);
        assert_eq!(read(&db).unwrap().unwrap().0.pending, initial.pending);
        db.reject_commit.set(false);
        replace(&db, part, &encode(&Accounts::default()).unwrap()).unwrap();
        assert_eq!(db.rows.borrow().len(), 1);
        assert!(read(&db).unwrap().unwrap().0.pending.is_none());
    }
}
