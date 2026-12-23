use super::Chunk;
use anyhow::{Result, ensure};
use std::{collections::VecDeque, fs, path::Path, sync::Arc};

// Includes all retained closed segments. A separate watchdog accounts for
// the encoder's open file and any segments still in use by the save worker.
pub(super) const LIMIT: u64 = 512 << 20;
const MAX_PARTS: usize = 640;

pub(super) struct Part {
    pub chunk: Chunk,
    bytes: u64,
}
impl Drop for Part {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.chunk.path);
    }
}

pub(super) struct Buffer {
    parts: VecDeque<Arc<Part>>,
    pub bytes: u64,
    pub seconds: u32,
}

impl Buffer {
    pub fn new(seconds: u32) -> Self {
        Self {
            parts: VecDeque::new(),
            bytes: 0,
            seconds,
        }
    }

    pub fn push(&mut self, chunk: Chunk, root: &Path) -> Result<()> {
        ensure!(
            chunk.path.parent() == Some(root)
                && chunk.start.is_finite()
                && chunk.end.is_finite()
                && chunk.start >= 0.
                && chunk.end > chunk.start
                && self.parts.back().is_none_or(|p| p.chunk.end < chunk.end)
                && self.parts.iter().all(|p| p.chunk.path != chunk.path),
            "The recorder returned an invalid replay interval."
        );
        let meta = fs::symlink_metadata(&chunk.path)?;
        ensure!(
            meta.is_file() && meta.len() > 0 && meta.len() <= LIMIT,
            "The replay segment was empty or too large."
        );
        let bytes = meta.len();
        self.bytes += bytes;
        self.parts.push_back(Arc::new(Part { chunk, bytes }));
        self.trim(0.);
        Ok(())
    }

    pub fn trim(&mut self, now: f64) {
        let start = now - f64::from(self.seconds);
        while self.bytes > LIMIT
            || self.parts.len() > MAX_PARTS
            || self.parts.front().is_some_and(|p| p.chunk.end <= start)
        {
            if let Some(old) = self.parts.pop_front() {
                self.bytes -= old.bytes;
            } else {
                break;
            }
        }
    }

    pub fn end(&self) -> f64 {
        self.parts.back().map(|p| p.chunk.end).unwrap_or_default()
    }

    pub fn available(&self) -> f64 {
        self.parts
            .front()
            .map(|p| (self.end() - p.chunk.start).min(f64::from(self.seconds)))
            .unwrap_or_default()
    }

    // Arc holds a read lease. A concurrent save can finish even if the
    // main buffer advances or the user switches it off during export.
    pub fn snapshot(&self, end: f64) -> Result<Vec<Arc<Part>>> {
        let start = (end - f64::from(self.seconds)).max(0.);
        let selected = self
            .parts
            .iter()
            .filter(|p| p.chunk.start < end && p.chunk.end > start)
            .cloned()
            .collect::<Vec<_>>();
        ensure!(
            !selected.is_empty(),
            "Replay is warming up. Try again in a moment."
        );
        Ok(selected)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::random_name;
    fn add(buf: &mut Buffer, root: &Path, index: u32, bytes: u64) {
        let path = root.join(format!("{index}.mp4"));
        fs::File::create(&path).unwrap().set_len(bytes).unwrap();
        let start = index as f64;
        buf.push(
            Chunk {
                path,
                start,
                end: start + 1.,
            },
            root,
        )
        .unwrap();
    }
    #[test]
    fn keeps_only_the_requested_tail_and_protects_in_flight_saves() {
        let root = std::env::temp_dir().join(random_name().unwrap());
        fs::create_dir(&root).unwrap();
        let mut buf = Buffer::new(15);
        for i in 0..31 {
            add(&mut buf, &root, i, 10);
        }
        buf.trim(30.5);
        assert_eq!(buf.bytes, 160);
        assert_eq!(buf.available(), 15.);
        let parts = buf.snapshot(30.5).unwrap();
        assert_eq!(parts[0].chunk.start, 15.);
        assert_eq!(parts.last().unwrap().chunk.end, 31.);
        assert_eq!(buf.snapshot(30.).unwrap().len(), 15);
        let retained = root.join("15.mp4");
        buf.trim(90.);
        assert_eq!(buf.bytes, 0);
        assert!(retained.exists());
        drop(parts);
        assert!(!retained.exists());
        assert!(buf.snapshot(0.).is_err());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        fs::remove_dir(root).unwrap();
    }
    #[test]
    fn evicts_by_byte_budget_and_rejects_repeated_or_unrelated_paths() {
        let root = std::env::temp_dir().join(random_name().unwrap());
        fs::create_dir(&root).unwrap();
        let mut buf = Buffer::new(120);
        add(&mut buf, &root, 0, 1);
        // Model already-used space without writing a large file on a runner.
        buf.bytes = LIMIT;
        add(&mut buf, &root, 1, 1);
        assert_eq!(buf.parts.len(), 1);
        assert!(!root.join("0.mp4").exists());
        for path in [root.join("1.mp4"), root.join("child/another.mp4")] {
            assert!(
                buf.push(
                    Chunk {
                        path,
                        start: 2.,
                        end: 3.
                    },
                    &root
                )
                .is_err()
            );
        }
        drop(buf);
        fs::remove_dir(root).unwrap();
    }
}
