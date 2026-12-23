//! The operator's sharing server has no authority over executable updates.
//! Only a signed release manifest and a version-bound updater signature can
//! authorize installation. The webview never supplies a URL or package bytes.
use crate::{Cmd, capture::Recorder, friendly, ui};
use anyhow::{Context, Result, ensure};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use minisign_verify::{PublicKey, Signature};
use reqwest::{Client, Url, redirect};
use semver::Version;
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;
use tauri::{AppHandle, Manager, ipc::Channel};
use tauri_plugin_updater::{Update, UpdaterExt};

const REPO: &str = "https://github.com/stillcut-app/stillcut";
const FEED: &str = "Stillcut-update.json";
const KEY: &str = include_str!("../updater.pub");
const MAX_PACKAGE: usize = 180 << 20;
#[derive(Default)]
pub(crate) struct Updates(tokio::sync::Mutex<()>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Available {
    current: String,
    version: Option<String>,
}

fn allowed_redirect(url: &Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && matches!(
            url.host_str(),
            Some(
                "github.com"
                    | "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
                    | "github-releases.githubusercontent.com"
            )
        )
}

pub(crate) fn client() -> Result<Client> {
    Ok(Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(8))
        .redirect(redirect::Policy::custom(|r| {
            if r.previous().len() <= 5 && allowed_redirect(r.url()) {
                r.follow()
            } else {
                r.stop()
            }
        }))
        .user_agent(concat!("Stillcut/", env!("CARGO_PKG_VERSION")))
        .build()?)
}

async fn get(
    client: &Client,
    url: &str,
    limit: usize,
    progress: Option<&Channel<u8>>,
) -> Result<Vec<u8>> {
    let transfer = progress.is_some();
    let mut res = client
        .get(url)
        .timeout(Duration::from_secs(if transfer { 480 } else { 18 }))
        .send()
        .await
        .map_err(|_| anyhow::anyhow!("Could not reach GitHub Releases. Check your connection."))?;
    ensure!(
        res.status() == reqwest::StatusCode::OK,
        "Release unavailable on GitHub ({}). Try again later.",
        res.status().as_u16()
    );
    let length = res.content_length().unwrap_or(0);
    ensure!(
        length <= limit as u64,
        "Update file exceeds the download limit."
    );
    let mut output = Vec::with_capacity(length as usize);
    let mut reported = 0;
    while let Some(bytes) = res
        .chunk()
        .await
        .map_err(|_| anyhow::anyhow!("Download interrupted. Try again."))?
    {
        ensure!(
            bytes.len() <= limit - output.len(),
            "Update file exceeds the download limit."
        );
        output.extend_from_slice(&bytes);
        if length > 0
            && let Some(ch) = progress
        {
            let percent = (100 * output.len() as u64 / length).min(99) as u8;
            if percent > reported {
                let _ = ch.send(percent);
                reported = percent;
            }
        }
    }
    ensure!(
        !output.is_empty() && (length == 0 || output.len() == length as usize),
        "Incomplete download."
    );
    Ok(output)
}

fn decode(data: &[u8]) -> Result<String> {
    Ok(String::from_utf8(
        STANDARD.decode(std::str::from_utf8(data)?.trim())?,
    )?)
}

fn authenticated(data: &[u8], signature: &[u8], public_key: &str) -> Result<Version> {
    let key = PublicKey::decode(&decode(public_key.as_bytes())?)?;
    let signature = Signature::decode(&decode(signature)?)?;
    key.verify(data, &signature, true)?;
    let signed = signature
        .trusted_comment()
        .split_whitespace()
        .find_map(|s| s.strip_prefix("version:"))
        .context("Missing signed version.")?;
    let version = Version::parse(signed)?;
    ensure!(
        version.pre.is_empty() && version.build.is_empty(),
        "Expected a stable release."
    );
    Ok(version)
}

fn manifest(bytes: &[u8], sig: &[u8]) -> Result<Value> {
    let signed = authenticated(bytes, sig, KEY)
        .context("Untrusted update manifest. No changes were made.")?;
    let data: Value = serde_json::from_slice(bytes)?;
    ensure!(
        data["version"] == signed.to_string(),
        "Release version mismatch."
    );
    Ok(data)
}

fn init_target(os: &str, arch: &str) -> Result<(String, String)> {
    let suffix = match arch {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        _ => anyhow::bail!("No updater available for this architecture."),
    };
    let (platform, file) = match os {
        "macos" => ("darwin", format!("Stillcut-mac-{suffix}.app.tar.gz")),
        "windows" => ("windows", format!("Stillcut-windows-{suffix}.exe")),
        "linux" => ("linux", format!("Stillcut-linux-{suffix}.deb")),
        _ => anyhow::bail!("No updater available for this operating system."),
    };
    Ok((format!("{platform}-{arch}"), file))
}

async fn latest(client: &Client) -> Result<Value> {
    let endpoint = format!("{REPO}/releases/latest/download/{FEED}");
    let bytes = get(client, &endpoint, 128 << 10, None).await?;
    let sig = get(client, &format!("{endpoint}.sig"), 4096, None).await?;
    manifest(&bytes, &sig)
}

async fn check(app: &AppHandle, client: &Client) -> Result<Option<Update>> {
    let (platform, filename) = init_target(std::env::consts::OS, std::env::consts::ARCH)?;
    let data = latest(client).await?;
    let updater = app.updater_builder().target(platform).build()?;
    let update = updater.restore_update(data)?;
    if let Some(ref release) = update {
        let version = &release.version;
        ensure!(
            release.download_url.as_str()
                == format!("{REPO}/releases/download/v{version}/{filename}"),
            "The update targets another platform or distribution."
        );
    }
    Ok(update)
}

#[tauri::command]
pub(crate) async fn update_check(app: AppHandle) -> Cmd<Available> {
    let updates = app.state::<Updates>();
    let _job = updates
        .0
        .try_lock()
        .map_err(|_| "An update is already in progress.")?;
    let available = friendly(check(&app, &friendly(client())?).await)?;
    Ok(Available {
        current: env!("CARGO_PKG_VERSION").into(),
        version: available.map(|u| u.version),
    })
}

#[tauri::command]
pub(crate) async fn update_install(
    app: AppHandle,
    version: String,
    progress: Channel<u8>,
) -> Cmd<()> {
    let updates = app.state::<Updates>();
    let _job = updates
        .0
        .try_lock()
        .map_err(|_| "An update is already in progress.")?;
    friendly(install(app.clone(), version, progress).await)
}

async fn install(app: AppHandle, version: String, progress: Channel<u8>) -> Result<()> {
    ensure!(
        cfg!(feature = "custom-protocol") && !cfg!(debug_assertions),
        "Updates require an installed release build."
    );
    #[cfg(target_os = "linux")]
    ensure!(
        matches!(
            tauri::utils::platform::bundle_type(),
            Some(tauri::utils::config::BundleType::Deb)
        ),
        "Install the Stillcut Debian package to enable updates."
    );
    #[cfg(target_os = "macos")]
    {
        let exe = std::env::current_exe()?;
        ensure!(
            exe.ends_with("Stillcut.app/Contents/MacOS/stillcut-desktop")
                && !exe.starts_with("/Volumes")
                && !exe.iter().any(|c| c == "AppTranslocation"),
            "Move Stillcut.app to Applications before updating."
        );
    }
    let client = client()?;
    let update = check(&app, &client)
        .await?
        .context("This version is up to date.")?;
    ensure!(
        update.version == version,
        "The available release changed. Check again to review it."
    );
    let payload = get(
        &client,
        update.download_url.as_str(),
        MAX_PACKAGE,
        Some(&progress),
    )
    .await?;
    let recorder = app.state::<Recorder>();
    let _pause = recorder.begin()?;
    ensure!(
        !crate::capture::replay::active(&app),
        "Turn off Instant replay before updating."
    );
    ensure!(!ui::selecting(&app), "Finish your current capture first.");
    // install() verifies the payload and its signed version again before
    // touching the application bundle or invoking the system installer.
    tauri::async_runtime::spawn_blocking(move || update.install(payload)).await??;
    let _ = progress.send(100);
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    const ORIGINAL: &str = "https://github.com/huntiezz/stillcut";

    fn check_legacy(index: &Value, legacy: &Value) -> Result<()> {
        let mut expected = index.clone();
        for item in expected["platforms"]
            .as_object_mut()
            .context("Missing platforms")?
            .values_mut()
        {
            let path = item["url"]
                .as_str()
                .and_then(|u| u.strip_prefix(REPO))
                .context("Unexpected package URL")?;
            item["url"] = Value::String(format!("{ORIGINAL}{path}"));
        }
        ensure!(
            legacy == &expected,
            "Older clients would receive a different release"
        );
        Ok(())
    }

    #[test]
    fn supported_packages_and_hosts() {
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(
            config["plugins"]["updater"]["endpoints"],
            serde_json::json!([format!("{REPO}/releases/latest/download/{FEED}")])
        );
        for arch in ["aarch64", "x86_64"] {
            for os in ["linux", "macos", "windows"] {
                let (target, name) = init_target(os, arch).unwrap();
                assert!(target.ends_with(arch) && name.starts_with("Stillcut-"));
            }
        }
        assert!(init_target("linux", "x86").is_err());
        assert!(allowed_redirect(
            &Url::parse("https://release-assets.githubusercontent.com/path").unwrap()
        ));
        assert!(!allowed_redirect(
            &Url::parse("https://example.org/").unwrap()
        ));
        assert!(!allowed_redirect(
            &Url::parse("http://github.com/").unwrap()
        ));
        assert_eq!(
            include_str!("../updater.pub").trim(),
            config["plugins"]["updater"]["pubkey"]
        );
    }

    #[test]
    fn both_update_channels_must_point_to_identical_signed_packages() {
        let data = serde_json::json!({
            "version": "1.0.2",
            "platforms": {"darwin-aarch64": {
                "url": format!("{REPO}/releases/download/v1.0.2/Stillcut-mac-arm64.app.tar.gz"),
                "signature": "same"
            }}
        });
        let mut legacy: Value =
            serde_json::from_str(&data.to_string().replace(REPO, ORIGINAL)).unwrap();
        assert!(check_legacy(&data, &legacy).is_ok());
        assert!(check_legacy(&data, &data).is_err());
        legacy["platforms"]["darwin-aarch64"]["signature"] = Value::String("different".into());
        assert!(check_legacy(&data, &legacy).is_err());
    }
    // Explicit post-release check. Fetch through the app's own redirect policy
    // and trust root, then verify every delivered installer without running it.
    #[tokio::test]
    #[ignore = "Downloads the live signed update feed and all six packages"]
    async fn published_feed() -> Result<()> {
        let client = client()?;
        let index = latest(&client).await?;
        if REPO == "https://github.com/stillcut-app/stillcut" {
            let endpoint = format!("{ORIGINAL}/releases/latest/download/latest.json");
            let bytes = get(&client, &endpoint, 128 << 10, None).await?;
            let sig = get(&client, &format!("{endpoint}.sig"), 4096, None).await?;
            check_legacy(&index, &manifest(&bytes, &sig)?)?;
        }
        let version = Version::parse(env!("CARGO_PKG_VERSION"))?;
        ensure!(
            index["version"] == version.to_string(),
            "Unexpected live version"
        );
        for arch in ["aarch64", "x86_64"] {
            for os in ["linux", "macos", "windows"] {
                let (platform, name) = init_target(os, arch)?;
                let entry = &index["platforms"][&platform];
                let url = format!("{REPO}/releases/download/v{version}/{name}");
                ensure!(entry["url"] == url, "Unexpected URL for {platform}");
                let sig = entry["signature"]
                    .as_str()
                    .context("Missing package signature")?;
                let bytes = get(&client, &url, MAX_PACKAGE, None).await?;
                ensure!(authenticated(&bytes, sig.as_bytes(), KEY)? == version);
                println!("Verified {name} ({} bytes) for {version}", bytes.len());
            }
        }
        Ok(())
    }

    #[test]
    fn signed_release_files() -> Result<()> {
        use std::{fs, path::PathBuf};
        let Some(dir) = std::env::var_os("STILLCUT_VERIFY_RELEASE") else {
            return Ok(());
        };
        let dir = PathBuf::from(dir);
        let read_manifest = |name: &str| {
            manifest(
                &fs::read(dir.join(name))?,
                &fs::read(dir.join(format!("{name}.sig")))?,
            )
        };
        let index = read_manifest(FEED)?;
        if REPO == "https://github.com/stillcut-app/stillcut" {
            check_legacy(&index, &read_manifest("latest.json")?)?;
        }
        let expected = Version::parse(env!("CARGO_PKG_VERSION"))?;
        ensure!(index["version"] == expected.to_string(), "version mismatch");
        for arch in ["aarch64", "x86_64"] {
            for os in ["linux", "macos", "windows"] {
                let (target, file) = init_target(os, arch)?;
                let entry = &index["platforms"][&target];
                let sig = fs::read(dir.join(format!("{file}.sig")))?;
                assert_eq!(
                    entry["url"],
                    format!("{REPO}/releases/download/v{expected}/{file}")
                );
                assert_eq!(entry["signature"], std::str::from_utf8(&sig)?.trim());
                assert_eq!(
                    authenticated(&fs::read(dir.join(file))?, &sig, KEY)?,
                    expected
                );
            }
        }
        Ok(())
    }
}
