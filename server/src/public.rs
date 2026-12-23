use crate::{
    App, Clock, db,
    error::*,
    rand_str,
    storage::{self, Item},
};
use axum::{
    Json,
    body::{Body, Bytes},
    extract::{Path, State},
    http::{HeaderMap, Request, StatusCode, Uri, header},
    response::{Html, IntoResponse, Redirect, Response},
};
use rusqlite::params;
use serde::Deserialize;
use serde_json::{Value, json};
use tower::ServiceExt;
use tower_http::services::ServeFile;

pub const PAGES: &[&str] = &[
    "/",
    "/capture",
    "/editor",
    "/sharing",
    "/download",
    "/docs",
    "/docs/self-hosting",
    "/docs/storage",
    "/docs/api",
    "/docs/import",
    "/docs/ai",
    "/docs/devices",
    "/docs/screenshots",
    "/docs/recording",
    "/docs/sharing",
    "/changelog",
    "/security",
    "/help",
    "/terms",
    "/privacy",
    "/aup",
    "/report",
];
pub const DASHBOARD: &[&str] = &["/app", "/app/settings", "/app/import"];
const DOWNLOADS: &[&str] = &[
    "SHA256SUMS",
    "Stillcut-launch.mp4",
    "Stillcut-selfhost.zip",
    "Stillcut-mac-arm64.dmg",
    "Stillcut-mac-x64.dmg",
    "Stillcut-windows-x64.exe",
    "Stillcut-windows-arm64.exe",
    "Stillcut-windows-x64.zip",
    "Stillcut-windows-arm64.zip",
    "Stillcut-linux-x64.AppImage",
    "Stillcut-linux-x64.deb",
    "Stillcut-linux-arm64.deb",
    "Stillcut-extension.zip",
    "Stillcut-source.zip",
    "Stillcut-server-mac-arm64.zip",
    "Stillcut-server-linux-amd64.tar.gz",
    "Stillcut-server-linux-arm64.tar.gz",
];
pub async fn config(State(a): State<App>) -> Json<Value> {
    let c = &a.cfg;
    let files = DOWNLOADS
        .iter()
        .copied()
        .filter(|name| c.downloads.join(name).is_file())
        .collect::<Vec<_>>();
    Json(
        json!({"product":"Stillcut","origin":c.base,"webOrigin":c.dashboard,
            "features":{"transcript":c.assist.transcription,"plan":c.assist.editor},
            "storage":{"direct": c.bucket.is_some(),"endpoint":c.bucket.as_ref().map(|s|&s.origin)},
            "operator":c.operator,"location":c.jurisdiction,"contact":c.contact,"uploadKey":!c.access_key.is_empty(),
            "limit":c.max_upload,"seconds":c.max_duration,"libraryLimit":c.max_library,"maxItems":storage::CAP,"downloads":files,"version":env!("CARGO_PKG_VERSION")}),
    )
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
fn site_head(origin: &str) -> String {
    format!(
        r#"<title>Stillcut — Screenshots and screen recordings</title>
<meta name="description" content="Take a screenshot, record your screen and turn either into a polished walkthrough. Share it on your own Stillcut server.">
<meta property="og:title" content="Stillcut — Screenshots and screen recordings">
<meta property="og:description" content="Capture, edit and share your screen in one place.">
<meta property="og:type" content="website">
<meta property="og:url" content="{origin}/">
<meta property="og:site_name" content="Stillcut">
<meta property="og:image" content="{origin}/social.png">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="The Stillcut editor with a sample project and a timeline of captions, zooms and clips.">
<meta name="twitter:image" content="{origin}/social.png">
<meta name="twitter:card" content="summary_large_image">"#
    )
}
fn share_head(origin: &str, item: &Item) -> String {
    let id = &item.id;
    let title = escape(&item.title);
    let kind = if item.video { "video.other" } else { "website" };
    let video = format!("{origin}/m/{id}/clip.mp4");
    let poster = format!("{origin}/m/{id}/preview.jpg");
    let full = !item.video && item.bytes < 8 * 1024 * 1024 && item.height.max(item.width) <= 4096;
    let img = if full {
        format!("{origin}/m/{id}/shot.png")
    } else {
        poster
    };
    let img_type = if full { "image/png" } else { "image/jpeg" };
    let (w, h) = (item.width, item.height);
    let (pw, ph) = if full {
        (w, h)
    } else {
        let scale = (1280. / w as f64).min(1000. / h as f64).min(1.);
        (
            ((w as f64 * scale).round() as u32).max(1),
            ((h as f64 * scale).round() as u32).max(1),
        )
    };
    let label = if item.video {
        let secs = item.duration.round() as u64;
        format!("Recording · {}:{:02}", secs / 60, secs % 60)
    } else {
        "Screenshot".to_owned()
    };
    let desc = format!("{label} · {w} × {h}");
    let card = if item.video {
        "player"
    } else {
        "summary_large_image"
    };
    let mut out = format!(
        r##"<title>{title} — Stillcut</title>
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="description" content="{desc}">
<link rel="canonical" href="{origin}/s/{id}">
<meta property="og:type" content="{kind}">
<meta property="og:site_name" content="Stillcut">
<meta property="og:title" content="{title}">
<meta property="og:description" content="{desc}">
<meta property="og:url" content="{origin}/s/{id}">
<meta property="og:image" content="{img}">
<meta property="og:image:url" content="{img}">
<meta property="og:image:type" content="{img_type}">
<meta property="og:image:width" content="{pw}">
<meta property="og:image:height" content="{ph}">
<meta property="og:image:alt" content="{title}">
<meta name="twitter:card" content="{card}">
<meta name="twitter:title" content="{title}">
<meta name="twitter:description" content="{desc}">
<meta name="twitter:image" content="{img}">"##
    );
    if origin.starts_with("https://") {
        out += &format!(r#"<meta property="og:image:secure_url" content="{img}">"#);
    }
    if item.video {
        out += &format!(
            r#"
<meta property="og:video" content="{video}">
<meta property="og:video:url" content="{video}">
<meta property="og:video:type" content="video/mp4">
<meta property="og:video:width" content="{w}">
<meta property="og:video:height" content="{h}">
<meta property="video:duration" content="{}">
<meta name="twitter:player" content="{video}">
<meta name="twitter:player:stream" content="{video}">
<meta name="twitter:player:stream:content_type" content="video/mp4">
<meta name="twitter:player:width" content="{w}">
<meta name="twitter:player:height" content="{h}">"#,
            item.duration.ceil() as u64
        );
        if origin.starts_with("https://") {
            out += &format!(r#"<meta property="og:video:secure_url" content="{video}">"#);
        }
    }
    out
}
/// Resolve the canonical URL once. Prerendered pages contain no cookies,
/// user media, or account state and are shared between requests.
pub fn load_pages(
    cfg: &crate::Config,
) -> anyhow::Result<std::collections::HashMap<&'static str, Bytes>> {
    let mut pages = std::collections::HashMap::new();
    let dir = cfg.web.join("pages");
    if dir.is_dir() {
        let origin = escape(&cfg.base);
        for &path in PAGES {
            let name = if path == "/" {
                "home".to_owned()
            } else {
                path[1..].replace('/', "-")
            };
            let file = dir.join(format!("{name}.html"));
            let source = std::fs::read_to_string(file)?;
            pages.insert(
                path,
                Bytes::from(source.replace("https://stillcut.invalid", &origin)),
            );
        }
    }
    Ok(pages)
}
fn on_dashboard(a: &App, h: &HeaderMap) -> bool {
    a.cfg.base != a.cfg.dashboard
        && h.get(header::HOST)
            .and_then(|host| host.to_str().ok())
            .is_some_and(|host| {
                host.eq_ignore_ascii_case(a.cfg.dashboard.split_once("://").unwrap().1)
            })
}
pub async fn index(State(a): State<App>, h: HeaderMap, uri: Uri) -> Response {
    let path = uri.path();
    let workspace = DASHBOARD.contains(&path);
    if a.cfg.base != a.cfg.dashboard {
        let web = on_dashboard(&a, &h);
        let suffix = uri.path_and_query().map_or(path, |p| p.as_str());
        let to = match (web, path, workspace) {
            (true, "/", _) => Some(format!("{}/app{}", a.cfg.dashboard, &suffix[1..])),
            (false, _, true) => Some(format!("{}{}", a.cfg.dashboard, suffix)),
            (true, _, false) => Some(format!("{}{}", a.cfg.base, suffix)),
            _ => None,
        };
        if let Some(target) = to {
            return Redirect::temporary(&target).into_response();
        }
    }
    if let Some(content) = a.pages.get(path) {
        return Html(content.clone()).into_response();
    }
    let meta = if workspace {
        r#"<title>Stillcut — Dashboard</title><meta name="robots" content="noindex,nofollow">"#
            .to_owned()
    } else {
        site_head(&a.cfg.base)
    };
    Html(a.index.replace("<!--stillcut-head-->", &meta)).into_response()
}
pub async fn robots(State(a): State<App>, h: HeaderMap) -> String {
    if on_dashboard(&a, &h) {
        return "User-agent: *\nDisallow: /\n".into();
    }
    format!(
        "User-agent: *\nDisallow: /api/\nDisallow: /app\nDisallow: /report\nSitemap: {}/sitemap.xml\n",
        a.cfg.base
    )
}
pub async fn sitemap(State(a): State<App>) -> impl IntoResponse {
    let base = escape(&a.cfg.base);
    let mut xml=r#"<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">"#.to_owned();
    for &path in PAGES {
        if path != "/report" {
            xml.push_str(&format!("<url><loc>{base}{path}</loc></url>"));
        }
    }
    xml.push_str("</urlset>");
    (
        [(header::CONTENT_TYPE, "application/xml; charset=utf-8")],
        xml,
    )
}
async fn find(a: &App, id: String) -> Result<Item> {
    if !storage::valid_id(&id) {
        return Err(missing());
    }
    db(a, move |sql| storage::load(sql, &id)).await
}
pub async fn share(State(a): State<App>, Path(id): Path<String>) -> Result<Response> {
    let (status, head, fallback) = match find(&a, id.clone()).await {
        Ok(item) => {
            let alt = escape(&item.title);
            let html = if item.video {
                format!(
                    r#"<video controls playsinline preload="metadata" style="max-width:100%" poster="/m/{id}/preview.jpg" src="/m/{id}/clip.mp4"></video>"#
                )
            } else {
                format!(r#"<img style="max-width:100%" src="/m/{id}/shot.png" alt="{alt}">"#)
            };
            (
                StatusCode::OK,
                share_head(&a.cfg.base, &item),
                format!("<h1>{alt}</h1>{html}"),
            )
        }
        Err(e) if e.0 == StatusCode::NOT_FOUND => (
            StatusCode::NOT_FOUND,
            "<title>Capture unavailable — Stillcut</title>".into(),
            "This capture is no longer available.".into(),
        ),
        Err(e) => return Err(e),
    };
    let doc = a
        .index
        .replace("<!--stillcut-head-->", &head)
        .replace("<!--stillcut-fallback-->", &fallback);
    Ok((
        status,
        [
            ("x-robots-tag", "noindex, nofollow, noarchive"),
            ("cache-control", "no-store"),
        ],
        Html(doc),
    )
        .into_response())
}
pub async fn info(State(a): State<App>, Path(id): Path<String>) -> Result<Json<Item>> {
    Ok(Json(find(&a, id).await?))
}

pub async fn serve_media(
    State(a): State<App>,
    Path((id, file)): Path<(String, String)>,
    req: Request<Body>,
) -> Result<Response> {
    let item = find(&a, id.clone()).await?;
    if file != "preview.jpg" && file != item.filename() {
        return Err(missing());
    }
    let download = req.uri().query() == Some("download=1");
    let mime = if file == "preview.jpg" {
        "image/jpeg"
    } else if item.video {
        "video/mp4"
    } else {
        "image/png"
    };
    let mut res = crate::bucket::serve(&a, "media", &id, &file, mime, req).await?;
    let h = res.headers_mut();
    h.insert("access-control-allow-origin", "*".parse()?);
    h.insert(
        "access-control-expose-headers",
        "Content-Length, Content-Range, Accept-Ranges".parse()?,
    );
    h.insert("x-robots-tag", "noindex, noarchive".parse()?);
    h.insert(
        header::CACHE_CONTROL,
        "public, max-age=0, must-revalidate".parse()?,
    );
    if download {
        h.insert(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"stillcut-{}-{}\"", &id[..8], file).parse()?,
        );
    }
    Ok(res)
}

pub async fn download(
    State(a): State<App>,
    Path(file): Path<String>,
    req: Request<Body>,
) -> Result<Response> {
    if !DOWNLOADS.contains(&file.as_str()) || !a.cfg.downloads.join(&file).is_file() {
        return Err(missing());
    }
    let mut res = ServeFile::new(a.cfg.downloads.join(&file))
        .oneshot(req)
        .await?
        .into_response();
    let disposition = if file == "Stillcut-launch.mp4" {
        "inline"
    } else {
        "attachment"
    };
    res.headers_mut().insert(
        header::CONTENT_DISPOSITION,
        format!("{disposition}; filename=\"{file}\"").parse()?,
    );
    Ok(res)
}

#[derive(Deserialize)]
pub struct Notice {
    item: String,
    reason: String,
    detail: String,
    #[serde(default)]
    email: String,
}
pub async fn report(State(a): State<App>, Json(n): Json<Notice>) -> Result<Json<Value>> {
    if !storage::valid_id(&n.item) {
        return Err(bad("Enter a Stillcut share link."));
    }
    if !matches!(
        n.reason.as_str(),
        "privacy" | "copyright" | "abuse" | "safety" | "illegal" | "spam" | "other"
    ) {
        return Err(bad("Select the reason for this report."));
    }
    if !(5..=2000).contains(&n.detail.trim().chars().count()) {
        return Err(bad("Describe the issue in 5 to 2,000 characters."));
    }
    if !n.email.is_empty()
        && (!n.email.contains('@')
            || n.email.len() > 254
            || n.email.chars().any(|c| c.is_control() || c.is_whitespace()))
    {
        return Err(bad("Check the email address."));
    }
    db(&a, move |sql| {
        let id = rand_str::<10>();
        sql.execute(
            "INSERT INTO reports VALUES(?,?,?,?,?,?)",
            params![id, n.item, n.reason, n.detail, n.email, Clock::now()],
        )?;
        eprintln!("Abuse report {id} received. Run stillcut reports to review.");
        Ok(Json(json!({"receipt":id})))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn safe_head() {
        let mut i = Item {
            id: "1".repeat(22),
            title: "</title><script>alert(\"&\")</script>".into(),
            video: true,
            width: 1920,
            height: 1080,
            duration: 1.9,
            bytes: 1024,
            created: 9,
            expires: None,
            feedback: false,
            guide_revision: None,
        };
        let h = share_head("https://clips.test", &i);
        assert!(
            h.contains("og:video:secure_url")
                && h.contains("video/mp4")
                && h.contains("/clip.mp4")
                && h.contains("preview.jpg")
        );
        assert!(!h.contains("<script>"));
        assert!(h.contains("&quot;&amp;&quot;"));
        i.video = false;
        let h = share_head("https://clips.test", &i);
        assert!(h.contains("shot.png") && !h.contains("og:video"));
    }
}
