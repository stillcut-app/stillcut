//! Plain text notices written by the host. This read-only HTTP API has no
//! influence on the desktop updater, its version checks or its signing key.
use crate::{App, error, rand_str};
use anyhow::{Result, ensure};
use axum::{Json, extract::State};
use serde::{Deserialize, Serialize};
use std::fs::{File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::path::Path;

const LIMIT: usize = 64 * 1024;
const NAME: &str = "changelog.json";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Entry {
    version: String,
    date: String,
    title: String,
    changes: Vec<String>,
}

fn read(mut source: impl Read) -> Result<Vec<Entry>> {
    let mut bytes = Vec::new();
    source
        .by_ref()
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= LIMIT, "Changelog exceeds 64 KiB");
    let entries: Vec<Entry> = serde_json::from_slice(&bytes)?;
    ensure!(entries.len() <= 40, "Keep at most 40 entries");
    let valid = |text: &str, max: usize| {
        !text.trim().is_empty()
            && text.chars().count() <= max
            && !text.chars().any(|c| c.is_control())
    };
    for entry in &entries {
        ensure!(
            valid(&entry.version, 32)
                && entry
                    .version
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b)),
            "Use a short version or label"
        );
        let d = entry.date.as_bytes();
        ensure!(
            d.len() == 10
                && d.iter().enumerate().all(|(i, b)| if i == 4 || i == 7 {
                    *b == b'-'
                } else {
                    b.is_ascii_digit()
                }),
            "Use YYYY-MM-DD dates"
        );
        let month: usize = entry.date[5..7].parse()?;
        let year: u32 = entry.date[..4].parse()?;
        let day: u8 = entry.date[8..].parse()?;
        let leap =
            year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
        let lengths = [
            0,
            31,
            if leap { 29 } else { 28 },
            31,
            30,
            31,
            30,
            31,
            31,
            30,
            31,
            30,
            31,
        ];
        ensure!(
            day >= 1 && day <= *lengths.get(month).unwrap_or(&0),
            "Invalid date"
        );
        ensure!(
            valid(&entry.title, 96),
            "Include a plain-text title up to 96 characters"
        );
        ensure!(
            (1..=16).contains(&entry.changes.len()) && entry.changes.iter().all(|s| valid(s, 360)),
            "Use 1 to 16 changes of up to 360 characters"
        );
    }
    ensure!(
        serde_json::to_vec(&entries)?.len() <= LIMIT,
        "Changelog exceeds 64 KiB"
    );
    Ok(entries)
}

fn current(path: &Path) -> Result<Vec<Entry>> {
    match File::open(path.join(NAME)) {
        Ok(file) => read(file),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.into()),
    }
}

pub fn publish(path: &Path, from: Option<String>) -> Result<()> {
    let entries = match from.as_deref() {
        None => {
            println!("{}", serde_json::to_string_pretty(&current(path)?)?);
            return Ok(());
        }
        Some("-") => read(std::io::stdin().lock())?,
        Some(name) => read(File::open(name)?)?,
    };
    let tmp = path.join(format!(".notes-{}", rand_str::<10>()));
    let mut file = OpenOptions::new().create_new(true).write(true).open(&tmp)?;
    let commit = || -> Result<()> {
        file.write_all(&serde_json::to_vec(&entries)?)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, path.join(NAME))?;
        Ok(())
    };
    if let Err(e) = commit() {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    println!("Published {} entries", entries.len());
    Ok(())
}

pub async fn list(State(app): State<App>) -> error::Result<Json<Vec<Entry>>> {
    tokio::task::spawn_blocking(move || current(&app.cfg.data))
        .await
        .map_err(|_| error::busy())?
        .map(Json)
        .map_err(|_| error::busy())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_plain_text() {
        let note =
            r#"[{"version":"2.2.0","date":"2024-02-29","title":"Update","changes":["Sample"]}]"#;
        assert!(read(note.as_bytes()).is_ok());
        assert!(read(note.replace("2024", "2023").as_bytes()).is_err());
        assert!(read(note.replace("Sample", "").as_bytes()).is_err());
        assert!(read(note.replace("version", "url").as_bytes()).is_err());
        assert!(read(&vec![b' '; LIMIT + 1][..]).is_err());
    }
}
