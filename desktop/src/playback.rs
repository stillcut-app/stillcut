//! WebKitGTK cannot play asset: URLs without a separate GStreamer plugin.
//! Keep the application file boundary intact. A random loopback URL owns one
//! read-only descriptor, has no path lookup and disappears on project close.
use crate::files::random_name;
use anyhow::{Context, Result, ensure};
use futures_util::stream;
use http_body_util::{BodyExt, Empty, StreamBody, combinators::UnsyncBoxBody};
use hyper::{
    Method, Request, Response, StatusCode,
    body::{Bytes, Frame},
    header::{HOST, ORIGIN, RANGE},
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use std::{
    collections::HashMap,
    convert::Infallible,
    fs::File,
    io,
    net::Ipv4Addr,
    os::unix::fs::{FileExt, OpenOptionsExt},
    path::Path,
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};
use tokio::{net::TcpListener, sync::Semaphore};
use tokio_util::sync::CancellationToken;

type Body = UnsyncBoxBody<Bytes, io::Error>;
static PLAYERS: LazyLock<Mutex<HashMap<String, CancellationToken>>> =
    LazyLock::new(Default::default);

struct Source {
    file: Arc<File>,
    authority: String,
    route: String,
    length: u64,
    mime: &'static str,
}

fn empty() -> Body {
    Empty::new()
        .map_err(|x: Infallible| match x {})
        .boxed_unsync()
}

// Positional reads let the main player, thumbnail strip and export decoder
// seek independently. Read one chunk per poll so slow readers stay bounded.
fn read(file: Arc<File>, start: u64, length: u64) -> Body {
    let chunks = stream::try_unfold((start, length), move |(pos, remaining)| {
        let file = file.clone();
        async move {
            if remaining == 0 {
                return Ok(None);
            }
            let amount = remaining.min(256 * 1024) as usize;
            let block = tokio::task::spawn_blocking(move || {
                let mut bytes = vec![0; amount];
                file.read_exact_at(&mut bytes, pos)?;
                Ok::<_, io::Error>(Bytes::from(bytes))
            })
            .await
            .map_err(io::Error::other)??;
            Ok::<_, io::Error>(Some((
                Frame::data(block),
                (pos + amount as u64, remaining - amount as u64),
            )))
        }
    });
    StreamBody::new(chunks).boxed_unsync()
}

fn reply<T>(source: &Source, req: Request<T>) -> Response<Body> {
    let headers = req.headers();
    let failure = || {
        Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(empty())
            .unwrap()
    };
    if headers
        .get(HOST)
        .is_none_or(|host| host != source.authority.as_str())
        || req
            .uri()
            .path_and_query()
            .is_none_or(|path| path.as_str() != source.route)
        || req.uri().authority().is_some()
        || !matches!(
            req.method(),
            &Method::GET | &Method::HEAD | &Method::OPTIONS
        )
    {
        return failure();
    }
    let origin = match headers.get(ORIGIN) {
        None => "tauri://localhost",
        Some(origin) if origin == "tauri://localhost" => "tauri://localhost",
        Some(origin) if cfg!(debug_assertions) && origin == "http://127.0.0.1:5135" => {
            "http://127.0.0.1:5135"
        }
        _ => return failure(),
    };
    let builder = Response::builder()
        .header("Cache-Control", "no-store")
        .header("Access-Control-Allow-Origin", origin)
        .header(
            "Access-Control-Expose-Headers",
            "Accept-Ranges, Content-Length, Content-Range",
        )
        .header("X-Content-Type-Options", "nosniff");
    if req.method() == Method::OPTIONS {
        return builder
            .status(StatusCode::NO_CONTENT)
            .header("Access-Control-Allow-Methods", "GET, HEAD")
            .header("Access-Control-Allow-Headers", "Range")
            .body(empty())
            .unwrap();
    }
    let mut builder = builder
        .header("Content-Type", source.mime)
        .header("Accept-Ranges", "bytes");
    let size = source.length;
    let (offset, count) = if let Some(value) = headers.get(RANGE) {
        let segment = value
            .to_str()
            .ok()
            .filter(|s| !s.contains(',') && s.len() <= 80)
            .and_then(|s| http_range::HttpRange::parse(s, size).ok())
            .and_then(|ranges| ranges.first().copied())
            .filter(|r| r.length > 0 && r.start < size && r.length <= size - r.start);
        let Some(range) = segment else {
            return builder
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header("Content-Range", format!("bytes */{size}"))
                .body(empty())
                .unwrap();
        };
        builder = builder.status(StatusCode::PARTIAL_CONTENT).header(
            "Content-Range",
            format!(
                "bytes {}-{}/{size}",
                range.start,
                range.start + range.length - 1
            ),
        );
        (range.start, range.length)
    } else {
        (0, size)
    };
    let body = if req.method() == Method::HEAD {
        empty()
    } else {
        read(source.file.clone(), offset, count)
    };
    builder.header("Content-Length", count).body(body).unwrap()
}

async fn serve(listener: TcpListener, source: Arc<Source>, stop: CancellationToken) {
    let limit = Arc::new(Semaphore::new(12));
    loop {
        let Ok((socket, peer)) = (tokio::select! {
            _=stop.cancelled()=>break,
            result=listener.accept()=>result,
        }) else {
            break;
        };
        if !peer.ip().is_loopback() {
            continue;
        }
        let Ok(permit) = limit.clone().try_acquire_owned() else {
            continue;
        };
        let source = source.clone();
        let stop = stop.clone();
        tokio::spawn(async move {
            let _slot = permit;
            let service = service_fn(move |request| {
                let response = reply(&source, request);
                async move { Ok::<_, Infallible>(response) }
            });
            let conn = http1::Builder::new()
                .timer(TokioTimer::new())
                .max_buf_size(16384)
                .header_read_timeout(Duration::from_secs(8))
                .serve_connection(TokioIo::new(socket), service);
            tokio::select! {
                _=stop.cancelled()=>{},
                _=conn=>{},
            }
        });
    }
}

#[derive(serde::Serialize)]
pub(crate) struct Video {
    id: String,
    url: String,
}

async fn bind(path: &Path) -> Result<Video> {
    let extension = path
        .extension()
        .and_then(|x| x.to_str())
        .unwrap_or_default();
    let mime = match extension {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        _ => anyhow::bail!("Choose a video project."),
    };
    let file = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let meta = file.metadata()?;
    ensure!(
        meta.is_file() && meta.len() > 0,
        "The recording has no playable data."
    );
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .context("Stillcut could not open a local video player.")?;
    let authority = listener.local_addr()?.to_string();
    let id = random_name()?;
    let route = format!("/{id}.{extension}");
    let url = format!("http://{authority}{route}");
    let source = Arc::new(Source {
        file: Arc::new(file),
        authority,
        route,
        length: meta.len(),
        mime,
    });
    let stop = CancellationToken::new();
    {
        let mut players = PLAYERS.lock().unwrap();
        ensure!(players.len() < 16, "Close an open video and try again.");
        players.insert(id.clone(), stop.clone());
    }
    tokio::spawn(serve(listener, source, stop));
    Ok(Video { id, url })
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub(crate) async fn open_video(
    work: tauri::State<'_, crate::files::Work>,
    path: std::path::PathBuf,
) -> crate::Cmd<Video> {
    let file = crate::friendly(work.checked_media(&path))?;
    crate::friendly(bind(&file).await)
}

#[cfg_attr(target_os = "linux", tauri::command)]
pub(crate) fn close_video(id: String) {
    if let Some(stop) = PLAYERS.lock().unwrap().remove(&id) {
        stop.cancel()
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn close_all() {
    for (_, stop) in PLAYERS.lock().unwrap().drain() {
        stop.cancel()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn ranges_share_one_open_file_until_close() {
        let dir = std::env::temp_dir().join(random_name().unwrap());
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("video.mp4");
        let data = (0..920_000usize)
            .map(|i| (i % 251) as u8)
            .collect::<Vec<_>>();
        std::fs::write(&path, &data).unwrap();
        let Video { id, url } = bind(&path).await.unwrap();
        std::fs::rename(&path, dir.join("moved.mp4")).unwrap();
        std::fs::write(&path, b"new capture").unwrap();
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(4))
            .build()
            .unwrap();
        let info = client.head(&url).send().await.unwrap();
        assert_eq!(info.status(), 200);
        assert_eq!(info.headers()["content-length"], "920000");
        assert_eq!(info.headers()["content-type"], "video/mp4");
        let a = client
            .get(&url)
            .header("Range", "bytes=100-640099")
            .header("Origin", "tauri://localhost")
            .send();
        let b = client.get(&url).header("Range", "bytes=-37").send();
        let (a, b) = tokio::try_join!(a, b).unwrap();
        assert_eq!(a.status(), 206);
        assert_eq!(a.headers()["content-range"], "bytes 100-640099/920000");
        assert_eq!(
            a.headers()["access-control-allow-origin"],
            "tauri://localhost"
        );
        assert_eq!(a.bytes().await.unwrap().as_ref(), &data[100..640100]);
        assert_eq!(b.bytes().await.unwrap().as_ref(), &data[920000 - 37..]);
        let bad = client
            .get(&url)
            .header("Range", "bytes=920000-")
            .send()
            .await
            .unwrap();
        assert_eq!(bad.status(), 416);
        assert_eq!(
            client
                .get(&url)
                .header("Origin", "https://example.org")
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
        assert_eq!(
            client
                .get(format!("{url}/other"))
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
        assert_eq!(
            client
                .get(&url)
                .send()
                .await
                .unwrap()
                .bytes()
                .await
                .unwrap()
                .as_ref(),
            &data
        );
        close_video(id);
        tokio::task::yield_now().await;
        assert!(client.get(&url).send().await.is_err());
        assert!(bind(&dir.join("not-a-video.png")).await.is_err());
        let link = dir.join("link.mp4");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert!(bind(&link).await.is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
