//! Rolling segments never enter the webview's asset scope. Only a completed
//! save crosses into projects/. A tiny receipt survives an interrupted UI
//! handoff so the next launch can finish indexing the clip.
use super::{Chunk, backend};
use crate::files::{private_dir, private_file, random_name, remove_if_present};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Clone)]
pub(super) struct Store {
    pool: PathBuf,
    inbox: PathBuf,
    projects: PathBuf,
}

fn token(id: &str) -> bool {
    id.len() == 22
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

fn now() -> Result<f64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs_f64())
}

#[derive(Clone, Serialize, Debug)]
pub(crate) struct Saved {
    pub id: String,
    pub path: PathBuf,
    pub seconds: f64,
    pub created: f64,
}

pub(super) struct Spool {
    pub root: PathBuf,
    pub chunks: PathBuf,
}
impl Drop for Spool {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

impl Store {
    pub fn new(base: &Path) -> Result<Self> {
        let pool = base.join("replay-buffer");
        let inbox = base.join("replay-inbox");
        let projects = base.join("projects");
        for dir in [&pool, &inbox, &projects] {
            private_dir(dir)?;
        }
        Ok(Self {
            pool,
            inbox,
            projects,
        })
    }

    // Only the primary, single-instance process calls this during startup.
    pub fn sweep(&self) -> Result<()> {
        for entry in fs::read_dir(&self.pool)?.flatten() {
            if entry.file_name().to_str().is_some_and(token) && entry.file_type()?.is_dir() {
                fs::remove_dir_all(entry.path())?;
            }
        }
        Ok(())
    }

    pub fn start(&self) -> Result<Spool> {
        let root = self.pool.join(random_name()?);
        fs::create_dir(&root)?;
        let spool = Spool {
            chunks: root.join("parts"),
            root,
        };
        private_dir(&spool.root)?;
        private_dir(&spool.chunks)?;
        Ok(spool)
    }

    pub fn save(&self, spool: &Spool, chunks: &[Chunk], end: f64, seconds: u32) -> Result<Saved> {
        let id = random_name()?;
        let output = spool.root.join(format!("{id}.mp4"));
        let save = || -> Result<Saved> {
            let duration = backend::assemble(chunks, &output, end, seconds)?;
            self.commit(&id, &output, duration)
        };
        let result = save();
        if result.is_err() {
            let _ = remove_if_present(&output);
        }
        result
    }

    fn commit(&self, id: &str, output: &Path, seconds: f64) -> Result<Saved> {
        ensure!(
            token(id) && seconds.is_finite() && seconds > 0. && seconds <= 310.,
            "Could not finish the replay."
        );
        let meta = fs::symlink_metadata(output)?;
        ensure!(
            meta.is_file() && meta.len() > 0,
            "The replay has no video yet."
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(output, fs::Permissions::from_mode(0o600))?;
        }
        let path = self.projects.join(format!("{id}.mp4"));
        ensure!(!path.try_exists()?, "Replay file already exists.");
        let created = now()?;
        let receipt = self.inbox.join(id);
        let mut f = private_file(&receipt)?;
        let record = || -> Result<()> {
            serde_json::to_writer(&mut f, &(seconds, created))?;
            f.flush()?;
            f.sync_all()?;
            drop(f);
            // Both directories live under the same local app data root.
            fs::rename(output, &path)
                .context("Could not move the finished replay into the library.")?;
            Ok(())
        };
        if let Err(e) = record() {
            let _ = remove_if_present(&receipt);
            return Err(e);
        }
        Ok(Saved {
            id: id.to_owned(),
            path,
            seconds,
            created,
        })
    }

    pub fn pending(&self) -> Result<Vec<Saved>> {
        let mut saved = Vec::new();
        for entry in fs::read_dir(&self.inbox)?.flatten() {
            let name = entry.file_name();
            let Some(id) = name.to_str().filter(|v| token(v)) else {
                continue;
            };
            if !entry.file_type()?.is_file() || entry.metadata()?.len() > 256 {
                continue;
            }
            let path = self.projects.join(format!("{id}.mp4"));
            // A receipt can predate the final rename by a few milliseconds.
            // Never remove it here while a writer could still own it.
            if !fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && m.len() > 0) {
                continue;
            }
            let Ok(bytes) = fs::read(entry.path()) else {
                continue;
            };
            let Ok((seconds, created)) = serde_json::from_slice::<(f64, f64)>(&bytes) else {
                continue;
            };
            if seconds.is_finite()
                && seconds > 0.
                && seconds <= 310.
                && created.is_finite()
                && created > 0.
            {
                saved.push(Saved {
                    id: id.to_string(),
                    path,
                    seconds,
                    created,
                });
            }
        }
        saved.sort_by(|a, b| a.created.total_cmp(&b.created));
        Ok(saved)
    }

    pub fn ack(&self, id: &str) -> Result<()> {
        ensure!(token(id), "Invalid replay reference.");
        remove_if_present(&self.inbox.join(id))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_saved_replay_survives_a_restart_and_ack() {
        let dir = std::env::temp_dir().join(random_name().unwrap());
        let store = Store::new(&dir).unwrap();
        let spool = store.start().unwrap();
        fs::write(spool.chunks.join("buffer.mp4"), b"unsaved").unwrap();
        let id = random_name().unwrap();
        let out = spool.root.join("export.mp4");
        fs::write(&out, b"saved").unwrap();
        assert!(store.commit("../", &out, 10.).is_err());
        assert!(store.commit(&id, &out, 0.).is_err());
        let saved = store.commit(&id, &out, 10.25).unwrap();
        let other = store.pool.join("other");
        fs::create_dir(&other).unwrap();
        let reopened = Store::new(&dir).unwrap();
        reopened.sweep().unwrap();
        assert!(!spool.root.exists() && other.exists());
        let pending = reopened.pending().unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].seconds, 10.25);
        assert_eq!(pending[0].id, id);
        assert!(store.ack("../").is_err());
        store.ack(&id).unwrap();
        assert!(store.pending().unwrap().is_empty());
        assert_eq!(fs::read(saved.path).unwrap(), b"saved");
        fs::remove_dir_all(dir).unwrap();
    }
}
