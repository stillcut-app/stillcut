use anyhow::{Context, Result, bail, ensure};
use std::env;
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use url::{Host, Url};

const MIB: u64 = 1 << 20;
pub(crate) fn var(name: &str, fallback: &str) -> String {
    env::var(format!("STILLCUT_{name}"))
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| fallback.into())
}
fn number(name: &str, default: u64, min: u64, max: u64) -> Result<u64> {
    let n: u64 = var(name, &default.to_string())
        .parse()
        .with_context(|| format!("STILLCUT_{name} must be a whole number"))?;
    ensure!(
        (min..=max).contains(&n),
        "STILLCUT_{name} must be between {min} and {max}"
    );
    Ok(n)
}

pub struct Config {
    pub assist: crate::assist::Providers,
    pub bucket: Option<crate::bucket::Store>,
    pub dashboard: String,
    pub bind: SocketAddr,
    pub base: String,
    pub secure: bool,
    pub data: PathBuf,
    pub web: PathBuf,
    pub downloads: PathBuf,
    pub max_upload: u64,
    pub max_library: u64,
    pub max_storage: u64,
    pub max_duration: u64,
    pub jobs: usize,
    pub access_key: String,
    pub trust_proxy: bool,
    pub operator: String,
    pub contact: String,
    pub jurisdiction: String,
    pub ffmpeg: String,
    pub ffprobe: String,
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let bind: SocketAddr = var("BIND", "127.0.0.1:4123")
            .parse()
            .context("Invalid STILLCUT_BIND address")?;
        let (base, secure) = origin(&var("ORIGIN", &format!("http://127.0.0.1:{}", bind.port())))?;
        let (dashboard, app_secure) = origin(&var("WEB_ORIGIN", &base))?;
        ensure!(
            secure == app_secure,
            "Use the same scheme on the public and dashboard URLs."
        );
        let access_key = var("UPLOAD_KEY", "");
        ensure!(
            access_key.is_empty() || (12..=256).contains(&access_key.len()),
            "Use 12 to 256 bytes for STILLCUT_UPLOAD_KEY"
        );
        let contact = var("CONTACT", "");
        ensure!(
            contact.is_empty()
                || (contact.contains('@')
                    && contact
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b".+_@-".contains(&c))),
            "Invalid STILLCUT_CONTACT email"
        );
        let operator = var("OPERATOR", "The operator of this Stillcut server");
        Ok(Self {
            assist: crate::assist::Providers::load(
                !access_key.is_empty(),
                bind.ip().is_loopback() && !secure,
            )?,
            bucket: crate::bucket::Store::from_env()?,
            dashboard,
            bind,
            base,
            secure,
            data: var("DATA", ".data").into(),
            web: var("WEB", "web/dist").into(),
            downloads: var("DOWNLOADS", "release").into(),
            max_upload: number("UPLOAD_MB", 512, 1, 4096)? * MIB,
            max_library: number("LIBRARY_MB", 2048, 1, 1048576)? * MIB,
            max_storage: number("STORAGE_MB", 16384, 10, 10485760)? * MIB,
            max_duration: number("MAX_SECONDS", 1800, 5, 14400)?,
            jobs: number("WORKERS", 1, 1, 16)? as usize,
            access_key,
            trust_proxy: var("TRUST_PROXY", "0") == "1",
            operator,
            contact,
            jurisdiction: var("LOCATION", ""),
            ffmpeg: var("FFMPEG", "ffmpeg"),
            ffprobe: var("FFPROBE", "ffprobe"),
        })
    }
}

pub fn origin(s: &str) -> Result<(String, bool)> {
    let url = Url::parse(s).context("Set STILLCUT_ORIGIN to your public HTTPS origin")?;
    ensure!(
        url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && url.path() == "/",
        "Use an origin without credentials, path, query or fragment"
    );
    let local = match url.host() {
        Some(Host::Domain("localhost")) => true,
        Some(Host::Ipv4(addr)) => IpAddr::V4(addr).is_loopback(),
        Some(Host::Ipv6(addr)) => IpAddr::V6(addr).is_loopback(),
        _ => false,
    };
    if url.scheme() != "https" && !(local && url.scheme() == "http") {
        bail!("Use HTTPS for STILLCUT_ORIGIN outside localhost");
    }
    Ok((url.origin().ascii_serialization(), url.scheme() == "https"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validate_origin() {
        assert_eq!(
            origin("https://Clips.example.org/").unwrap(),
            ("https://clips.example.org".into(), true)
        );
        assert!(origin("http://[::1]:4123/").is_ok());
        for v in [
            "http://clips.org",
            "https://u:pass@clips.org",
            "https://clip.site/web",
            "file:///tmp/x",
            "https://clip.site#x",
            "http://localhost.evil",
        ] {
            assert!(origin(v).is_err(), "{v}");
        }
    }
}
