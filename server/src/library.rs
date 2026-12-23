use crate::{
    App, Clock, db,
    error::*,
    hash, rand_str,
    storage::{self, ITEM_COLUMNS, Item, SESSION_AGE},
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Clone)]
pub struct Session {
    pub owner: String,
    pub token: String,
}

fn cookie(h: &HeaderMap, secure: bool) -> Option<String> {
    let name = if secure {
        "__Host-stillcut"
    } else {
        "stillcut"
    };
    h.get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|s| s.trim().split_once('='))
        .find(|(k, v)| *k == name && v.len() == 43)
        .map(|p| p.1.into())
}
fn make_cookie(raw: &str, secure: bool) -> String {
    let name = if secure {
        "__Host-stillcut"
    } else {
        "stillcut"
    };
    format!(
        "{name}={raw}; Path=/; Max-Age={}; HttpOnly; SameSite=Lax{}",
        if raw.is_empty() { 0 } else { SESSION_AGE },
        if secure { "; Secure" } else { "" }
    )
}
fn lookup(sql: &Connection, token: &str) -> Result<Option<String>> {
    Ok(sql
        .query_row(
            "SELECT owner FROM sessions WHERE token=? AND expires>?",
            params![token, Clock::now()],
            |r| r.get(0),
        )
        .optional()?)
}
pub async fn session(app: &App, h: &HeaderMap) -> Result<Session> {
    let token = hash(&cookie(h, app.cfg.secure).ok_or_else(auth)?);
    // A login in another tab can change the browser cookie between reviewing a
    // capture and sending its bytes. Bind the upload to the reviewed device.
    let device = h.get("x-stillcut-device").cloned();
    db(app, move |c| {
        let (owner, current): (String, String) = c
            .query_row(
                "SELECT owner,id FROM sessions WHERE token=? AND expires>?",
                params![token, Clock::now()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or_else(auth)?;
        if device.is_some_and(|expected| expected.as_bytes() != current.as_bytes()) {
            return Err(Error(
                StatusCode::CONFLICT,
                "The active library changed. Review your capture before sharing.",
            ));
        }
        Ok(Session { owner, token })
    })
    .await
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Open {
    access_key: String,
    device: String,
    code: String,
}

fn device_name(v: &str) -> String {
    let clean: String = v
        .trim()
        .chars()
        .filter(|ch| !ch.is_control())
        .take(50)
        .collect();
    if clean.is_empty() {
        "This device".into()
    } else {
        clean
    }
}

async fn init(a: App, h: HeaderMap, opts: Open, linking: bool) -> Result<Response> {
    let secure = a.cfg.secure;
    let current = cookie(&h, secure);
    let allowed = a.cfg.access_key.is_empty() || hash(&opts.access_key) == hash(&a.cfg.access_key);
    let (info,raw)=db(&a,move|sql|{
        let tx=sql.transaction()?;
        let now=Clock::now();
        let mut raw=current.unwrap_or_default();
        let existing=lookup(&tx,&hash(&raw))?;
        let owner=if linking{
            let code=opts.code.trim().replace(' ',"");
            let pair:Option<String>=tx.query_row("SELECT owner FROM pairs WHERE token=? AND expires>?",params![hash(&code),now],|r|r.get(0)).optional()?;
            let paired=pair.ok_or_else(||bad("That code is invalid or expired. Get a fresh code on the other device."))?;
            if let Some(old)=existing.as_ref(){
                if old==&paired{return Err(bad("This device is already linked to that library."));}
                if tx.query_row("SELECT EXISTS(SELECT 1 FROM items WHERE owner=?1 UNION ALL SELECT 1 FROM projects WHERE owner=?1 UNION ALL SELECT 1 FROM api_keys WHERE owner=?1)",[old],|r|r.get::<_,bool>(0))?{
                    return Err(bad("This device already has shared captures, cloud projects or API keys. Unlink it or clear its library before connecting."));
                }
                tx.execute("DELETE FROM sessions WHERE token=?",[hash(&raw)])?;
            }
            if tx.query_row("SELECT count(*) FROM sessions WHERE owner=?",[&paired],|r|r.get::<_,u32>(0))?>=20{
                return Err(bad("This library has 20 devices. Remove an old device before linking another."));
            }
            tx.execute("DELETE FROM pairs WHERE owner=?",[&paired])?;
            paired
        }else if let Some(id)=&existing{id.clone()}else{
            if !allowed{return Err(Error(StatusCode::UNAUTHORIZED,"Enter the upload key from your server operator."));}
            let id=rand_str::<16>();
            tx.execute("INSERT INTO owners VALUES(?,?)",params![id,now])?;
            id
        };
        if existing.is_none() || linking{
            raw=rand_str::<32>();
            tx.execute("INSERT INTO sessions VALUES(?,?,?,?,?,?)",params![hash(&raw),rand_str::<12>(),owner,device_name(&opts.device),now,now+SESSION_AGE])?;
        }else{
            tx.execute("UPDATE sessions SET expires=? WHERE token=?",params![now+SESSION_AGE,hash(&raw)])?;
        }
        let items=tx.prepare(&format!("SELECT {ITEM_COLUMNS} FROM items WHERE owner=? AND (expires IS NULL OR expires>?) ORDER BY created DESC,rowid DESC"))?
            .query_map(params![owner,now],Item::read)?.collect::<rusqlite::Result<Vec<_>>>()?;
        let devices=tx.prepare("SELECT id,device,created,token=? FROM sessions WHERE owner=? AND expires>? ORDER BY created")?
            .query_map(params![hash(&raw),owner,now],|r|Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"created":r.get::<_,i64>(2)?,"current":r.get::<_,bool>(3)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let (_,used)=storage::usage(&tx,&owner,now)?;
        tx.commit()?;
        Ok((json!({"items":items,"devices":devices,"used":used}),raw))
    }).await?;
    Ok((
        [(header::SET_COOKIE, make_cookie(&raw, secure))],
        Json(info),
    )
        .into_response())
}

pub async fn open(State(a): State<App>, h: HeaderMap, Json(o): Json<Open>) -> Result<Response> {
    init(a, h, o, false).await
}
pub async fn link(State(a): State<App>, h: HeaderMap, Json(o): Json<Open>) -> Result<Response> {
    init(a, h, o, true).await
}

pub async fn pair(State(a): State<App>, h: HeaderMap) -> Result<Json<Value>> {
    let s = session(&a, &h).await?;
    let code = rand_str::<9>();
    let expires = Clock::now() + 600;
    db(&a, move |sql| {
        sql.execute(
            "INSERT OR REPLACE INTO pairs VALUES(?,?,?)",
            params![hash(&code), s.owner, expires],
        )?;
        Ok(Json(json!({"code":code,"expires":expires})))
    })
    .await
}

pub async fn cancel_pair(State(a): State<App>, h: HeaderMap) -> Result<StatusCode> {
    let s = session(&a, &h).await?;
    db(&a, move |sql| {
        sql.execute("DELETE FROM pairs WHERE owner=?", [s.owner])?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

pub async fn revoke(
    State(a): State<App>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response> {
    let s = session(&a, &h).await?;
    let mine = db(&a, move |sql| {
        let tx = sql.transaction()?;
        let n: u32 = tx.query_row(
            "SELECT count(*) FROM sessions WHERE owner=? AND expires>?",
            params![s.owner, Clock::now()],
            |r| r.get(0),
        )?;
        if n < 2 {
            return Err(bad(
                "Link another device before disconnecting the last one.",
            ));
        }
        let current = tx
            .query_row(
                "DELETE FROM sessions WHERE owner=? AND id=? RETURNING token",
                params![s.owner, id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .ok_or_else(missing)?;
        tx.execute("DELETE FROM pairs WHERE owner=?", [s.owner])?;
        tx.commit()?;
        Ok(current == s.token)
    })
    .await?;
    let mut res = Json(json!({"disconnected":mine})).into_response();
    if mine {
        res.headers_mut()
            .insert(header::SET_COOKIE, make_cookie("", a.cfg.secure).parse()?);
    }
    Ok(res)
}

pub fn expiry(value: i64) -> Result<Option<i64>> {
    match value {
        0 => Ok(None),
        3600 | 86400 | 604800 | 2592000 => Ok(Some(Clock::now() + value)),
        _ => Err(bad("Choose an expiry from the list.")),
    }
}
pub fn title(s: &str) -> Result<String> {
    let s = s.trim();
    if s.is_empty()
        || s.chars().count() > 100
        || s.chars()
            .any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
    {
        return Err(bad("Choose a title between 1 and 100 characters."));
    }
    Ok(s.into())
}

#[derive(Deserialize)]
pub struct Update {
    guide: Option<crate::guide::Guide>,
    title: Option<String>,
    ttl: Option<i64>,
    feedback: Option<bool>,
    #[serde(default, rename = "clearFeedback")]
    clear_feedback: bool,
}

pub async fn edit(
    State(a): State<App>,
    h: HeaderMap,
    Path(id): Path<String>,
    Json(update): Json<Update>,
) -> Result<Json<Item>> {
    let s = session(&a, &h).await?;
    let app = a.clone();
    db(&a, move |c| {
        let tx = c.transaction()?;
        let mut info = storage::load(&tx, &id)?;
        if let Some(val) = update.title {
            info.title = title(&val)?;
        }
        if let Some(val) = update.ttl {
            info.expires = expiry(val)?;
        }
        if let Some(val) = update.feedback {
            info.feedback = val;
        }
        if tx.execute(
            "UPDATE items SET title=?,expires=?,feedback=? WHERE id=? AND owner=?
             AND EXISTS (SELECT 1 FROM sessions WHERE token=? AND owner=? AND expires>?)",
            params![
                info.title,
                info.expires,
                info.feedback,
                id,
                s.owner,
                s.token,
                s.owner,
                Clock::now()
            ],
        )? == 0
        {
            return Err(missing());
        }
        if let Some(guide) = update.guide {
            guide.save(&tx, &app, &s.owner, &mut info)?;
        }
        if update.clear_feedback {
            tx.execute("DELETE FROM comments WHERE item=?", [&id])?;
            tx.execute("DELETE FROM reactions WHERE item=?", [&id])?;
        }
        tx.commit()?;
        Ok(Json(info))
    })
    .await
}

pub async fn delete(
    State(a): State<App>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode> {
    let s = session(&a, &h).await?;
    let root = a.cfg.data.clone();
    db(&a, move |c| {
        if c.execute(
            "DELETE FROM items WHERE owner=? AND id=?",
            params![s.owner, id],
        )? == 0
        {
            return Err(missing());
        }
        storage::remove_files(&root, &id);
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

pub async fn erase(State(a): State<App>, h: HeaderMap) -> Result<Response> {
    let s = session(&a, &h).await?;
    let root = a.cfg.data.clone();
    db(&a, move |c| {
        let tx = c.transaction()?;
        let items = tx
            .prepare("SELECT id FROM items WHERE owner=?")?
            .query_map([&s.owner], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let projects = tx
            .prepare("SELECT id FROM projects WHERE owner=?")?
            .query_map([&s.owner], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        tx.execute("DELETE FROM owners WHERE id=?", [s.owner])?;
        tx.commit()?;
        for id in items {
            storage::remove_files(&root, &id);
        }
        for id in projects {
            if storage::valid_id(&id) {
                let _ = std::fs::remove_dir_all(root.join("projects").join(id));
            }
        }
        Ok(())
    })
    .await?;
    Ok((
        [(header::SET_COOKIE, make_cookie("", a.cfg.secure))],
        Json(json!({"deleted":true})),
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validate_title() {
        assert_eq!(title("  café   ").unwrap_or_default(), "café");
        for v in ["", "\n", "evil\u{202e}jpg", "bad\nname"] {
            assert!(title(v).is_err());
        }
    }
    #[test]
    fn expires() {
        assert!(expiry(-1).is_err());
        assert!(expiry(0).is_ok_and(|v| v.is_none()));
        assert!(expiry(86400).is_ok());
    }
}
