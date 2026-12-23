//! Application tokens are distinct from browser/device sessions. A token can
//! never pair a device, mint another key, change permissions or erase a library.
use crate::{
    App, Clock, db,
    error::*,
    hash,
    library::{self, Session},
    rand_str,
    storage::{ITEM_COLUMNS, Item},
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

pub async fn access(a: &App, headers: &HeaderMap, scope: &'static str) -> Result<Session> {
    let Some(raw) = headers.get(header::AUTHORIZATION) else {
        return library::session(a, headers).await;
    };
    let raw = raw
        .to_str()
        .ok()
        .and_then(|s| s.strip_prefix("Bearer sc_"))
        .filter(|v| v.len() == 43)
        .ok_or_else(auth)?;
    let token = hash(&format!("sc_{raw}"));
    db(a,move|c|{
        let owner=c.query_row("UPDATE api_keys SET last_used=?1 WHERE token=?2 AND expires>?1 AND scope=?3 RETURNING owner",
            params![Clock::now(),token,scope],|r|r.get::<_,String>(0)).optional()?
            .ok_or(Error(StatusCode::UNAUTHORIZED,"Use an active API key with the required permission."))?;
        Ok(Session{owner,token})
    }).await
}

pub fn active(c: &Connection, user: &Session) -> Result<()> {
    let ok=c.query_row("SELECT EXISTS(SELECT 1 FROM sessions WHERE token=?1 AND owner=?2 AND expires>?3 UNION ALL SELECT 1 FROM api_keys WHERE token=?1 AND owner=?2 AND expires>?3)",
        params![user.token,user.owner,Clock::now()],|r|r.get::<_,bool>(0))?;
    if !ok {
        return Err(auth());
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct KeyInput {
    label: String,
    scope: String,
    days: u32,
}

pub async fn issue(
    State(a): State<App>,
    h: HeaderMap,
    Json(input): Json<KeyInput>,
) -> Result<(StatusCode, Json<Value>)> {
    let user = library::session(&a, &h).await?;
    if !matches!(input.scope.as_str(), "projects" | "upload" | "read")
        || !(1..=365).contains(&input.days)
    {
        return Err(bad(
            "Choose one permission and a lifetime between 1 and 365 days.",
        ));
    }
    let label = library::title(&input.label)?;
    if label.is_empty() || label.chars().count() > 60 {
        return Err(bad("Provide a short name for this API key."));
    }
    db(&a,move|c|{
        active(c,&user)?;
        let now=Clock::now();
        if c.query_row("SELECT COUNT(*) FROM api_keys WHERE owner=? AND expires>?",params![user.owner,now],|r|r.get::<_,u32>(0))?>=20{
            return Err(bad("Remove an unused key before creating another one."))
        }
        let raw=format!("sc_{}",rand_str::<32>());
        let id=rand_str::<16>();
        let expires=now+i64::from(input.days)*86400;
        c.execute("INSERT INTO api_keys(token,id,owner,label,scope,created,expires) VALUES (?,?,?,?,?,?,?)",params![hash(&raw),id,user.owner,label,input.scope,now,expires])?;
        Ok((StatusCode::CREATED,Json(json!({"id":id,"token":raw,"expires":expires}))))
    }).await
}
pub async fn list(State(a): State<App>, h: HeaderMap) -> Result<Json<Vec<Value>>> {
    let user = library::session(&a, &h).await?;
    db(&a,move|c|{
        let mut query=c.prepare("SELECT id,label,scope,created,expires,last_used FROM api_keys WHERE owner=? AND expires>? ORDER BY created DESC,rowid DESC")?;
        let rows=query.query_map(params![user.owner,Clock::now()],|r|Ok(json!({
            "id":r.get::<_,String>(0)?,"label":r.get::<_,String>(1)?,"scope":r.get::<_,String>(2)?,"created":r.get::<_,i64>(3)?,
            "expires":r.get::<_,i64>(4)?,"lastUsed":r.get::<_,Option<i64>>(5)?
        })))?.collect::<rusqlite::Result<_>>()?;
        Ok(Json(rows))
    }).await
}
pub async fn revoke(
    State(a): State<App>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode> {
    let user = library::session(&a, &h).await?;
    db(&a, move |c| {
        if c.execute(
            "DELETE FROM api_keys WHERE id=? AND owner=?",
            params![id, user.owner],
        )? == 0
        {
            return Err(missing());
        }
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}
pub async fn items(State(a): State<App>, h: HeaderMap) -> Result<Json<Vec<Item>>> {
    let user = access(&a, &h, "read").await?;
    db(&a,move|c|{
        let mut query=c.prepare(&format!("SELECT {ITEM_COLUMNS} FROM items WHERE owner=? AND (expires IS NULL OR expires>?) ORDER BY created DESC,rowid DESC"))?;
        let rows=query.query_map(params![user.owner,Clock::now()],Item::read)?.collect::<rusqlite::Result<_>>()?;
        Ok(Json(rows))
    }).await
}
