//! Single-origin authenticated API. A separate, credential-free PUT can
//! stream bytes to a presigned object URL approved by that same origin.
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as BASE64};
use futures_util::StreamExt;
use reqwest::{
    Client, Method, RequestBuilder, Response,
    header::{self, HeaderValue},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_util::{io::ReaderStream, sync::CancellationToken};
use url::{Host, Url};

use crate::{
    Cmd,
    files::{Work, private_dir, private_file, random_name, remove_if_present},
    friendly,
};

const DEFAULT_SERVER: &str = "http://127.0.0.1:4123";
const MAX_RESPONSE: usize = 4 << 20;
const MAX_PROJECT_BYTES: u64 = 4 << 30;
const OCTETS: &str = "application/octet-stream";
const TRANSFER_TIMEOUT: Duration = Duration::from_secs(60 * 45);
const API_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone, Serialize, Deserialize)]
struct Settings {
    origin: String,
    #[serde(default)]
    sessions: BTreeMap<String, String>,
    #[serde(skip)]
    needs_reconnect: bool,
}

fn loopback(v: &Url) -> bool {
    match v.host() {
        Some(Host::Domain("localhost")) => true,
        Some(Host::Ipv4(addr)) => addr.is_loopback(),
        Some(Host::Ipv6(addr)) => addr.is_loopback(),
        _ => false,
    }
}

fn normalize(raw: &str) -> Result<String> {
    let v =
        Url::parse(raw.trim()).context("Enter a server address like https://clips.example.org.")?;
    ensure!(
        v.scheme() == "https" || (v.scheme() == "http" && loopback(&v)),
        "Use HTTPS for hosted servers. HTTP is only permitted on this computer."
    );
    ensure!(
        v.has_host()
            && v.path() == "/"
            && v.username().is_empty()
            && v.password().is_none()
            && v.query().is_none()
            && v.fragment().is_none(),
        "Enter only the Stillcut server’s origin, without paths or credentials."
    );
    Ok(v.origin().ascii_serialization())
}

fn valid_id(id: &str, length: usize) -> bool {
    id.len() == length
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

// Keep signed upload tickets and large binary responses out of generic
// webview IPC. Specialized Rust handlers validate both ends of those flows.
fn json_limit(method: &Method, path: &str) -> Result<usize> {
    const JSON: usize = 16 << 10;
    const SNAPSHOT: usize = 2 << 20;
    ensure!(path.len() <= 4096, "Use a Stillcut API path.");
    let parts: Vec<_> = path
        .strip_prefix("/api/")
        .context("Use a Stillcut API path.")?
        .split('/')
        .collect();
    let limit = match (method.as_str(), parts.as_slice()) {
        ("GET", ["config" | "changelog" | "uploads" | "projects" | "keys"])
        | ("POST", ["library" | "pair" | "link" | "reports" | "keys"])
        | ("DELETE", ["library"])
        | ("POST", ["pair", "cancel"]) => JSON,
        ("POST", ["assist", "plan"]) => SNAPSHOT,
        ("DELETE", ["devices", id]) if valid_id(id, 16) => JSON,
        ("GET", ["public" | "projects", id])
        | ("GET", ["projects", id, "thumbnail"])
        | ("DELETE", ["projects" | "keys" | "uploads", id])
        | ("GET", ["public", id, "guide"])
        | ("GET" | "POST", ["public", id, "feedback"])
        | ("POST", ["projects", id, "transcript"])
            if valid_id(id, 22) =>
        {
            JSON
        }
        ("PATCH", ["projects" | "uploads", id]) | ("POST", ["projects", id, "plan"])
            if valid_id(id, 22) =>
        {
            SNAPSHOT
        }
        // Only a build with an embedded, isolated fixture identifier can
        // reach these routes. The debug launcher refuses a normal profile.
        #[cfg(debug_assertions)]
        ("POST", ["fixture" | "large" | "result" | "progress" | "check-local"])
            if option_env!("STILLCUT_SMOKE_ID").is_some() =>
        {
            JSON
        }
        _ => bail!("This action isn’t available through the desktop JSON API."),
    };
    Ok(limit)
}

fn valid_cookie(origin: &str, value: &str) -> bool {
    let Some((name, key)) = value.split_once('=') else {
        return false;
    };
    let expected = if origin.starts_with("https://") {
        "__Host-stillcut"
    } else {
        "stillcut"
    };
    name == expected && (key.is_empty() || valid_id(key, 43))
}

impl Settings {
    fn load(path: &Path) -> Result<Self> {
        if !path.try_exists()? {
            let origin =
                normalize(option_env!("STILLCUT_DESKTOP_ORIGIN").unwrap_or(DEFAULT_SERVER))?;
            return Ok(Self {
                origin,
                sessions: BTreeMap::new(),
                needs_reconnect: false,
            });
        }
        let metadata = fs::symlink_metadata(path)?;
        ensure!(
            metadata.is_file() && metadata.len() <= 1 << 20,
            "Invalid connection settings."
        );
        let mut settings: Self = serde_json::from_slice(&fs::read(path)?)?;
        settings.origin = normalize(&settings.origin)?;
        settings
            .sessions
            .retain(|host, key| valid_cookie(host, key));
        Ok(settings)
    }

    fn persist(&self, path: &Path) -> Result<()> {
        let temp = path.with_extension(random_name()?);
        let write = || -> Result<()> {
            let mut f = private_file(&temp)?;
            f.write_all(&serde_json::to_vec(self)?)?;
            f.sync_all()?;
            drop(f);
            fs::rename(&temp, path)?;
            Ok(())
        };
        let res = write();
        if res.is_err() {
            let _ = fs::remove_file(temp);
        }
        res
    }
}

pub(crate) struct Server {
    http: Client,
    path: PathBuf,
    settings: Mutex<Settings>,
    requests: tokio::sync::Mutex<()>,
    active: Mutex<Option<CancellationToken>>,
}

#[derive(Serialize, Debug)]
pub(crate) struct Api {
    status: u16,
    body: String,
}

impl Server {
    pub fn new(app: &AppHandle) -> Result<Self> {
        let dir = app.path().app_config_dir()?;
        private_dir(&dir)?;
        Self::at(dir.join("server.json"))
    }
    fn at(path: PathBuf) -> Result<Self> {
        let http = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .referer(false)
            .connect_timeout(Duration::from_secs(12))
            .user_agent(concat!("Stillcut/", env!("CARGO_PKG_VERSION")))
            .build()?;
        // Never send an automatic upload to a fallback server after a damaged
        // preferences file. Local capture and editing can continue offline.
        let settings = Settings::load(&path).unwrap_or_else(|_| Settings {
            origin: DEFAULT_SERVER.into(),
            sessions: BTreeMap::new(),
            needs_reconnect: true,
        });
        Ok(Self {
            http,
            path,
            settings: Mutex::new(settings),
            requests: Default::default(),
            active: Mutex::new(None),
        })
    }
    pub(crate) fn current(&self) -> String {
        self.settings.lock().unwrap().origin.clone()
    }

    fn set(&self, origin: &str) -> Result<String> {
        let origin = normalize(origin)?;
        let mut lock = self.settings.lock().unwrap();
        if lock.origin != origin || lock.needs_reconnect {
            let mut changed = lock.clone();
            if lock.needs_reconnect && self.path.try_exists()? {
                ensure!(
                    fs::symlink_metadata(&self.path)?.is_file(),
                    "Invalid connection settings."
                );
                let backup = self
                    .path
                    .with_extension(format!("{}.backup", random_name()?));
                fs::hard_link(&self.path, backup)
                    .context("Could not preserve the damaged settings.")?;
            }
            changed.origin = origin.clone();
            changed.needs_reconnect = false;
            changed.persist(&self.path)?;
            *lock = changed;
        }
        Ok(origin)
    }

    fn prepare(&self, method: Method, path: &str) -> Result<(String, RequestBuilder)> {
        ensure!(
            matches!(
                method,
                Method::GET | Method::POST | Method::PATCH | Method::DELETE
            ),
            "Unsupported method."
        );
        ensure!(
            path.starts_with("/api/")
                && path.len() <= 4096
                && path
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"/_-?&=".contains(&c)),
            "Use a Stillcut API path."
        );
        let s = self.settings.lock().unwrap();
        ensure!(
            !s.needs_reconnect,
            "Check your server address in Settings and reconnect to continue sharing."
        );
        let uri = format!("{}{path}", s.origin);
        let accept = if method == Method::GET && path.ends_with("/source") {
            "*/*"
        } else {
            "application/json"
        };
        let mut req = self
            .http
            .request(method, uri)
            .header("x-stillcut", "1")
            .header(header::ACCEPT, accept);
        if let Some(value) = s.sessions.get(&s.origin) {
            let mut cookie = HeaderValue::from_str(value)?;
            cookie.set_sensitive(true);
            req = req.header(header::COOKIE, cookie);
        }
        Ok((s.origin.clone(), req))
    }

    fn reviewed(
        &self,
        method: Method,
        path: &str,
        destination: &Destination,
    ) -> Result<RequestBuilder> {
        ensure!(
            valid_id(&destination.device, 16),
            "Reconnect this device in Settings."
        );
        let (origin, request) = self.prepare(method, path)?;
        ensure!(
            origin == destination.origin,
            "The server changed. Review your selection before continuing."
        );
        Ok(request.header("x-stillcut-device", destination.device.as_str()))
    }

    fn begin_transfer(&self) -> Result<(Slot<'_>, CancellationToken)> {
        let mut active = self.active.lock().unwrap();
        ensure!(active.is_none(), "Another file transfer is in progress.");
        let token = CancellationToken::new();
        *active = Some(token.clone());
        Ok((Slot(&self.active), token))
    }

    fn receive_session(&self, origin: &str, response: &Response) -> Result<()> {
        for value in response.headers().get_all(header::SET_COOKIE) {
            let Some(cookie) = value
                .to_str()
                .ok()
                .and_then(|line| line.split(';').next())
                .filter(|v| valid_cookie(origin, v))
            else {
                continue;
            };
            let mut locked = self.settings.lock().unwrap();
            let mut settings = locked.clone();
            if cookie.ends_with('=') {
                settings.sessions.remove(origin);
            } else {
                if settings.sessions.get(origin).is_some_and(|c| c == cookie) {
                    continue;
                }
                settings.sessions.insert(origin.into(), cookie.into());
            }
            settings.persist(&self.path)?;
            *locked = settings;
        }
        Ok(())
    }

    async fn send(&self, origin: &str, request: RequestBuilder) -> Result<Api> {
        let mut response = request.send().await.map_err(|e| {
            let detail = if e.is_timeout() {
                "The server took too long to respond."
            } else {
                "Check the server address, network and TLS certificate."
            };
            anyhow::anyhow!("Could not reach Stillcut. {detail}")
        })?;
        let status = response.status();
        ensure!(
            !status.is_redirection(),
            "The server redirected this request. Enter its final HTTPS address."
        );
        if status.is_success() {
            self.receive_session(origin, &response)?;
        }
        let mut data = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            ensure!(
                data.len() + chunk.len() <= MAX_RESPONSE,
                "The API response is too large."
            );
            data.extend_from_slice(&chunk);
        }
        if self.current() != origin {
            bail!("Server changed. Refresh your library.");
        }
        Ok(Api {
            status: status.as_u16(),
            body: String::from_utf8(data)?,
        })
    }
}

#[tauri::command]
pub(crate) fn server(remote: State<'_, Server>) -> String {
    remote.current()
}

#[tauri::command]
pub(crate) async fn connect(remote: State<'_, Server>, origin: String) -> Cmd<String> {
    let _guard = remote.requests.lock().await;
    let active = remote.active.lock().unwrap();
    if active.is_some() {
        return Err("Finish or cancel the file transfer before switching servers.".into());
    }
    let result = friendly(remote.set(&origin));
    drop(active);
    result
}

#[tauri::command]
pub(crate) async fn api(
    remote: State<'_, Server>,
    method: String,
    path: String,
    body: Option<String>,
    destination: Option<Destination>,
) -> Cmd<Api> {
    // Avoid racing two library initializations on first launch. A long
    // media operation never needs the session initialization lock.
    let task = path.ends_with("/transcript") || path.ends_with("/plan");
    let _guard = if task {
        None
    } else {
        Some(remote.requests.lock().await)
    };
    friendly(
        async {
            let method = Method::from_bytes(method.as_bytes())?;
            let limit = json_limit(&method, &path)?;
            let (origin, mut req) = if let Some(destination) = destination {
                let request = remote.reviewed(method, &path, &destination)?;
                (destination.origin, request)
            } else {
                remote.prepare(method, &path)?
            };
            if let Some(body) = body {
                ensure!(body.len() <= limit, "API payload is too large.");
                req = req
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(body);
            }
            let timeout = if task {
                Duration::from_secs(900)
            } else {
                API_TIMEOUT
            };
            remote.send(&origin, req.timeout(timeout)).await
        }
        .await,
    )
}

struct Slot<'a>(&'a Mutex<Option<CancellationToken>>);
impl Drop for Slot<'_> {
    fn drop(&mut self) {
        *self.0.lock().unwrap() = None;
    }
}

#[derive(Deserialize)]
pub(crate) struct Destination {
    origin: String,
    device: String,
}

#[derive(Deserialize)]
struct UploadConfig {
    // Older servers only expose the normal upload route.
    storage: Option<Storage>,
}

#[derive(Deserialize)]
struct Storage {
    direct: bool,
    endpoint: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Ticket {
    ticket: String,
    url: String,
    expires: u64,
    content_type: String,
}

enum Route {
    Server,
    Storage { ticket: String, url: Url },
    Rejected(Api),
}

fn storage_origin(server: &str, endpoint: &str) -> Result<String> {
    let origin = normalize(endpoint).context("The server supplied an invalid storage address.")?;
    // A public server must never be able to instruct a client to write a
    // private file to a service running on that client's loopback interface.
    ensure!(
        !loopback(&Url::parse(&origin)?) || loopback(&Url::parse(server)?),
        "Local storage requires a local Stillcut server."
    );
    Ok(origin)
}

impl Ticket {
    fn approve(self, endpoint: &str, now: u64) -> Result<Route> {
        ensure!(
            valid_id(&self.ticket, 22) && self.content_type == OCTETS,
            "Invalid storage ticket."
        );
        ensure!(
            self.expires > now,
            "The storage ticket expired. Retry the upload."
        );
        let url = Url::parse(&self.url).map_err(|_| anyhow::anyhow!("Invalid storage URL."))?;
        ensure!(
            matches!(url.scheme(), "https" | "http")
                && url.origin().ascii_serialization() == endpoint
                && url.username().is_empty()
                && url.password().is_none()
                && url.fragment().is_none()
                && url.path() != "/",
            "The upload address does not match the configured storage."
        );
        Ok(Route::Storage {
            ticket: self.ticket,
            url,
        })
    }
}

async fn upload_route(
    remote: &Server,
    destination: &Destination,
    project: bool,
    size: u64,
) -> Result<Route> {
    let config = remote.reviewed(Method::GET, "/api/config", destination)?;
    let result = remote
        .send(&destination.origin, config.timeout(API_TIMEOUT))
        .await?;
    if !(200..300).contains(&result.status) {
        return Ok(Route::Rejected(result));
    }
    let config: UploadConfig =
        serde_json::from_str(&result.body).context("Check your Stillcut server address.")?;
    let Some(storage) = config.storage.filter(|s| s.direct) else {
        return Ok(Route::Server);
    };
    let endpoint = storage_origin(
        &destination.origin,
        storage
            .endpoint
            .as_deref()
            .context("Storage is missing its upload address.")?,
    )?;
    let purpose = if project { "projects" } else { "media" };
    let request = remote
        .reviewed(Method::POST, "/api/storage/tickets", destination)?
        .header(header::CONTENT_TYPE, "application/json")
        .body(serde_json::to_vec(
            &serde_json::json!({"purpose": purpose, "bytes": size}),
        )?)
        .timeout(API_TIMEOUT);
    let result = remote.send(&destination.origin, request).await?;
    if !(200..300).contains(&result.status) {
        return Ok(Route::Rejected(result));
    }
    let ticket: Ticket = serde_json::from_str(&result.body)
        .map_err(|_| anyhow::anyhow!("The storage ticket is incomplete."))?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    ticket.approve(&endpoint, now)
}

fn with_file(request: RequestBuilder, size: u64, body: reqwest::Body) -> RequestBuilder {
    request
        .header(header::CONTENT_TYPE, OCTETS)
        .header(header::CONTENT_LENGTH, size)
        .timeout(TRANSFER_TIMEOUT)
        .body(body)
}

// This client has no cookie jar, default authorization headers, redirects or
// referrer propagation. Never call prepare, send or receive_session on a PUT.
async fn signed_put(remote: &Server, url: Url, size: u64, body: reqwest::Body) -> Result<()> {
    let result = with_file(remote.http.put(url), size, body)
        .send()
        .await
        // A reqwest error can include the private, presigned URL.
        .map_err(|_| {
            anyhow::anyhow!("Storage upload interrupted. Check your connection and retry.")
        })?;
    ensure!(
        result.status().is_success(),
        "Storage rejected the upload. Check the bucket connection and retry."
    );
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // The webview passes named fields alongside three Tauri handles.
pub(crate) async fn upload(
    app: AppHandle,
    remote: State<'_, Server>,
    work: State<'_, Work>,
    path: PathBuf,
    ttl: Option<u32>,
    name: String,
    video: bool,
    destination: Option<Destination>,
    project: Option<bool>,
) -> Cmd<Api> {
    let (_slot, token) = friendly(remote.begin_transfer())?;
    let send = async {
        ensure!(name.len() <= 400, "This title is too long.");
        let project = project.unwrap_or(false);
        ensure!(
            !project || destination.is_some(),
            "Review the project destination first."
        );
        let file = tokio::fs::File::open(work.checked_media(&path)?).await?;
        let size = file.metadata().await?.len();
        ensure!(size > 0, "The capture is empty.");
        let kind = if video { "video" } else { "image" };
        let mut endpoint = if project {
            format!("/api/projects?kind={kind}")
        } else {
            let ttl = ttl.context("Choose how long the shared link should last.")?;
            format!("/api/uploads?kind={kind}&ttl={ttl}")
        };
        let route = if let Some(destination) = &destination {
            upload_route(&remote, destination, project, size).await?
        } else {
            // Legacy callers may only stream to the connected server.
            Route::Server
        };
        let mut sent = 0u64;
        let mut last = Instant::now();
        let stream = ReaderStream::with_capacity(file.take(size), 128 * 1024).map(move |chunk| {
            if let Ok(bytes) = &chunk {
                sent += bytes.len() as u64;
                if last.elapsed() >= Duration::from_millis(100) || sent >= size {
                    let _ = app.emit("upload-progress", (sent as f64 / size as f64).min(1.));
                    last = Instant::now();
                }
            }
            chunk
        });
        let body = reqwest::Body::wrap_stream(stream);
        let body = match route {
            Route::Rejected(error) => return Ok(error),
            Route::Server => Some(body),
            Route::Storage { ticket, url } => {
                signed_put(&remote, url, size, body).await?;
                endpoint.push_str("&ticket=");
                endpoint.push_str(&ticket);
                None
            }
        };
        let (origin, req) = if let Some(destination) = &destination {
            let req = remote.reviewed(Method::POST, &endpoint, destination)?;
            (destination.origin.clone(), req)
        } else {
            remote.prepare(Method::POST, &endpoint)?
        };
        let req = req.header("x-stillcut-name", BASE64.encode(name.as_bytes()));
        let req = match body {
            Some(body) => with_file(req, size, body),
            None => req
                .header(header::CONTENT_LENGTH, "0")
                .timeout(TRANSFER_TIMEOUT),
        };
        remote.send(&origin, req).await
    };
    tokio::select! {
        res=send=>friendly(res),
        _=token.cancelled()=>Err("Upload cancelled.".into()),
    }
}

#[tauri::command]
pub(crate) fn cancel_upload(remote: State<'_, Server>) {
    if let Some(token) = remote.active.lock().unwrap().as_ref() {
        token.cancel();
    }
}

fn project_extension(mime: &str) -> Result<&'static str> {
    let mime = mime.split(';').next().unwrap_or_default().trim();
    Ok(match mime.to_ascii_lowercase().as_str() {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        "video/quicktime" => "mov",
        _ => bail!("Unsupported project media type."),
    })
}

fn project_header(extension: &str, data: &[u8]) -> bool {
    if data.len() < 16 {
        return false;
    }
    // Match the source formats accepted by the project service. Neither a
    // filename nor an extension from Content-Disposition is ever trusted.
    match extension {
        "png" => data.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" => data.starts_with(&[0xff, 0xd8, 0xff]),
        "webp" => data.starts_with(b"RIFF") && &data[8..12] == b"WEBP",
        "webm" => data.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
        "mp4" | "mov" => matches!(&data[4..8], b"ftyp" | b"moov" | b"wide"),
        _ => false,
    }
}

struct PartialDownload(Option<PathBuf>);

impl Drop for PartialDownload {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = remove_if_present(&path);
        }
    }
}

async fn project_source(
    remote: &Server,
    work: &Work,
    id: &str,
    destination: &Destination,
) -> Result<PathBuf> {
    ensure!(valid_id(id, 22), "Choose a project from your library.");
    let path = format!("/api/projects/{id}/source");
    let session = remote
        .settings
        .lock()
        .unwrap()
        .sessions
        .get(&destination.origin)
        .cloned();
    let mut response = remote
        .reviewed(Method::GET, &path, destination)?
        .timeout(TRANSFER_TIMEOUT)
        .send()
        .await
        .map_err(|_| anyhow::anyhow!("Could not download the project. Check your connection."))?;
    match response.status().as_u16() {
        200 => {}
        401 | 403 | 409 => bail!("Reconnect this device to the project’s library in Settings."),
        404 => bail!("This project is no longer available."),
        _ => bail!("The server did not return the full project source."),
    }
    let expected = response
        .content_length()
        .filter(|n| (16..=MAX_PROJECT_BYTES).contains(n))
        .context("The project file size is missing or outside the supported range.")?;
    let mime = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .context("The project media type is missing.")?;
    let ext = project_extension(mime)?;
    let path = work.allocate(ext)?;
    let file = private_file(&path)?;
    // Drop the writer before removing the private file on every return path,
    // including explicit cancellation while a response chunk is pending.
    let mut pending = PartialDownload(Some(path.clone()));
    let mut file = tokio::io::BufWriter::with_capacity(128 * 1024, tokio::fs::File::from_std(file));
    let mut written = 0u64;
    let mut prefix = Vec::with_capacity(16);
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| anyhow::anyhow!("Project download interrupted. Try again."))?
    {
        written = written.saturating_add(chunk.len() as u64);
        ensure!(written <= expected, "The project is larger than expected.");
        if prefix.len() < 16 {
            prefix.extend_from_slice(&chunk[..(16 - prefix.len()).min(chunk.len())]);
            if prefix.len() == 16 {
                ensure!(
                    project_header(ext, &prefix),
                    "The project source does not match its media type."
                );
            }
        }
        file.write_all(&chunk).await?;
    }
    ensure!(written == expected, "The project download is incomplete.");
    file.flush().await?;
    drop(file);
    let settings = remote.settings.lock().unwrap();
    ensure!(
        settings.origin == destination.origin
            && settings.sessions.get(&destination.origin) == session.as_ref(),
        "The active library changed. Reopen this project."
    );
    drop(settings);
    let path = work.checked(&path)?;
    pending.0 = None;
    Ok(path)
}

#[tauri::command]
pub(crate) async fn download_project(
    remote: State<'_, Server>,
    work: State<'_, Work>,
    id: String,
    origin: String,
    device: String,
) -> Cmd<PathBuf> {
    let (_slot, token) = friendly(remote.begin_transfer())?;
    let destination = Destination { origin, device };
    tokio::select! {
        result = project_source(&remote, &work, &id, &destination) => friendly(result),
        _ = token.cancelled() => Err("Download cancelled.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_api_routes_are_scoped_by_operation_and_identifier() {
        let id = random_name().unwrap();
        let project = format!("/api/projects/{id}");
        for path in [
            "/api/projects",
            "/api/keys",
            "/api/uploads",
            &project,
            &format!("{project}/thumbnail"),
        ] {
            assert_eq!(json_limit(&Method::GET, path).unwrap(), 16 << 10);
        }
        assert_eq!(json_limit(&Method::PATCH, &project).unwrap(), 2 << 20);
        assert_eq!(
            json_limit(&Method::POST, "/api/assist/plan").unwrap(),
            2 << 20
        );
        assert_eq!(
            json_limit(&Method::POST, &format!("{project}/plan")).unwrap(),
            2 << 20
        );
        assert_eq!(
            json_limit(&Method::POST, &format!("{project}/transcript")).unwrap(),
            16 << 10
        );
        assert!(json_limit(&Method::DELETE, &format!("/api/keys/{id}")).is_ok());
        assert!(json_limit(&Method::DELETE, "/api/devices/0123456789ABCDEF").is_ok());
        for path in [
            "/api/storage/tickets",
            "/api/projects/../source",
            "/api/projects/short",
            "/api/projects//source",
            &format!("{project}/source"),
            &format!("{project}?ticket=a"),
            &format!("/api/devices/{id}"),
            &format!("{project}/plan/"),
        ] {
            for method in [Method::GET, Method::POST, Method::DELETE] {
                assert!(json_limit(&method, path).is_err(), "{method} {path}");
            }
        }
        assert!(json_limit(&Method::POST, "/api/uploads").is_err());
        assert!(json_limit(&Method::PATCH, &format!("/api/keys/{id}")).is_err());
    }

    #[test]
    fn storage_tickets_require_the_configured_origin_and_live_expiry() {
        let server = "https://app.example";
        let endpoint = storage_origin(server, "https://storage.example:443/").unwrap();
        assert_eq!(endpoint, "https://storage.example");
        assert!(storage_origin(server, "http://127.0.0.1:8080").is_err());
        assert!(storage_origin(server, "https://localhost:9000").is_err());
        assert!(storage_origin(server, "https://storage.example/path").is_err());
        assert!(storage_origin(DEFAULT_SERVER, "http://storage.example").is_err());
        assert!(storage_origin(DEFAULT_SERVER, "http://127.0.0.1:8080").is_ok());
        let issue = |url: &str| Ticket {
            ticket: "a".repeat(22),
            url: url.into(),
            expires: 300,
            content_type: OCTETS.into(),
        };
        let valid = "https://storage.example/object?signature=example";
        assert!(matches!(
            issue(valid).approve(&endpoint, 299),
            Ok(Route::Storage { .. })
        ));
        assert!(issue(valid).approve(&endpoint, 300).is_err());
        let mut malformed = issue(valid);
        malformed.ticket = format!("{}&ttl=0", "a".repeat(16));
        assert!(malformed.approve(&endpoint, 100).is_err());
        let mut malformed = issue(valid);
        malformed.content_type = "text/html".into();
        assert!(malformed.approve(&endpoint, 100).is_err());
        for value in [
            "https://other.example/object",
            "https://storage.example:8080/object",
            "http://storage.example/object",
            "https://storage.example/object#fragment",
            "https://account:password@storage.example/object",
            "//storage.example/object",
            "blob:https://storage.example/object",
            "file:///tmp/object",
        ] {
            assert!(issue(value).approve(&endpoint, 100).is_err(), "{value}");
        }
    }

    #[test]
    fn reviewed_transfers_are_exclusive_and_keep_cookie_headers_on_the_api() {
        let server = Server::at(std::env::temp_dir().join(random_name().unwrap())).unwrap();
        let (slot, token) = server.begin_transfer().unwrap();
        assert!(server.begin_transfer().is_err());
        token.cancel();
        drop(slot);
        assert!(server.begin_transfer().is_ok());
        let mut destination = Destination {
            origin: "https://app.example".into(),
            device: "d".repeat(16),
        };
        {
            let mut config = server.settings.lock().unwrap();
            config.origin = destination.origin.clone();
            config.sessions.insert(
                destination.origin.clone(),
                format!("__Host-stillcut={}", "x".repeat(43)),
            );
        }
        let request = server
            .reviewed(Method::POST, "/api/storage/tickets", &destination)
            .unwrap()
            .build()
            .unwrap();
        assert!(request.headers().contains_key(header::COOKIE));
        assert_eq!(
            request.headers()["x-stillcut-device"],
            destination.device.as_str()
        );
        destination.origin = "https://other.example".into();
        assert!(
            server
                .reviewed(Method::POST, "/api/storage/tickets", &destination)
                .is_err()
        );
        destination.origin = "https://app.example".into();
        destination.device = "invalid".into();
        assert!(
            server
                .reviewed(Method::GET, "/api/config", &destination)
                .is_err()
        );
        let put = with_file(
            server.http.put("https://storage.example/object"),
            3,
            reqwest::Body::from("abc"),
        )
        .build()
        .unwrap();
        assert_eq!(put.headers()[header::CONTENT_TYPE], OCTETS);
        assert_eq!(put.headers()[header::CONTENT_LENGTH], "3");
        for name in [
            "cookie",
            "authorization",
            "referer",
            "x-stillcut",
            "x-stillcut-device",
            "x-stillcut-name",
        ] {
            assert!(!put.headers().contains_key(name));
        }
    }

    #[test]
    fn private_download_validates_type_and_removes_incomplete_files() {
        assert_eq!(project_extension("video/mp4; codecs=avc1").unwrap(), "mp4");
        assert_eq!(project_extension("image/jpeg").unwrap(), "jpg");
        assert!(project_extension("text/html").is_err());
        assert!(project_extension("text/srt").is_err());
        let header = b"\x00\x00\x00\x18ftypisom\x00\x00\x00\x02";
        assert!(project_header("mp4", header));
        assert!(!project_header("webm", header));
        assert!(!project_header("mp4", &header[..7]));
        assert!(!project_header("png", b"<html>not an image</html>"));
        let path = std::env::temp_dir().join(random_name().unwrap());
        private_file(&path).unwrap();
        drop(PartialDownload(Some(path.clone())));
        assert!(!path.exists());
    }

    #[test]
    fn damaged_settings_block_automatic_sharing_until_reconnect() {
        let dir = std::env::temp_dir().join(random_name().unwrap());
        private_dir(&dir).unwrap();
        let path = dir.join("server.json");
        fs::write(&path, b"{").unwrap();
        let server = Server::at(path.clone()).unwrap();
        assert!(server.prepare(Method::POST, "/api/uploads").is_err());
        server.set(DEFAULT_SERVER).unwrap();
        assert!(server.prepare(Method::GET, "/api/config").is_ok());
        assert!(!Settings::load(&path).unwrap().needs_reconnect);
        assert!(
            fs::read_dir(&dir)
                .unwrap()
                .flatten()
                .any(|e| fs::read(e.path()).unwrap() == b"{")
        );
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn origin_isolation() {
        for value in [
            "file:///tmp/hello",
            "http://example.org",
            "https://u:pw@example.org",
            "https://example.org/a",
            "https://example.org#fragment",
            "https://example.org?x=y",
            "http://127.0.0.1.other",
        ] {
            assert!(normalize(value).is_err(), "{value}");
        }
        assert_eq!(
            normalize("https://example.org:443/").unwrap(),
            "https://example.org"
        );
        for value in [
            "http://[::1]:4123",
            "http://localhost:1234",
            "http://127.0.0.1:4123",
        ] {
            assert_eq!(normalize(value).unwrap(), value);
        }
        assert!(valid_cookie("http://127.0.0.1", "stillcut="));
        assert!(!valid_cookie("https://example.org", "stillcut="));
        assert!(valid_cookie("https://example.org", "__Host-stillcut="));
        assert!(!valid_cookie(
            "https://example.org",
            "__Host-stillcut=hello; x=y"
        ));
    }

    #[tokio::test]
    async fn redirects_do_not_set_or_forward_credentials() {
        use std::{io::Read, net::TcpListener};
        let path = std::env::temp_dir().join(random_name().unwrap());
        let server = Server::at(path.clone()).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = server
            .set(&format!("http://{}", listener.local_addr().unwrap()))
            .unwrap();
        let t = std::thread::spawn(move || {
            let (mut client, _) = listener.accept().unwrap();
            let mut buffer = [0; 1024];
            let _ = client.read(&mut buffer).unwrap();
            write!(client, "HTTP/1.1 302 Found\r\nLocation: /api/elsewhere\r\nSet-Cookie: stillcut={}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", "a".repeat(43)).unwrap();
        });
        let (_, req) = server.prepare(Method::POST, "/api/library").unwrap();
        assert!(
            server
                .send(&origin, req)
                .await
                .unwrap_err()
                .to_string()
                .contains("redirected")
        );
        t.join().unwrap();
        assert!(server.settings.lock().unwrap().sessions.is_empty());
        fs::remove_file(path).unwrap();
    }

    #[tokio::test]
    async fn session_stays_on_its_origin() {
        use std::{io::Read, net::TcpListener};
        let path = std::env::temp_dir().join(random_name().unwrap());
        let server = Server::at(path.clone()).unwrap();
        for v in [
            "/api/../../secret",
            "/api/\\example.org",
            "/private",
            "https://other.invalid",
            "//other.invalid/api/",
            "/api/%2e%2e/private",
        ] {
            assert!(server.prepare(Method::GET, v).is_err(), "{v}");
        }
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        server.set(&origin).unwrap();
        let t = std::thread::spawn(move || {
            let (mut client, _) = listener.accept().unwrap();
            let mut buffer = [0; 1024];
            let n = client.read(&mut buffer).unwrap();
            let raw = String::from_utf8_lossy(&buffer[..n]).to_ascii_lowercase();
            assert!(raw.contains("x-stillcut: 1"));
            assert!(!raw.contains("cookie: "));
            write!(client,"HTTP/1.1 200 OK\r\nSet-Cookie: stillcut={}; HttpOnly\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}","a".repeat(43)).unwrap();
        });
        let (_, req) = server.prepare(Method::POST, "/api/library").unwrap();
        let res = server.send(&origin, req).await.unwrap();
        assert_eq!(res.status, 200);
        t.join().unwrap();
        let reopened = Server::at(path.clone()).unwrap();
        let request = || {
            reopened
                .prepare(Method::POST, "/api/library")
                .unwrap()
                .1
                .build()
                .unwrap()
        };
        assert!(request().headers().contains_key(header::COOKIE));
        reopened.set("https://other.invalid").unwrap();
        assert!(!request().headers().contains_key(header::COOKIE));
        reopened.set(&origin).unwrap();
        assert!(request().headers().contains_key(header::COOKIE));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        fs::remove_file(path).unwrap();
    }
}
