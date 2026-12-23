mod assist;
mod bucket;
mod changelog;
mod config;
mod error;
mod feedback;
mod guide;
mod keys;
mod library;
mod media;
mod projects;
mod public;
mod storage;

use axum::{
    Router,
    body::Body,
    extract::{ConnectInfo, DefaultBodyLimit, State},
    http::{HeaderValue, Method, Request, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, patch, post},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use config::Config;
use error::{Error, Result, bad, limited};
use rusqlite::Connection;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::sync::{Notify, Semaphore};
use tower_http::services::ServeDir;

type App = Arc<Service>;
struct Service {
    cfg: Config,
    sql: Mutex<Connection>,
    limits: Mutex<Rates>,
    jobs: Semaphore,
    receiving: Semaphore,
    processing: Semaphore,
    bucket_cleanup: Notify,
    index: String,
    pages: HashMap<&'static str, axum::body::Bytes>,
}

struct Clock;
impl Clock {
    fn now() -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64
    }
}
fn rand_str<const N: usize>() -> String {
    let mut bytes = [0u8; N];
    getrandom::fill(&mut bytes).expect("System randomness unavailable");
    B64.encode(bytes)
}
fn hash(value: &str) -> String {
    B64.encode(Sha256::digest(value.as_bytes()))
}

async fn db<T: Send + 'static, F>(app: &App, f: F) -> Result<T>
where
    F: FnOnce(&mut Connection) -> Result<T> + Send + 'static,
{
    let a = app.clone();
    tokio::task::spawn_blocking(move || {
        let mut conn = a.sql.lock().map_err(|_| error::busy())?;
        f(&mut conn)
    })
    .await?
}

#[derive(Default)]
struct Rates {
    minute: i64,
    counts: HashMap<(IpAddr, u8), u32>,
}
impl Rates {
    fn allow(&mut self, ip: IpAddr, bucket: u8, max: u32) -> bool {
        let minute = Clock::now() / 60;
        if self.minute != minute {
            self.counts.clear();
            self.minute = minute;
        }
        if self.counts.len() >= 100000 {
            return false;
        }
        let n = self.counts.entry((ip, bucket)).or_default();
        *n += 1;
        *n <= max
    }
}

fn guard(app: &App, req: &Request<Body>) -> Result<()> {
    let method = req.method();
    let path = req.uri().path();
    let headers = req.headers();
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let active_origin = [&app.cfg.base, &app.cfg.dashboard]
        .into_iter()
        .find(|url| host.eq_ignore_ascii_case(url.split_once("://").unwrap().1))
        .ok_or_else(|| bad("Use the configured Stillcut address."))?;
    let safe = matches!(*method, Method::GET | Method::HEAD);
    if !safe {
        let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok());
        if headers.get("x-stillcut").is_none_or(|v| v != "1")
            || origin.is_some_and(|s| s != active_origin)
            || headers
                .get("sec-fetch-site")
                .is_some_and(|v| v == "cross-site")
        {
            return Err(Error(
                axum::http::StatusCode::FORBIDDEN,
                "Open Stillcut on its own website and try again.",
            ));
        }
        let peer = req
            .extensions()
            .get::<ConnectInfo<SocketAddr>>()
            .map(|x| x.0.ip())
            .ok_or_else(error::busy)?;
        let ip = if app.cfg.trust_proxy {
            headers
                .get("x-real-ip")
                .and_then(|v| v.to_str().ok()?.parse().ok())
                .unwrap_or(peer)
        } else {
            peer
        };
        let (bucket, max) = match path {
            "/api/link" => (1, 8),
            "/api/reports" => (2, 5),
            "/api/uploads" | "/api/projects" if method == Method::POST => (3, 30),
            "/api/storage/tickets" => (7, 30),
            "/api/keys" => (8, 10),
            "/api/assist/plan" => (9, 12),
            _ if path.starts_with("/api/projects/") && path.ends_with("/transcript") => (10, 6),
            "/api/library" => (4, 40),
            "/api/pair" => (5, 10),
            _ if path.starts_with("/api/public/") => (6, 25),
            _ => (0, 120),
        };
        if !app
            .limits
            .lock()
            .map_err(|_| error::busy())?
            .allow(ip, bucket, max)
        {
            return Err(limited());
        }
    }
    Ok(())
}

async fn headers(State(a): State<App>, req: Request<Body>, next: Next) -> Response {
    let path = req.uri().path();
    let is_asset = path.starts_with("/assets/");
    let is_api = path.starts_with("/api/");
    let removes_files = req.method() == Method::DELETE
        && a.cfg.bucket.is_some()
        && (path == "/api/library"
            || path.starts_with("/api/uploads/")
            || path.starts_with("/api/projects/"));
    let mut res = match guard(&a, &req) {
        Ok(()) => next.run(req).await,
        Err(e) => e.into_response(),
    };
    let ok = res.status().is_success();
    if ok && removes_files {
        // The committed SQLite triggers decide which objects are due. Never
        // derive bucket keys from request paths or wait on S3 for the response.
        a.bucket_cleanup.notify_one();
    }
    let h = res.headers_mut();
    h.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    h.insert("x-frame-options", HeaderValue::from_static("DENY"));
    h.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    h.insert(
        "permissions-policy",
        HeaderValue::from_static(
            "geolocation=(), display-capture=(self), camera=(self), microphone=(self)",
        ),
    );
    let store = a
        .cfg
        .bucket
        .as_ref()
        .map(|s| s.origin.as_str())
        .unwrap_or("");
    let policy = format!(
        "default-src 'self'; base-uri 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' {store}; style-src 'self' 'unsafe-inline'; font-src 'self'; media-src 'self' blob:; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'; form-action 'self'; worker-src 'self' blob:"
    );
    h.insert(
        "content-security-policy",
        HeaderValue::from_str(&policy).expect("canonical URL origin"),
    );
    if is_asset && ok {
        h.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=31536000, immutable"),
        );
    } else if is_api || !ok {
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    } else {
        h.entry(header::CACHE_CONTROL)
            .or_insert(HeaderValue::from_static("no-cache"));
    }
    res
}

fn router(app: App) -> Router {
    let media = Router::new()
        .route("/api/uploads", post(media::upload))
        .route("/api/projects", post(projects::create).get(projects::list))
        .route("/api/projects/{id}/source", get(projects::source))
        .route("/api/projects/{id}/thumbnail", get(projects::thumb))
        .layer(DefaultBodyLimit::disable());
    let edits = Router::new()
        .route("/api/uploads/{id}", patch(library::edit))
        .route("/api/projects/{id}/transcript", post(assist::transcript))
        .route("/api/assist/plan", post(assist::plan))
        .route(
            "/api/projects/{id}",
            get(projects::read)
                .patch(projects::edit)
                .delete(projects::delete),
        )
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024));
    let mut web = Router::new()
        .route("/healthz", get(|| async { "ok" }))
        .route("/robots.txt", get(public::robots))
        .route("/sitemap.xml", get(public::sitemap))
        .route(
            "/pages/{*template}",
            get(|| async { axum::http::StatusCode::NOT_FOUND }),
        )
        .route("/api/config", get(public::config))
        .route("/api/changelog", get(changelog::list))
        .route("/api/storage/tickets", post(bucket::begin))
        .route("/api/keys", get(keys::list).post(keys::issue))
        .route("/api/keys/{id}", delete(keys::revoke))
        .route("/api/uploads", get(keys::items))
        .route("/api/library", post(library::open).delete(library::erase))
        .route("/api/pair", post(library::pair))
        .route("/api/link", post(library::link))
        .route("/api/pair/cancel", post(library::cancel_pair))
        .route("/api/devices/{id}", delete(library::revoke))
        .route("/api/uploads/{id}", delete(library::delete))
        .route("/api/reports", post(public::report))
        .route("/api/public/{id}", get(public::info))
        .route("/api/public/{id}/guide", get(guide::read))
        .route(
            "/api/public/{id}/feedback",
            get(feedback::read).post(feedback::write),
        )
        .route("/s/{id}", get(public::share))
        .route("/m/{id}/{file}", get(public::serve_media))
        .route("/downloads/{file}", get(public::download))
        .layer(DefaultBodyLimit::max(16 * 1024))
        .merge(media)
        .merge(edits);
    for route in public::PAGES.iter().chain(public::DASHBOARD) {
        web = web.route(route, get(public::index));
    }
    web.fallback_service(ServeDir::new(&app.cfg.web).append_index_html_on_directories(false))
        .layer(middleware::from_fn_with_state(app.clone(), headers))
        .with_state(app)
}

const CLEANUP_INTERVAL: Duration = Duration::from_secs(60);

async fn clean_bucket(app: App) {
    loop {
        app.bucket_cleanup.notified().await;
        // Batch bursts of deletes. Notify holds at most one more wakeup while
        // this worker waits or processes a batch, even for a large library.
        tokio::time::sleep(Duration::from_millis(250)).await;
        if bucket::prune(&app).await.is_err() {
            eprintln!("Bucket cleanup paused for a minute.");
            tokio::time::sleep(CLEANUP_INTERVAL).await;
        }
    }
}

#[tokio::main(worker_threads = 2)]
async fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let command = args.next().unwrap_or_else(|| "serve".into());
    let mut cfg = Config::from_env()?;
    std::fs::create_dir_all(&cfg.data)?;
    cfg.data = cfg.data.canonicalize()?;
    if command == "changelog" {
        return changelog::publish(&cfg.data, args.next());
    }
    let mut conn = storage::open(&cfg.data)?;
    if command != "serve" {
        return storage::cli(&mut conn, &cfg.data, &command, args.next());
    }
    let lock = std::fs::File::create(cfg.data.join("server.lock"))?;
    fs2::FileExt::try_lock_exclusive(&lock)
        .map_err(|_| anyhow::anyhow!("Another Stillcut instance is using this data directory"))?;
    let index = std::fs::read_to_string(cfg.web.join("index.html")).map_err(|_| {
        anyhow::anyhow!("Web app missing. Run npm run build:web or set STILLCUT_WEB.")
    })?;
    anyhow::ensure!(
        index.contains("<!--stillcut-head-->"),
        "Missing share metadata slot in index.html"
    );
    for bin in [&cfg.ffprobe, &cfg.ffmpeg] {
        let status = std::process::Command::new(bin)
            .arg("-version")
            .stdout(std::process::Stdio::null())
            .status()
            .map_err(|_| {
                anyhow::anyhow!("Cannot run {bin}. Install FFmpeg with ffprobe and libx264.")
            })?;
        anyhow::ensure!(status.success(), "{bin} is unavailable");
    }
    let listener = tokio::net::TcpListener::bind(cfg.bind).await?;
    let app = Arc::new(Service {
        pages: public::load_pages(&cfg)?,
        index,
        sql: Mutex::new(conn),
        limits: Mutex::new(Rates::default()),
        jobs: Semaphore::new(cfg.jobs),
        receiving: Semaphore::new(cfg.jobs + 3),
        processing: Semaphore::new(cfg.jobs),
        bucket_cleanup: Notify::new(),
        cfg,
    });
    storage::maintain(&app, true)
        .await
        .map_err(|e| anyhow::anyhow!(e.1))?;
    if app.cfg.bucket.is_some() {
        tokio::spawn(clean_bucket(app.clone()));
    }
    let cleaner = app.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(CLEANUP_INTERVAL).await;
            if storage::maintain(&cleaner, false).await.is_err() {
                eprintln!("Cleanup will retry in a minute.");
            }
            // Expiry, CLI removals, failed requests and restarts can all
            // leave work without an HTTP notification.
            if cleaner.cfg.bucket.is_some() {
                cleaner.bucket_cleanup.notify_one();
            }
        }
    });
    println!(
        "Stillcut ready at {} (listening on {})",
        app.cfg.base, app.cfg.bind
    );
    axum::serve(
        listener,
        router(app).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown())
    .await?;
    drop(lock);
    Ok(())
}
async fn shutdown() {
    #[cfg(unix)]
    {
        let mut sig =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap();
        tokio::select! { _=tokio::signal::ctrl_c()=>(), _=sig.recv()=>() }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}
