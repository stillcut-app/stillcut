//! Public, opt-in text belonging to a particular rendered recording.
//! The private project, edit history and source transcript are never queried.
use crate::{App, db, error::*, rand_str, storage};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

const MAX_BYTES: usize = 512 * 1024;
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Guide {
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<String>,
    chapters: Vec<Chapter>,
    cues: Vec<Cue>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Chapter {
    time: f64,
    title: String,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Cue {
    start: f64,
    end: f64,
    text: String,
}

impl Guide {
    fn validate(&mut self, duration: f64) -> Result<()> {
        if self.chapters.len() > 100 || self.cues.len() > 3000 {
            return Err(bad("Use up to 100 chapters and 3,000 transcript lines."));
        }
        let mut previous = -1.;
        for chapter in &mut self.chapters {
            if !(0.0..duration).contains(&chapter.time) || chapter.time <= previous {
                return Err(bad(
                    "Give each chapter a different time in ascending order inside this recording.",
                ));
            }
            chapter.title = crate::library::title(&chapter.title)?;
            previous = chapter.time;
        }
        let mut last = 0.;
        for cue in &mut self.cues {
            // MP4 time bases can round the final frame down by a few ms.
            if !(last..duration).contains(&cue.start)
                || !cue.end.is_finite()
                || cue.end <= cue.start
                || cue.end > duration + 0.12
            {
                return Err(bad(
                    "Use increasing, non-overlapping lines timed to the shared recording.",
                ));
            }
            cue.end = cue.end.min(duration);
            let line = cue.text.trim();
            if line.is_empty()
                || line.chars().count() > 512
                || line.chars().any(|c| {
                    (c.is_control() && !matches!(c, '\n' | '\t' | '\r'))
                        || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
                })
            {
                return Err(bad("Use plain text with up to 512 characters per line."));
            }
            cue.text = line.to_string();
            last = cue.end;
        }
        Ok(())
    }

    /// Called only after the owner check, in the same transaction as link changes.
    pub fn save(
        mut self,
        sql: &Connection,
        app: &App,
        owner: &str,
        item: &mut storage::Item,
    ) -> Result<()> {
        if !item.video {
            return Err(bad("Chapters and transcripts are for videos."));
        }
        if self.revision != item.guide_revision {
            return Err(Error(
                StatusCode::CONFLICT,
                "The chapters or transcript changed on another device. Reopen this link before saving.",
            ));
        }
        self.validate(item.duration)?;
        let id = &item.id;
        // The transaction rolls back the deletion if the new version exceeds a limit.
        sql.execute("DELETE FROM guides WHERE item=?", [id])?;
        item.guide_revision = None;
        if self.chapters.is_empty() && self.cues.is_empty() {
            return Ok(());
        }
        self.revision = Some(rand_str::<12>());
        let bytes = serde_json::to_vec(&self)?;
        if bytes.len() > MAX_BYTES {
            return Err(bad("Keep the transcript and chapters under 512 KiB."));
        }
        storage::check_update(sql, app, owner, bytes.len() as u64)?;
        sql.execute(
            "INSERT INTO guides (item,revision,body) VALUES(?,?,?)",
            params![id, self.revision, bytes],
        )?;
        item.guide_revision = self.revision;
        Ok(())
    }
}

pub async fn read(State(app): State<App>, Path(id): Path<String>) -> Result<Json<Guide>> {
    if !storage::valid_id(&id) {
        return Err(missing());
    }
    db(&app, move |sql| {
        let item = storage::load(sql, &id)?;
        if item.guide_revision.is_none() {
            return Err(missing());
        }
        let bytes: Vec<u8> =
            sql.query_row("SELECT body FROM guides WHERE item=?", [id], |row| {
                row.get(0)
            })?;
        Ok(Json(serde_json::from_slice(&bytes)?))
    })
    .await
}
