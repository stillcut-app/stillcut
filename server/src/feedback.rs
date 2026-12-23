//! Feedback is opt-in. The browser generates an independent random key for
//! each link on first interaction. A GET never creates a session or identity.
use crate::{App, Clock, db, error::*, hash, library, rand_str, storage};
use axum::{
    Json,
    extract::{Path, State},
    http::HeaderMap,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub enum Change {
    Comment { text: String, time: Option<f64> },
    React { value: Option<String> },
    Delete { comment: String },
}

fn visitor(h: &HeaderMap, id: &str) -> Option<String> {
    h.get("x-stillcut-feedback")
        .and_then(|v| v.to_str().ok())
        .filter(|s| s.len() == 36 && s.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-'))
        .map(|s| hash(&format!("{id}/{s}")))
}

pub async fn read(
    State(app): State<App>,
    Path(id): Path<String>,
    h: HeaderMap,
) -> Result<Json<Value>> {
    handle(app, id, h, None).await
}
pub async fn write(
    State(app): State<App>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(change): Json<Change>,
) -> Result<Json<Value>> {
    handle(app, id, h, Some(change)).await
}

async fn handle(app: App, id: String, h: HeaderMap, change: Option<Change>) -> Result<Json<Value>> {
    if !storage::valid_id(&id) {
        return Err(missing());
    }
    let visitor = visitor(&h, &id);
    let account = library::session(&app, &h).await.ok();
    db(&app,move |sql|{
        let tx=sql.transaction()?;
        let item=storage::load(&tx,&id)?;
        if !item.feedback{return Err(missing())}
        let owner=if let Some(s)=account{
            tx.query_row("SELECT owner=? AND EXISTS(SELECT 1 FROM sessions WHERE token=? AND expires>?) FROM items WHERE id=?",
                params![s.owner,s.token,Clock::now(),id],|r|r.get::<_,bool>(0))?
        }else{false};
        if let Some(change)=change{
            let author=visitor.as_deref().ok_or_else(||bad("Enable browser storage and try again."))?;
            apply(&tx,&item,change,author,owner)?;
        }
        let comments=tx.prepare("SELECT id,message,stamp,created,author=? FROM comments WHERE item=? ORDER BY created,rowid")?
            .query_map(params![visitor,id],|r|{
                let own=r.get::<_,Option<bool>>(4)?.unwrap_or(false);
                Ok(json!({"id":r.get::<_,String>(0)?,"text":r.get::<_,String>(1)?,"time":r.get::<_,Option<f64>>(2)?,
                    "created":r.get::<_,i64>(3)?,"mine":own,"removable":own||owner}))
            })?.collect::<rusqlite::Result<Vec<_>>>()?;
        let reactions=tx.prepare("SELECT reaction,count(*) FROM reactions WHERE item=? GROUP BY reaction")?
            .query_map([&id],|r|Ok((r.get::<_,String>(0)?,Value::from(r.get::<_,i64>(1)?))))?
            .collect::<rusqlite::Result<serde_json::Map<String,Value>>>()?;
        let current:Option<String>=tx.query_row("SELECT reaction FROM reactions WHERE item=? AND author=?",params![id,visitor],|r|r.get(0)).optional()?;
        tx.commit()?;
        Ok(Json(json!({"comments":comments,"reactions":reactions,"current":current})))
    }).await
}

fn apply(
    tx: &Connection,
    item: &storage::Item,
    change: Change,
    author: &str,
    owner: bool,
) -> Result<()> {
    let id = &item.id;
    match change {
        Change::Comment { text, time } => {
            if time.is_some_and(|s| {
                !item.video || !s.is_finite() || !(0.0..=item.duration).contains(&s)
            }) {
                return Err(bad("Choose a time inside this recording."));
            }
            let text = text.trim();
            if !(1..=600).contains(&text.chars().count())
                || text
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
            {
                return Err(bad("Enter a comment of up to 600 characters."));
            }
            let count: i64 =
                tx.query_row("SELECT COUNT(*) FROM comments WHERE item=?", [id], |r| {
                    r.get(0)
                })?;
            if count >= 100 {
                return Err(bad("This capture has reached its comment limit."));
            }
            tx.execute(
                "INSERT INTO comments (id,item,author,message,stamp,created) VALUES(?,?,?,?,?,?)",
                params![rand_str::<12>(), id, author, text, time, Clock::now()],
            )?;
        }
        Change::React { value } => {
            if let Some(v) = value {
                if !matches!(v.as_str(), "like" | "love" | "celebrate" | "funny" | "idea") {
                    return Err(bad("Unknown reaction."));
                }
                let max:bool=tx.query_row("SELECT count(*)>=10000 AND count(*) FILTER(WHERE author=?)=0 FROM reactions WHERE item=?",params![author,id],|r|r.get(0))?;
                if max {
                    return Err(bad("This capture has reached its reaction limit."));
                }
                tx.execute("INSERT INTO reactions VALUES(?,?,?) ON CONFLICT(item,author) DO UPDATE SET reaction=excluded.reaction",params![id,author,v])?;
            } else {
                tx.execute(
                    "DELETE FROM reactions WHERE item=? AND author=?",
                    params![id, author],
                )?;
            }
        }
        Change::Delete { comment } => {
            if tx.execute(
                "DELETE FROM comments WHERE id=? AND item=? AND (author=? OR ?)",
                params![comment, id, author, owner],
            )? == 0
            {
                return Err(missing());
            }
        }
    }
    Ok(())
}
