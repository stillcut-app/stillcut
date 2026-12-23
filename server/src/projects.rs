//! Private originals are distinct from public renders. Every read, including
//! a byte range, goes through the owning device or its project API key.
use crate::{
    App, Clock, bucket, db,
    error::*,
    keys, library, media, rand_str,
    storage::{self, Work},
};
use axum::{
    Json,
    body::Body,
    extract::{Path, Query, State},
    http::{HeaderMap, Request, StatusCode, header},
    response::Response,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;
use tokio::{fs, io::AsyncReadExt, time::timeout};

const FIELDS: &str = "id,title,kind,mime,bytes,width,height,duration,created,updated,revision";
fn information(r: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,"video":r.get::<_,String>(2)?=="video",
        "mime":r.get::<_,String>(3)?,"bytes":r.get::<_,u64>(4)?,"width":r.get::<_,u32>(5)?,"height":r.get::<_,u32>(6)?,
        "duration":r.get::<_,f64>(7)?,"created":r.get::<_,i64>(8)?,"updated":r.get::<_,i64>(9)?,"revision":r.get::<_,u64>(10)?
    }))
}
fn record(c: &Connection, id: &str, owner: &str) -> Result<Value> {
    let mut value = c
        .query_row(
            &format!("SELECT {FIELDS},doc FROM projects WHERE id=? AND owner=?"),
            params![id, owner],
            |r| Ok((information(r)?, r.get::<_, String>(11)?)),
        )
        .optional()?
        .ok_or_else(missing)?;
    value.0["snapshot"] = serde_json::from_str(&value.1)?;
    Ok(value.0)
}
pub async fn list(State(a): State<App>, h: HeaderMap) -> Result<Json<Vec<Value>>> {
    let s = keys::access(&a, &h, "projects").await?;
    db(&a, move |c| {
        let mut stmt = c.prepare(&format!(
            "SELECT {FIELDS} FROM projects WHERE owner=? ORDER BY updated DESC,rowid DESC"
        ))?;
        let rows = stmt
            .query_map([s.owner], information)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Json(rows))
    })
    .await
}
pub async fn read(
    State(a): State<App>,
    Path(id): Path<String>,
    h: HeaderMap,
) -> Result<Json<Value>> {
    let s = keys::access(&a, &h, "projects").await?;
    db(&a, move |c| Ok(Json(record(c, &id, &s.owner)?))).await
}

pub async fn thumb(
    State(a): State<App>,
    Path(id): Path<String>,
    h: HeaderMap,
) -> Result<Json<Value>> {
    let s = keys::access(&a, &h, "projects").await?;
    db(&a,move|c|{
        let value=c.query_row("SELECT COALESCE(json_extract(doc,'$.thumb'),'') FROM projects WHERE owner=? AND id=?",params![s.owner,id],|r|r.get::<_,String>(0)).optional()?.ok_or_else(missing)?;
        Ok(Json(json!({"thumb":value})))
    }).await
}

pub async fn resolve(a: &App, s: &library::Session, id: &str) -> Result<&'static str> {
    if !storage::valid_id(id) {
        return Err(missing());
    }
    let id = id.to_owned();
    let owner = s.owner.clone();
    db(a, move |c| {
        let mime = c
            .query_row(
                "SELECT mime FROM projects WHERE id=? AND owner=?",
                params![id, owner],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .ok_or_else(missing)?;
        Ok(match mime.as_str() {
            "image/png" => "image/png",
            "image/jpeg" => "image/jpeg",
            "image/webp" => "image/webp",
            "video/mp4" => "video/mp4",
            "video/webm" => "video/webm",
            "video/quicktime" => "video/quicktime",
            _ => return Err(missing()),
        })
    })
    .await
}
pub async fn source(
    State(a): State<App>,
    Path(id): Path<String>,
    req: Request<Body>,
) -> Result<Response> {
    let user = keys::access(&a, req.headers(), "projects").await?;
    let mime = resolve(&a, &user, &id).await?;
    let mut res = bucket::serve(&a, "projects", &id, "source", mime, req).await?;
    res.headers_mut()
        .insert("x-robots-tag", "noindex, noarchive".parse()?);
    Ok(res)
}
async fn detect(path: &std::path::Path, video: bool) -> Result<&'static str> {
    let mut f = fs::File::open(path).await?;
    let mut b = [0u8; 16];
    f.read_exact(&mut b)
        .await
        .map_err(|_| bad("The media is incomplete."))?;
    if video {
        if b.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
            return Ok("video/webm");
        }
        if &b[4..8] == b"ftyp" || &b[4..8] == b"moov" || &b[4..8] == b"wide" {
            return Ok(if &b[8..12] == b"qt  " {
                "video/quicktime"
            } else {
                "video/mp4"
            });
        }
    } else {
        if b.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Ok("image/png");
        }
        if b.starts_with(&[0xff, 0xd8, 0xff]) {
            return Ok("image/jpeg");
        }
        if b.starts_with(b"RIFF") && &b[8..12] == b"WEBP" {
            return Ok("image/webp");
        }
    }
    Err(bad(
        "Cloud originals support PNG, JPEG, WebP, MP4, MOV and WebM files.",
    ))
}

#[derive(Deserialize)]
pub struct Create {
    kind: String,
    ticket: Option<String>,
}
pub async fn create(
    State(a): State<App>,
    Query(q): Query<Create>,
    h: HeaderMap,
    body: Body,
) -> Result<(StatusCode, Json<Value>)> {
    let user = keys::access(&a, &h, "projects").await?;
    let video = match q.kind.as_str() {
        "video" => true,
        "image" => false,
        _ => return Err(bad("Choose image or video.")),
    };
    let title = if let Some(value) = h.get("x-stillcut-name") {
        let raw = B64
            .decode(value.as_bytes())
            .map_err(|_| bad("Invalid title."))?;
        library::title(std::str::from_utf8(&raw).map_err(|_| bad("Invalid title."))?)?
    } else {
        "Untitled".into()
    };
    let len = h
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok()?.parse::<u64>().ok())
        .unwrap_or_default();
    if len > a.cfg.max_upload {
        return Err(too_large());
    }
    let _slot = a.receiving.try_acquire().map_err(|_| busy())?;
    let ctx = a.clone();
    let owner = user.owner.clone();
    db(&a, move |c| {
        storage::check_storage(c, &ctx, &owner, len)?;
        if fs2::available_space(&ctx.cfg.data)? < len + 64 * 1024 * 1024 {
            return Err(Error(
                StatusCode::INSUFFICIENT_STORAGE,
                "The server is out of disk space.",
            ));
        }
        Ok(())
    })
    .await?;
    let work = Work::new(&a.cfg.data).await?;
    let path = work.0.join("source");
    timeout(Duration::from_secs(1800), async {
        if let Some(ticket) = q.ticket {
            bucket::receive(&a, &user, ticket, "projects", &path).await
        } else {
            media::receive(body, &path, a.cfg.max_upload).await
        }
    })
    .await
    .map_err(|_| bad("The upload timed out."))??;
    let mime = detect(&path, video).await?;
    let bytes = fs::metadata(&path).await?.len();
    let job = timeout(Duration::from_secs(160), a.jobs.acquire())
        .await
        .map_err(|_| busy())?
        .map_err(|_| busy())?;
    let probe = media::probe(&a, &path, video).await?;
    drop(job);
    let id = rand_str::<16>();
    bucket::save(&a, "projects", &id, &work.0, &["source"]).await?;
    let ctx = a.clone();
    db(&a,move|c|{
        let now=Clock::now();
        let tx=c.transaction()?;
        keys::active(&tx,&user)?;
        storage::check_storage(&tx,&ctx,&user.owner,bytes+2)?;
        tx.execute("INSERT INTO projects(id,owner,title,kind,mime,bytes,width,height,duration,created,updated) VALUES (?,?,?,?,?,?,?,?,?,?,?)",params![id,user.owner,title,q.kind,mime,bytes,probe.width,probe.height,probe.duration,now,now])?;
        let info=record(&tx,&id,&user.owner)?;
        bucket::commit(&tx,&ctx,"projects",&id,&work.0)?;
        if let Err(e)=tx.commit(){let _=std::fs::remove_dir_all(ctx.cfg.data.join("projects").join(id));return Err(e.into())}
        Ok((StatusCode::CREATED,Json(info)))
    }).await
}

#[derive(Deserialize)]
pub struct Update {
    revision: u64,
    title: Option<String>,
    snapshot: Option<Value>,
}

fn validate(v: &Value) -> Result<String> {
    if !v.is_object() {
        return Err(bad("Expected a project snapshot."));
    }
    if let Some(thumb) = v.get("thumb") {
        let s = thumb.as_str().ok_or_else(|| bad("Invalid thumbnail."))?;
        if s.len() > 420_000 || (!s.is_empty() && !s.starts_with("data:image/jpeg;base64,")) {
            return Err(bad("Use a smaller JPEG for the project preview."));
        }
    }
    if let Some(doc) = v.get("doc") {
        if !doc.is_object() {
            return Err(bad("Expected an editable document."));
        }
        for name in ["annotations", "clips", "zooms", "captions"] {
            if doc
                .get(name)
                .and_then(Value::as_array)
                .is_none_or(|a| a.len() > 4096 || (name == "clips" && a.is_empty()))
            {
                return Err(bad("Check the project tracks."));
            }
        }
        if let Some(img) = doc.pointer("/background/image").and_then(Value::as_str)
            && !matches!(
                img,
                "/glacier.svg"
                    | "/iris.svg"
                    | "/ember.svg"
                    | "/tide.svg"
                    | "/valley.webp"
                    | "/summit.webp"
                    | "/wallpapers/altai.png"
                    | "/wallpapers/icecold.png"
                    | "/wallpapers/honeywave.jpg"
                    | ""
            )
            && ![
                "data:image/jpeg;base64,",
                "data:image/png;base64,",
                "data:image/webp;base64,",
            ]
            .iter()
            .any(|prefix| img.starts_with(prefix))
        {
            return Err(bad("Use a local wallpaper or image in a cloud project."));
        }
    }
    let text = serde_json::to_string(v)?;
    if text.len() > 1_900_000 {
        return Err(bad(
            "This edit is too large to sync. Try a smaller custom background.",
        ));
    }
    Ok(text)
}
pub async fn edit(
    State(a): State<App>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(input): Json<Update>,
) -> Result<Json<Value>> {
    let user = keys::access(&a, &h, "projects").await?;
    let next = input.snapshot.as_ref().map(validate).transpose()?;
    let title = input.title.as_deref().map(library::title).transpose()?;
    let ctx = a.clone();
    db(&a,move|c|{
        let tx=c.transaction()?;
        let (revision,previous):(u64,u64)=tx.query_row("SELECT revision,length(CAST(doc AS BLOB)) FROM projects WHERE owner=? AND id=?",params![user.owner,id],|r|Ok((r.get(0)?,r.get(1)?))).optional()?.ok_or_else(missing)?;
        if revision!=input.revision{return Err(Error(StatusCode::CONFLICT,"A newer version is in the cloud. Open it or save your changes as a new project."))}
        if let Some(text)=&next && text.len() as u64>previous {
            storage::check_update(&tx,&ctx,&user.owner,text.len() as u64-previous)?;
        }
        tx.execute("UPDATE projects SET title=coalesce(?,title),doc=coalesce(?,doc),updated=?,revision=revision+1 WHERE id=?",params![title,next,Clock::now(),id])?;
        let value=record(&tx,&id,&user.owner)?;
        tx.commit()?;Ok(Json(value))
    }).await
}
#[derive(Deserialize)]
pub struct IfCurrent {
    revision: u64,
}
pub async fn delete(
    State(a): State<App>,
    Path(id): Path<String>,
    h: HeaderMap,
    body: axum::body::Bytes,
) -> Result<StatusCode> {
    let user = keys::access(&a, &h, "projects").await?;
    // Missing or malformed media types must never silently discard the revision check.
    let guard = if body.is_empty() {
        None
    } else {
        if !h
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split(';').next())
            .is_some_and(|value| value.trim().eq_ignore_ascii_case("application/json"))
        {
            return Err(bad("Send a project revision as application/json."));
        }
        Some(
            serde_json::from_slice::<IfCurrent>(&body)
                .map_err(|_| bad("Include a valid project revision."))?,
        )
    };
    if !storage::valid_id(&id) {
        return Err(missing());
    }
    let root = a.cfg.data.clone();
    db(&a, move |c| {
        if c.execute(
            "DELETE FROM projects WHERE owner=?1 AND id=?2 AND (?3 IS NULL OR revision=?3)",
            params![user.owner, id, guard.as_ref().map(|g| g.revision)],
        )? == 0
        {
            if guard.is_some()
                && c.query_row(
                    "SELECT EXISTS(SELECT 1 FROM projects WHERE owner=? AND id=?)",
                    params![user.owner, id],
                    |row| row.get::<_, bool>(0),
                )?
            {
                return Err(Error(
                    StatusCode::CONFLICT,
                    "This project changed. Refresh and review the new version before deleting it.",
                ));
            }
            return Err(missing());
        }
        let _ = std::fs::remove_dir_all(root.join("projects").join(id));
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}
