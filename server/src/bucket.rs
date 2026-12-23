//! S3-compatible private object storage. Browsers and desktop clients can
//! write only a fixed-size staging object. Durable keys and read access always
//! remain behind the application's session, expiry and revocation checks.
use crate::{App, Clock, db, error::*, hash, library, rand_str, storage};
use anyhow::{Context, ensure};
use axum::{
    Json,
    body::Body,
    extract::State,
    http::{HeaderMap, Method, Request, StatusCode, header},
    response::{IntoResponse, Response},
};
use reqwest::{Client, redirect::Policy};
use rusqlite::{Connection, OptionalExtension, params};
use rusty_s3::{Bucket, Credentials, S3Action, UrlStyle};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{env, path::Path, time::Duration};
use tokio::{fs::File, io::AsyncWriteExt};
use tokio_util::io::ReaderStream;
use tower::ServiceExt;
use tower_http::services::ServeFile;
use url::Url;

const TTL: i64 = 900;
const IO_TTL: Duration = Duration::from_secs(600);
const OCTETS: &str = "application/octet-stream";
pub struct Store {
    client: Client,
    bucket: Bucket,
    credentials: Credentials,
    backend: String,
    pub origin: String,
}
fn provider_error() -> Error {
    Error(
        StatusCode::BAD_GATEWAY,
        "Object storage didn't respond as expected. Check the bucket connection and retry.",
    )
}
fn config_value(name: &str) -> String {
    env::var(format!("STILLCUT_{name}"))
        .unwrap_or_default()
        .trim()
        .to_owned()
}

impl Store {
    pub fn from_env() -> anyhow::Result<Option<Self>> {
        let endpoint = config_value("S3_ENDPOINT");
        let account = config_value("R2_ACCOUNT_ID");
        let name = config_value("S3_BUCKET");
        let id = config_value("S3_ACCESS_KEY_ID");
        let key = config_value("S3_SECRET_ACCESS_KEY");
        let mut region = config_value("S3_REGION");
        if [&endpoint, &account, &name, &id, &key]
            .iter()
            .all(|s| s.is_empty())
        {
            return Ok(None);
        }
        ensure!(
            !id.is_empty() && !key.is_empty(),
            "Set STILLCUT_S3_ACCESS_KEY_ID and STILLCUT_S3_SECRET_ACCESS_KEY."
        );
        ensure!(
            (3..=63).contains(&name.len())
                && !name.contains("..")
                && name
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b".-".contains(&b))
                && !name.starts_with(['.', '-'])
                && !name.ends_with(['.', '-']),
            "Check STILLCUT_S3_BUCKET."
        );
        if region.is_empty() {
            region = "auto".into()
        }
        let endpoint = if !account.is_empty() {
            ensure!(
                endpoint.is_empty()
                    && account.len() == 32
                    && account.bytes().all(|c| c.is_ascii_hexdigit()),
                "Use one 32-digit STILLCUT_R2_ACCOUNT_ID or a custom STILLCUT_S3_ENDPOINT."
            );
            format!("https://{account}.r2.cloudflarestorage.com")
        } else {
            endpoint
        };
        let origin = crate::config::origin(&endpoint)
            .context("Set an HTTPS storage origin without a path.")?
            .0;
        let bucket = Bucket::new(Url::parse(&origin)?, UrlStyle::Path, name.clone(), region)?;
        let backend = hash(&format!("{origin}/{name}"));
        let credentials = Credentials::new(id, key);
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(12))
            .timeout(Duration::from_secs(1800))
            .redirect(Policy::none())
            .build()?;
        Ok(Some(Self {
            client,
            bucket,
            credentials,
            backend,
            origin,
        }))
    }
    fn upload_url(&self, key: &str, bytes: u64) -> Url {
        let mut action = self.bucket.put_object(Some(&self.credentials), key);
        action
            .headers_mut()
            .insert("content-length", bytes.to_string());
        action.headers_mut().insert("content-type", OCTETS);
        action.sign(Duration::from_secs(TTL as u64))
    }
    async fn save(&self, key: &str, file: &Path) -> Result<()> {
        let src = File::open(file).await?;
        let size = src.metadata().await?.len();
        let body = reqwest::Body::wrap_stream(ReaderStream::with_capacity(src, 128 * 1024));
        let res = self
            .client
            .put(self.upload_url(key, size))
            .header(header::CONTENT_TYPE, OCTETS)
            .header(header::CONTENT_LENGTH, size)
            .body(body)
            .send()
            .await
            .map_err(|_| provider_error())?;
        if !res.status().is_success() {
            return Err(provider_error());
        }
        Ok(())
    }
    async fn read(&self, key: &str, head: bool, headers: &HeaderMap) -> Result<reqwest::Response> {
        let url = if head {
            self.bucket
                .head_object(Some(&self.credentials), key)
                .sign(IO_TTL)
        } else {
            self.bucket
                .get_object(Some(&self.credentials), key)
                .sign(IO_TTL)
        };
        let mut req = if head {
            self.client.head(url)
        } else {
            self.client.get(url)
        };
        for name in [
            header::RANGE,
            header::IF_RANGE,
            header::IF_NONE_MATCH,
            header::IF_MODIFIED_SINCE,
        ] {
            if let Some(value) = headers.get(&name) {
                if name == header::RANGE && value.as_bytes().contains(&b',') {
                    return Err(Error(
                        StatusCode::RANGE_NOT_SATISFIABLE,
                        "Use one byte range.",
                    ));
                }
                req = req.header(name, value)
            }
        }
        let res = req.send().await.map_err(|_| provider_error())?;
        match res.status() {
            StatusCode::OK
            | StatusCode::PARTIAL_CONTENT
            | StatusCode::RANGE_NOT_SATISFIABLE
            | StatusCode::NOT_MODIFIED => Ok(res),
            StatusCode::NOT_FOUND => Err(missing()),
            _ => Err(provider_error()),
        }
    }
    async fn delete(&self, key: &str) -> Result<()> {
        let url = self
            .bucket
            .delete_object(Some(&self.credentials), key)
            .sign(IO_TTL);
        let res = self
            .client
            .delete(url)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|_| provider_error())?;
        if res.status().is_success() || res.status() == StatusCode::NOT_FOUND {
            Ok(())
        } else {
            Err(provider_error())
        }
    }
}

fn object_key(category: &str, id: &str, name: &str) -> String {
    format!("stillcut/v1/{category}/{id}/{name}")
}

#[derive(Deserialize)]
pub struct Start {
    bytes: u64,
    purpose: String,
}

pub async fn begin(
    State(a): State<App>,
    headers: HeaderMap,
    Json(input): Json<Start>,
) -> Result<Json<Value>> {
    let user = crate::keys::access(
        &a,
        &headers,
        if input.purpose == "media" {
            "upload"
        } else {
            "projects"
        },
    )
    .await?;
    let store = a
        .cfg
        .bucket
        .as_ref()
        .ok_or_else(|| bad("Direct uploads are not configured here."))?;
    let bytes = input.bytes;
    if bytes == 0 || bytes > a.cfg.max_upload {
        return Err(too_large());
    }
    if !matches!(input.purpose.as_str(), "media" | "projects") {
        return Err(bad("Invalid upload destination."));
    }
    let ticket = rand_str::<16>();
    let path = object_key("staging", &ticket, "source");
    let expires = Clock::now() + TTL;
    let ctx = a.clone();
    let backend = store.backend.clone();
    let key = path.clone();
    let token = ticket.clone();
    db(&a,move|c|{
        let tx=c.transaction()?;
        let (count,pending):(u32,u64)=tx.query_row("SELECT COUNT(*),coalesce(SUM(bytes),0) FROM object_uploads WHERE owner=? AND expires>? AND claimed=0",params![user.owner,Clock::now()],|r|Ok((r.get(0)?,r.get(1)?)))?;
        if count>=6{return Err(busy())}
        storage::check_storage(&tx,&ctx,&user.owner,bytes+pending)?;
        tx.execute("INSERT INTO object_uploads(id,session,owner,bytes,purpose,expires) VALUES (?,?,?,?,?,?)",
            params![token,user.token,user.owner,bytes,input.purpose,expires])?;
        // Schedule another delete after the signed PUT expires, even if a
        // client retries it after the first object has already been consumed.
        tx.execute("INSERT INTO bucket_files VALUES (?,?,'staging',?,?)",params![key,token,backend,expires+1800])?;
        tx.commit()?;Ok(())
    }).await?;
    Ok(Json(
        json!({"ticket":ticket,"url":store.upload_url(&path,bytes).as_str(),"contentType":OCTETS,"expires":expires}),
    ))
}

pub async fn receive(
    a: &App,
    user: &library::Session,
    ticket: String,
    purpose: &'static str,
    file: &Path,
) -> Result<()> {
    let store = a.cfg.bucket.as_ref().ok_or_else(provider_error)?;
    if !storage::valid_id(&ticket) {
        return Err(missing());
    }
    let path = object_key("staging", &ticket, "source");
    let user = user.clone();
    let size=db(a,move|c|{
        c.query_row("UPDATE object_uploads SET claimed=1 WHERE id=? AND session=? AND owner=? AND purpose=? AND expires>? AND claimed=0 RETURNING bytes",
            params![ticket,user.token,user.owner,purpose,Clock::now()],|r|r.get::<_,u64>(0))
            .optional()?.ok_or_else(||bad("This upload expired or has already been used. Try again."))
    }).await?;
    let mut res = store.read(&path, false, &HeaderMap::new()).await?;
    if size > a.cfg.max_upload || res.content_length() != Some(size) {
        return Err(bad("The object size does not match the selected file."));
    }
    let mut sink = File::create(file).await?;
    let mut written = 0;
    while let Some(chunk) = res.chunk().await.map_err(|_| provider_error())? {
        written += chunk.len() as u64;
        if written > size {
            return Err(too_large());
        }
        sink.write_all(&chunk).await?;
    }
    if written != size {
        return Err(bad("The bucket returned an incomplete file."));
    }
    sink.flush().await?;
    let _ = store.delete(&path).await;
    Ok(())
}

// Track pending remote writes before sending any bytes. Failure, cancellation
// or a process crash leaves a bounded cleanup task instead of an orphan.
pub async fn save(
    a: &App,
    category: &'static str,
    id: &str,
    root: &Path,
    names: &[&str],
) -> Result<()> {
    let Some(store) = &a.cfg.bucket else {
        return Ok(());
    };
    let keys = names
        .iter()
        .map(|name| object_key(category, id, name))
        .collect::<Vec<_>>();
    let object = id.to_owned();
    let backend = store.backend.clone();
    db(a, move |c| {
        let tx = c.transaction()?;
        for key in keys {
            tx.execute(
                "INSERT INTO bucket_files VALUES(?,?,?,?,?)",
                params![key, object, category, backend, Clock::now() + 7200],
            )?;
        }
        tx.commit()?;
        Ok(())
    })
    .await?;
    for name in names {
        store
            .save(&object_key(category, id, name), &root.join(name))
            .await?;
    }
    Ok(())
}

pub fn commit(c: &Connection, app: &App, category: &str, id: &str, root: &Path) -> Result<()> {
    if app.cfg.bucket.is_some() {
        if c.execute(
            "UPDATE bucket_files SET remove_after=NULL WHERE category=? AND object_id=?",
            params![category, id],
        )? == 0
        {
            return Err(provider_error());
        }
    } else {
        std::fs::rename(root, app.cfg.data.join(category).join(id))?;
    }
    Ok(())
}

pub async fn serve(
    a: &App,
    category: &'static str,
    id: &str,
    name: &str,
    mime: &'static str,
    req: Request<Body>,
) -> Result<Response> {
    let key = object_key(category, id, name);
    let lookup = key.clone();
    let backend = db(a, move |c| {
        Ok(c.query_row(
            "SELECT backend FROM bucket_files WHERE key=? AND remove_after IS NULL",
            [lookup],
            |r| r.get::<_, String>(0),
        )
        .optional()?)
    })
    .await?;
    let mut response = if let Some(provider) = backend {
        let store = a
            .cfg
            .bucket
            .as_ref()
            .filter(|s| s.backend == provider)
            .ok_or_else(provider_error)?;
        let head = req.method() == Method::HEAD;
        let res = store.read(&key, head, req.headers()).await?;
        let mut response = Response::builder().status(res.status());
        for h in [
            header::CONTENT_LENGTH,
            header::CONTENT_RANGE,
            header::ACCEPT_RANGES,
            header::ETAG,
            header::LAST_MODIFIED,
        ] {
            if let Some(value) = res.headers().get(&h) {
                response = response.header(h, value)
            }
        }
        let body = if head || !res.status().is_success() {
            Body::empty()
        } else {
            Body::from_stream(res.bytes_stream())
        };
        response.body(body)?
    } else {
        ServeFile::new(a.cfg.data.join(category).join(id).join(name))
            .oneshot(req)
            .await?
            .into_response()
    };
    response
        .headers_mut()
        .insert(header::CONTENT_TYPE, header::HeaderValue::from_static(mime));
    Ok(response)
}

pub async fn prune(a: &App) -> Result<()> {
    let Some(store) = &a.cfg.bucket else {
        return Ok(());
    };
    let backend = store.backend.clone();
    let now = Clock::now();
    let keys=db(a,move|c|{
        c.execute("DELETE FROM object_uploads WHERE expires<=?",[now])?;
        Ok(c.prepare("SELECT key FROM bucket_files WHERE backend=? AND remove_after<=? ORDER BY remove_after LIMIT 128")?
          .query_map(params![backend,now],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?)
    }).await?;
    for key in keys {
        store.delete(&key).await?;
        db(a, move |c| {
            c.execute(
                "DELETE FROM bucket_files WHERE key=? AND remove_after<=?",
                params![key, now],
            )?;
            Ok(())
        })
        .await?;
    }
    Ok(())
}
