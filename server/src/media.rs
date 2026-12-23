use crate::{
    App, Clock, db,
    error::*,
    library, rand_str,
    storage::{self, Item, Work},
};
use axum::{
    Json,
    body::Body,
    extract::{Query, State},
    http::{HeaderMap, StatusCode, header},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use http_body_util::BodyExt;
use rusqlite::params;
use serde::Deserialize;
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{fs, io::AsyncWriteExt, process::Command, time::timeout};

#[derive(Deserialize)]
pub struct Upload {
    kind: String,
    #[serde(default)]
    ttl: i64,
    ticket: Option<String>,
}

#[derive(Deserialize)]
struct Report {
    streams: Vec<Track>,
    format: Format,
}
#[derive(Deserialize)]
struct Track {
    #[serde(default)]
    codec_type: String,
    #[serde(default)]
    codec_name: String,
    #[serde(default)]
    pix_fmt: String,
    #[serde(default)]
    width: u32,
    #[serde(default)]
    height: u32,
    #[serde(default)]
    side_data_list: Vec<Side>,
    duration: Option<String>,
}
#[derive(Deserialize)]
struct Side {
    rotation: Option<f64>,
}
#[derive(Deserialize)]
struct Format {
    format_name: String,
    duration: Option<String>,
}
pub struct Probe {
    pub width: u32,
    pub height: u32,
    pub duration: f64,
    pub audio: usize,
    copy: bool,
}
fn invalid() -> Error {
    Error(
        StatusCode::UNPROCESSABLE_ENTITY,
        "Choose a readable PNG, JPG, WebP, MP4, MOV or WebM file.",
    )
}
fn too_long() -> Error {
    bad("This recording is longer than the server allows. Trim it and try again.")
}
fn analyze(report: Report, video: bool, max_seconds: u64) -> Result<Probe> {
    let s = report
        .streams
        .iter()
        .find(|t| t.codec_type == "video")
        .ok_or_else(invalid)?;
    let audio: Vec<_> = report
        .streams
        .iter()
        .filter(|t| t.codec_type == "audio")
        .collect();
    let mut width = s.width;
    let mut height = s.height;
    let rotation = s
        .side_data_list
        .iter()
        .find_map(|r| r.rotation)
        .unwrap_or_default();
    if (rotation.round() as i32).rem_euclid(180) == 90 {
        std::mem::swap(&mut width, &mut height);
    }
    let pixels = width as u64 * height as u64;
    let max_pixels = if video { 4096 * 2304 } else { 40_000_000 };
    if pixels == 0 || pixels > max_pixels || width.max(height) > if video { 7680 } else { 32768 } {
        return Err(bad(
            "Maximum resolution is 40 megapixels for images or 4K for video.",
        ));
    }
    let kind = report
        .format
        .format_name
        .split(',')
        .next()
        .unwrap_or_default();
    let mut duration = 0.;
    let copy = if video {
        if !matches!(kind, "mov" | "matroska" | "webm" | "mp4")
            || !matches!(
                s.codec_name.as_str(),
                "h264" | "hevc" | "vp9" | "vp8" | "av1" | "mpeg4" | "prores"
            )
            || audio.len() > 2
        {
            return Err(invalid());
        }
        duration = report
            .format
            .duration
            .as_ref()
            .or(s.duration.as_ref())
            .and_then(|v| v.parse::<f64>().ok())
            .unwrap_or_default();
        if !duration.is_finite() || duration < 0. {
            return Err(invalid());
        }
        if duration > max_seconds as f64 + 0.15 {
            return Err(too_long());
        }
        kind == "mov"
            && s.codec_name == "h264"
            && s.pix_fmt == "yuv420p"
            && rotation == 0.
            && duration > 0.
            && audio.len() <= 1
            && audio.iter().all(|a| a.codec_name == "aac")
    } else {
        if !matches!(kind, "png_pipe" | "jpeg_pipe" | "webp_pipe" | "image2")
            || !matches!(s.codec_name.as_str(), "png" | "mjpeg" | "webp")
        {
            return Err(invalid());
        }
        false
    };
    Ok(Probe {
        width,
        height,
        duration,
        audio: audio.len(),
        copy,
    })
}

pub fn sandbox(bin: &str) -> Command {
    let mut c = Command::new(bin);
    for (name, _) in std::env::vars_os() {
        if name.to_string_lossy().starts_with("STILLCUT_") {
            c.env_remove(name);
        }
    }
    c.env_remove("OPENAI_API_KEY")
        .env_remove("FFREPORT")
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-max_alloc",
            "268435456",
            "-protocol_whitelist",
            "file",
            "-format_whitelist",
            "png_pipe,jpeg_pipe,webp_pipe,image2,mov,mp4,m4a,3gp,3g2,mj2,matroska,webm",
            "-threads",
            "2",
            "-max_pixels",
            "40000000",
        ]);
    c
}
pub async fn probe(a: &App, path: &Path, video: bool) -> Result<Probe> {
    let mut c = sandbox(&a.cfg.ffprobe);
    c.args(["-show_entries","stream=codec_name,codec_type,width,height,pix_fmt,duration:stream_side_data=rotation:format=format_name,duration","-of","json","-i"]).arg(path);
    let output = timeout(Duration::from_secs(18), c.output())
        .await
        .map_err(|_| invalid())??;
    if !output.status.success() {
        return Err(invalid());
    }
    analyze(
        serde_json::from_slice(&output.stdout).map_err(|_| invalid())?,
        video,
        a.cfg.max_duration,
    )
}

pub async fn execute(c: &mut Command, secs: u64) -> Result<()> {
    let exit = timeout(Duration::from_secs(secs), c.stdout(Stdio::null()).status())
        .await
        .map_err(|_| {
            Error(
                StatusCode::GATEWAY_TIMEOUT,
                "Media processing took too long. Try a shorter capture.",
            )
        })??;
    if !exit.success() {
        return Err(invalid());
    }
    Ok(())
}

async fn prepare(a: &App, dir: &Path, video: bool) -> Result<(Probe, u64, u64)> {
    let input = dir.join("source");
    let output = dir.join(if video { "clip.mp4" } else { "shot.png" });
    let thumb = dir.join("preview.jpg");
    let p = probe(a, &input, video).await?;
    let mut c = sandbox(&a.cfg.ffmpeg);
    c.args([
        "-nostdin",
        "-filter_threads",
        "2",
        "-filter_complex_threads",
        "2",
        "-i",
    ])
    .arg(&input)
    .args([
        "-map",
        "0:v:0",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-dn",
        "-sn",
        "-fs",
    ])
    .arg((a.cfg.max_upload + 1).to_string());
    if video {
        c.arg("-t").arg((a.cfg.max_duration + 1).to_string());
        if p.copy {
            c.args(["-map", "0:a:0?", "-c", "copy"]);
        } else {
            c.args([
                "-vf",
                "scale=w=trunc(iw/2)*2:h=trunc(ih/2)*2,setsar=1,format=yuv420p",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "20",
                "-maxrate",
                "18M",
                "-bufsize",
                "24M",
                "-fpsmax",
                "120",
                "-threads:v",
                "2",
            ]);
            if p.audio == 2 {
                c.args([
                    "-filter_complex",
                    "[0:a:0][0:a:1]amix=inputs=2:duration=longest:dropout_transition=0[a]",
                    "-map",
                    "[a]",
                ]);
            } else {
                c.args(["-map", "0:a:0?"]);
            }
            c.args(["-c:a", "aac", "-ac", "2", "-b:a", "160k"]);
        }
        c.args(["-movflags", "+faststart"]);
    } else {
        c.args([
            "-frames:v",
            "1",
            "-vf",
            "format=rgba",
            "-c:v",
            "png",
            "-compression_level",
            "3",
            "-threads:v",
            "2",
            "-f",
            "image2",
            "-update",
            "1",
        ]);
    }
    c.arg(&output);
    execute(
        &mut c,
        if video {
            (a.cfg.max_duration + 120).min(3600)
        } else {
            60
        },
    )
    .await?;
    let bytes = fs::metadata(&output).await?.len();
    if bytes == 0 {
        return Err(invalid());
    }
    if bytes >= a.cfg.max_upload {
        return Err(too_large());
    }
    let result = probe(a, &output, video).await?;
    if video && result.duration <= 0. {
        return Err(invalid());
    }
    if video && p.duration > result.duration + 0.5 {
        return Err(bad(
            "The full recording could not be processed. Try trimming or compressing it.",
        ));
    }
    let mut preview = sandbox(&a.cfg.ffmpeg);
    preview.args(["-nostdin", "-filter_threads", "1"]);
    if video && result.duration > 1.5 {
        preview.args(["-ss", "0.5"]);
    }
    preview.arg("-i").arg(&output)
        .args(["-map_metadata","-1","-frames:v","1","-vf","scale='min(1280,iw)':'min(1000,ih)':force_original_aspect_ratio=decrease,format=yuvj420p","-q:v","3","-threads:v","1","-f","image2","-update","1"]).arg(&thumb);
    execute(&mut preview, 30).await?;
    let thumb_size = fs::metadata(&thumb).await?.len();
    if thumb_size == 0 {
        return Err(invalid());
    }
    fs::remove_file(input).await?;
    Ok((result, bytes, thumb_size))
}

pub async fn receive(mut body: Body, file: &Path, limit: u64) -> Result<()> {
    let mut sink =
        tokio::io::BufWriter::with_capacity(256 * 1024, fs::File::create_new(file).await?);
    let mut bytes = 0u64;
    while let Some(frame) = timeout(Duration::from_secs(30), body.frame())
        .await
        .map_err(|_| bad("Upload stalled."))?
    {
        if let Ok(chunk) = frame.map_err(|_| bad("Upload interrupted."))?.into_data() {
            bytes += chunk.len() as u64;
            if bytes > limit {
                return Err(too_large());
            }
            sink.write_all(&chunk).await?;
        }
    }
    if bytes == 0 {
        return Err(invalid());
    }
    sink.flush().await?;
    Ok(())
}

pub async fn upload(
    State(app): State<App>,
    Query(opts): Query<Upload>,
    h: HeaderMap,
    body: Body,
) -> Result<(StatusCode, Json<Item>)> {
    let user = crate::keys::access(&app, &h, "upload").await?;
    let video = match opts.kind.as_str() {
        "image" => false,
        "video" => true,
        _ => return Err(invalid()),
    };
    let name = if let Some(value) = h.get("x-stillcut-name") {
        let raw = B64
            .decode(value.as_bytes())
            .map_err(|_| bad("Invalid title."))?;
        library::title(std::str::from_utf8(&raw).map_err(|_| bad("Invalid title."))?)?
    } else {
        if video { "Recording" } else { "Screenshot" }.to_owned()
    };
    library::expiry(opts.ttl)?;
    let size = h
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok()?.parse::<u64>().ok())
        .unwrap_or_default();
    if size > app.cfg.max_upload {
        return Err(too_large());
    }
    let _slot = app.receiving.try_acquire().map_err(|_| busy())?;
    let ctx = app.clone();
    let owner = user.owner.clone();
    db(&app, move |c| {
        storage::check_storage(c, &ctx, &owner, 0)?;
        if fs2::available_space(&ctx.cfg.data)? < size.saturating_mul(2) + 64 * 1024 * 1024 {
            return Err(Error(
                StatusCode::INSUFFICIENT_STORAGE,
                "The server is out of disk space.",
            ));
        }
        Ok(())
    })
    .await?;
    let work = Work::new(&app.cfg.data).await?;
    timeout(Duration::from_secs(1800), async {
        let path = work.0.join("source");
        match opts.ticket {
            Some(ticket) => crate::bucket::receive(&app, &user, ticket, "media", &path).await,
            None => receive(body, &path, app.cfg.max_upload).await,
        }
    })
    .await
    .map_err(|_| bad("The upload timed out."))??;
    let _job = timeout(Duration::from_secs(180), app.jobs.acquire())
        .await
        .map_err(|_| busy())?
        .map_err(|_| busy())?;
    let (meta, bytes, thumb) = prepare(&app, &work.0, video).await?;
    let item = Item {
        id: rand_str::<16>(),
        title: name,
        video,
        width: meta.width,
        height: meta.height,
        duration: meta.duration,
        bytes,
        created: Clock::now(),
        feedback: false,
        guide_revision: None,
        expires: library::expiry(opts.ttl)?,
    };
    crate::bucket::save(
        &app,
        "media",
        &item.id,
        &work.0,
        &[item.filename(), "preview.jpg"],
    )
    .await?;
    let ctx = app.clone();
    db(&app,move|conn|{
        let tx=conn.transaction()?;
        crate::keys::active(&tx,&user)?;
        storage::check_storage(&tx,&ctx,&user.owner,bytes+thumb)?;
        tx.execute("INSERT INTO items (id,owner,title,video,width,height,duration,bytes,thumb,created,expires) VALUES (?,?,?,?,?,?,?,?,?,?,?)",params![item.id,user.owner,item.title,item.video,item.width,item.height,item.duration,item.bytes,thumb,item.created,item.expires])?;
        crate::bucket::commit(&tx,&ctx,"media",&item.id,&work.0)?;
        if let Err(e)=tx.commit(){storage::remove_files(&ctx.cfg.data,&item.id);return Err(e.into());}
        Ok((StatusCode::CREATED,Json(item)))
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn report(name: &str, width: u32, height: u32, seconds: f64) -> Report {
        Report {
            streams: vec![Track {
                codec_type: "video".into(),
                codec_name: "h264".into(),
                pix_fmt: "yuv420p".into(),
                width,
                height,
                side_data_list: vec![],
                duration: None,
            }],
            format: Format {
                format_name: name.into(),
                duration: Some(seconds.to_string()),
            },
        }
    }
    #[test]
    fn allowlist() {
        assert!(analyze(report("mov", 1920, 1080, 20.), true, 30).is_ok_and(|p| p.copy));
        assert!(analyze(report("mov", 1920, 1080, 20.), false, 30).is_err());
        assert!(analyze(report("hls", 1920, 1080, 20.), true, 30).is_err());
        assert!(analyze(report("mov", 1920, 1080, 42.), true, 30).is_err());
        assert!(analyze(report("mov", u32::MAX, u32::MAX, 20.), true, 30).is_err());
    }
}
