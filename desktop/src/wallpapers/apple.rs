//! Resolve stock .madesktop descriptors against this Mac's system catalogue.
//! Listing and thumbnails are always offline. We never install an asset into
//! macOS, follow a caller's path, or substitute a guessed download location.
use super::{Entry, MISSING, SYSTEM, Wallpaper, id_for, mac, stock_file, trusted_component};
use crate::{Cmd, files};
use plist::{Dictionary, Value};
use ring::digest::{self, SHA1_FOR_LEGACY_USE_ONLY, SHA256};
use std::{
    collections::{BTreeMap, VecDeque},
    fs,
    io::{self, Cursor, Read, Seek, Write},
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tokio::{io::AsyncWriteExt, sync::Semaphore};
use zip::ZipArchive;

pub(super) const PICTURES: &str = "/System/Library/Desktop Pictures";
pub(super) const STORE: &str = "/System/Library/AssetsV2/com_apple_MobileAsset_DesktopPicture";
pub(super) const MAX_PACKAGE: u64 = 160 << 20;
const KIND: &str = "com.apple.MobileAsset.DesktopPicture";
const MANIFEST: &str = "com_apple_MobileAsset_DesktopPicture.xml";
const CDN: &str = "https://updates.cdn-apple.com/";
const INVALID: &str =
    "That wallpaper did not match Apple’s catalogue. Try again after updating macOS.";
const NETWORK: &str =
    "Couldn’t download the wallpaper from Apple. Check your connection and try again.";
const DISK: &str = "Couldn’t prepare this wallpaper. Check available disk space.";

pub(super) struct Package {
    url: String,
    size: u64,
    unpacked: u64,
    checksum: Vec<u8>,
    algorithm: &'static digest::Algorithm,
}

fn read_plist(path: &Path, limit: u64) -> Option<Value> {
    let size = stock_file(path)?;
    if size > limit {
        return None;
    }
    let mut bytes = Vec::with_capacity(size as usize);
    fs::File::open(path)
        .ok()?
        .take(size + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 != size {
        return None;
    }
    Value::from_reader(Cursor::new(bytes)).ok()
}

fn stock_title(title: &str) -> bool {
    (1..=96).contains(&title.len())
        && title.trim() == title
        && title
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b' ' | b'-' | b'_'))
}

// Accept only the observed HTTPS Apple MobileAsset package layout, including
// the release ID and 40-hex package filename. No URL joining or normalization.
fn location(base: &str, relative: &str) -> Option<String> {
    let mut parts = base.strip_prefix(CDN)?.strip_suffix('/')?.split('/');
    let year = parts.next()?;
    if year.len() != 4
        || !year.bytes().all(|c| c.is_ascii_digit())
        || parts.next()? != "mobileassets"
    {
        return None;
    }
    let build = parts.next()?;
    let release = parts.next()?;
    if !(5..=16).contains(&build.len())
        || !build.bytes().all(|c| c.is_ascii_digit() || c == b'-')
        || release.len() != 36
        || uuid::Uuid::parse_str(release).is_err()
        || parts.next().is_some()
    {
        return None;
    }
    let id = relative
        .strip_prefix("com_apple_MobileAsset_DesktopPicture/")?
        .strip_suffix(".zip")?;
    (id.len() == 40 && id.bytes().all(|c| c.is_ascii_hexdigit()))
        .then(|| format!("{base}{relative}"))
}

fn package(row: &Dictionary) -> Option<Package> {
    if row.get("_CompressionAlgorithm")?.as_string()? != "zip" {
        return None;
    }
    let url = location(
        row.get("__BaseURL")?.as_string()?,
        row.get("__RelativePath")?.as_string()?,
    )?;
    let size = row.get("_DownloadSize")?.as_unsigned_integer()?;
    let unpacked = row.get("_UnarchivedSize")?.as_unsigned_integer()?;
    let checksum = row.get("_Measurement")?.as_data()?;
    // Apple's current on-disk manifest uses SHA-1 for transport checksums.
    // Trust comes from the root-owned local catalogue and HTTPS to Apple.
    let algorithm = match row.get("_MeasurementAlgorithm")?.as_string()? {
        "SHA-1" => &SHA1_FOR_LEGACY_USE_ONLY,
        "SHA-256" => &SHA256,
        _ => return None,
    };
    if !(1024..=MAX_PACKAGE).contains(&size)
        || !(1024..=MAX_PACKAGE).contains(&unpacked)
        || checksum.len() != algorithm.output_len()
    {
        return None;
    }
    Some(Package {
        url,
        size,
        unpacked,
        checksum: checksum.to_vec(),
        algorithm,
    })
}

fn packages() -> BTreeMap<String, Package> {
    let mut result = BTreeMap::new();
    let Some(manifest) = read_plist(&Path::new(STORE).join(MANIFEST), 2 << 20) else {
        return result;
    };
    let Some(root) = manifest.as_dictionary() else {
        return result;
    };
    if root.get("AssetType").and_then(Value::as_string) != Some(KIND) {
        return result;
    }
    if let Some(rows) = root.get("Assets").and_then(Value::as_array) {
        for row in rows.iter().take(512).filter_map(Value::as_dictionary) {
            if let Some(title) = row.get("DesktopPictureID").and_then(Value::as_string)
                && stock_title(title)
                && let Some(package) = package(row)
            {
                result.insert(title.to_owned(), package);
            }
        }
    }
    result
}

fn belongs_to(info: &Value, title: &str) -> bool {
    let Some(info) = info.as_dictionary() else {
        return false;
    };
    info.get("CFBundleIdentifier").and_then(Value::as_string) == Some(KIND)
        && info
            .get("MobileAssetProperties")
            .and_then(Value::as_dictionary)
            .and_then(|props| props.get("DesktopPictureID"))
            .and_then(Value::as_string)
            == Some(title)
}

fn directory(root: &Path) -> bool {
    root.ancestors()
        .all(|p| trusted_component(p).is_some_and(|meta| meta.is_dir()))
}

fn installed() -> BTreeMap<String, PathBuf> {
    let mut local = BTreeMap::new();
    let store = Path::new(STORE);
    if !directory(store) {
        return local;
    }
    let Ok(items) = fs::read_dir(store) else {
        return local;
    };
    for item in items.flatten().take(512) {
        let path = item.path();
        if path.extension().is_none_or(|ext| ext != "asset") || !directory(&path) {
            continue;
        }
        let Some(info) = read_plist(&path.join("Info.plist"), 64 << 10) else {
            continue;
        };
        let Some(title) = info
            .as_dictionary()
            .and_then(|d| d.get("CFBundleName"))
            .and_then(Value::as_string)
        else {
            continue;
        };
        if stock_title(title) && belongs_to(&info, title) {
            let image = path.join("AssetData").join(format!("{title}.heic"));
            if stock_file(&image).is_some() {
                local.insert(title.to_owned(), image);
            }
        }
    }
    local
}

fn descriptor(
    path: &Path,
    on_disk: &mut BTreeMap<String, PathBuf>,
    offers: &mut BTreeMap<String, Package>,
) -> Option<Entry> {
    if path.extension()? != "madesktop" {
        return None;
    }
    let title = path.file_stem()?.to_str()?;
    if !stock_title(title) {
        return None;
    }
    let descriptor = read_plist(path, 64 << 10)?;
    let details = descriptor.as_dictionary()?;
    if details.get("mobileAssetID")?.as_string()? != title {
        return None;
    }
    let (image, package) = if let Some(path) = on_disk.remove(title) {
        (path, None)
    } else {
        let thumb = Path::new(PICTURES)
            .join(".thumbnails")
            .join(format!("{title}.heic"));
        if details.get("thumbnailPath")?.as_string()? != thumb.to_str()? {
            return None;
        }
        (thumb, Some(offers.remove(title)?))
    };
    let info = Wallpaper {
        id: id_for(path),
        title: title.to_owned(),
        system: SYSTEM,
        download_bytes: package.as_ref().map(|pkg| pkg.size),
    };
    Some(Entry {
        size: stock_file(&image)?,
        info,
        path: image,
        package,
    })
}

pub(super) fn extend(entries: &mut BTreeMap<String, Entry>) {
    if !directory(Path::new(PICTURES)) {
        return;
    }
    let Ok(items) = fs::read_dir(PICTURES) else {
        return;
    };
    let mut local = installed();
    let mut offers = packages();
    for item in items.flatten().take(512) {
        if entries.len() >= 128 {
            break;
        }
        if let Some(entry) = descriptor(&item.path(), &mut local, &mut offers) {
            entries
                .entry(entry.info.title.to_lowercase())
                .or_insert(entry);
        }
    }
}

// No originals live in the app library. Retain at most twelve JPEGs in
// memory for this process and delete the ZIP and original after rendering.
static CACHE: Mutex<VecDeque<(String, Vec<u8>)>> = Mutex::new(VecDeque::new());
static DOWNLOAD: Semaphore = Semaphore::const_new(1);

pub(super) fn availability(mut info: Wallpaper) -> Wallpaper {
    if info.download_bytes.is_some()
        && CACHE
            .lock()
            .is_ok_and(|cache| cache.iter().any(|(id, _)| id == &info.id))
    {
        info.download_bytes = None;
    }
    info
}

struct Scratch(PathBuf);
impl Scratch {
    fn new() -> Cmd<Self> {
        let path = std::env::temp_dir().join(format!(
            "stillcut-picture-{}",
            files::random_name().map_err(|_| DISK)?
        ));
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&path)
            .map_err(|_| DISK)?;
        Ok(Self(path))
    }
    fn archive(&self) -> PathBuf {
        self.0.join("package.zip")
    }
    fn frame(&self) -> PathBuf {
        self.0.join("picture.heic")
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_file(self.archive());
        let _ = fs::remove_file(self.frame());
        let _ = fs::remove_dir(&self.0);
    }
}

async fn download(package: &Package, scratch: &Scratch) -> Cmd<()> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .referer(false)
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(25))
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|_| NETWORK)?;
    let mut response = client
        .get(&package.url)
        .header(reqwest::header::ACCEPT_ENCODING, "identity")
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(NETWORK.into());
    }
    if response
        .content_length()
        .is_some_and(|size| size != package.size)
    {
        return Err(INVALID.into());
    }
    let mut output = tokio::io::BufWriter::with_capacity(
        256 << 10,
        tokio::fs::File::from_std(files::private_file(&scratch.archive()).map_err(|_| DISK)?),
    );
    let mut hash = digest::Context::new(package.algorithm);
    let mut remaining = package.size;
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        remaining = remaining.checked_sub(chunk.len() as u64).ok_or(INVALID)?;
        hash.update(&chunk);
        output.write_all(&chunk).await.map_err(|_| DISK)?;
    }
    if remaining != 0 || hash.finish().as_ref() != package.checksum.as_slice() {
        return Err(INVALID.into());
    }
    output.flush().await.map_err(|_| DISK.into())
}

fn extract(input: impl Read + Seek, mut output: impl Write, title: &str, limit: u64) -> Cmd<()> {
    let mut archive = ZipArchive::new(input).map_err(|_| INVALID)?;
    if archive.len() > 32 || !stock_title(title) {
        return Err(INVALID.into());
    }
    let mut metadata = archive
        .get_by_raw_name(b"Info.plist")
        .map_err(|_| INVALID)?;
    if !metadata.is_file() || metadata.encrypted() || metadata.size() > 64 << 10 {
        return Err(INVALID.into());
    }
    let mut bytes = Vec::new();
    metadata
        .by_ref()
        .take((64 << 10) + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| INVALID)?;
    if bytes.len() as u64 != metadata.size()
        || !belongs_to(
            &Value::from_reader(Cursor::new(bytes)).map_err(|_| INVALID)?,
            title,
        )
    {
        return Err(INVALID.into());
    }
    drop(metadata);
    let name = format!("AssetData/{title}.heic");
    let image = archive
        .get_by_raw_name(name.as_bytes())
        .map_err(|_| INVALID)?;
    let size = image.size();
    if !image.is_file()
        || image.encrypted()
        || image.name_raw() != name.as_bytes()
        || !(12..=limit.min(MAX_PACKAGE)).contains(&size)
    {
        return Err(INVALID.into());
    }
    // Ignore all filesystem paths and permissions in the ZIP. Copy only the
    // expected member, with a second absolute output bound for decompression.
    let mut bounded = image.take(size + 1);
    let mut header = [0; 12];
    bounded.read_exact(&mut header).map_err(|_| INVALID)?;
    if &header[4..8] != b"ftyp" {
        return Err(INVALID.into());
    }
    output.write_all(&header).map_err(|_| DISK)?;
    if io::copy(&mut bounded, &mut output).map_err(|_| INVALID)? != size - 12 {
        return Err(INVALID.into());
    }
    output.flush().map_err(|_| DISK.into())
}

pub(super) async fn full(
    entry: &'static Entry,
    package: &'static Package,
    permitted: bool,
) -> Cmd<Vec<u8>> {
    if let Some((_, bytes)) = CACHE
        .lock()
        .map_err(|_| MISSING)?
        .iter()
        .find(|(id, _)| id == &entry.info.id)
    {
        return Ok(bytes.clone());
    }
    if !permitted {
        return Err("Choose Download from Apple to use this wallpaper.".into());
    }
    let _permit = DOWNLOAD
        .try_acquire()
        .map_err(|_| "Another Apple wallpaper is downloading. Try again shortly.")?;
    let scratch = Scratch::new()?;
    download(package, &scratch).await?;
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let archive = fs::File::open(scratch.archive()).map_err(|_| DISK)?;
        let output = files::private_file(&scratch.frame()).map_err(|_| DISK)?;
        extract(archive, output, &entry.info.title, package.unpacked)?;
        fs::remove_file(scratch.archive()).map_err(|_| DISK)?;
        mac::render(&scratch.frame(), 2560, false).map_err(|_| MISSING.to_owned())
    })
    .await
    .map_err(|_| MISSING)??;
    let mut cache = CACHE.lock().map_err(|_| MISSING)?;
    if cache.len() >= 12 {
        cache.pop_front();
    }
    cache.push_back((entry.info.id.clone(), bytes.clone()));
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

    const BASE: &str = "https://updates.cdn-apple.com/2025/mobileassets/000-00000/00000000-0000-0000-0000-000000000000/";
    const PATH: &str =
        "com_apple_MobileAsset_DesktopPicture/0123456789abcdef0123456789abcdef01234567.zip";

    #[test]
    fn only_apple_desktop_picture_packages_have_locations() {
        assert_eq!(location(BASE, PATH), Some(format!("{BASE}{PATH}")));
        for bad in [
            BASE.replace("https:", "http:"),
            BASE.replace("apple.com", "apple.com.invalid"),
            BASE.replace("apple.com", "apple.com@localhost"),
            BASE.replace("mobileassets", ".."),
            BASE.replace("2025", "2025%2fother"),
        ] {
            assert!(location(&bad, PATH).is_none());
        }
        for bad in [
            PATH.replace("DesktopPicture", "Other"),
            PATH.replace("012345", "../123"),
            format!("{PATH}?q=1"),
            format!("https://example.invalid/{PATH}"),
        ] {
            assert!(location(BASE, &bad).is_none());
        }
    }

    #[test]
    fn catalogue_requires_a_bounded_package_and_exact_checksum_length() {
        let mut row = Dictionary::new();
        for (k, v) in [
            ("__BaseURL", BASE),
            ("__RelativePath", PATH),
            ("_CompressionAlgorithm", "zip"),
            ("_MeasurementAlgorithm", "SHA-1"),
        ] {
            row.insert(k.into(), Value::String(v.into()));
        }
        row.insert("_Measurement".into(), Value::Data(vec![0; 20]));
        for k in ["_DownloadSize", "_UnarchivedSize"] {
            row.insert(k.into(), Value::Integer(4096u64.into()));
        }
        assert_eq!(package(&row).unwrap().size, 4096);
        for (key, value) in [
            ("_Measurement", Value::Data(vec![0; 19])),
            ("_MeasurementAlgorithm", Value::String("unknown".into())),
            ("_DownloadSize", Value::Integer((MAX_PACKAGE + 1).into())),
            ("_UnarchivedSize", Value::Integer((MAX_PACKAGE + 1).into())),
        ] {
            let mut invalid = row.clone();
            invalid.insert(key.into(), value);
            assert!(package(&invalid).is_none());
        }
    }

    const FRAME: &[u8] = b"\0\0\0\x18ftypheicExample";
    const NAME: &str = "AssetData/Fixture.heic";

    fn fixture(name: &str, title: &str, bytes: &[u8], symlink: bool) -> Cursor<Vec<u8>> {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file("Info.plist", opts).unwrap();
        let info = serde_json::json!({
            "CFBundleIdentifier": KIND,
            "MobileAssetProperties": { "DesktopPictureID": title }
        });
        plist::to_writer_xml(&mut zip, &info).unwrap();
        if symlink {
            zip.add_symlink(name, "other", opts).unwrap();
        } else {
            zip.start_file(name, opts).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap()
    }

    #[test]
    fn extraction_checks_identity_exact_member_type_and_output_bound() {
        let mut output = Vec::new();
        let valid = || fixture(NAME, "Fixture", FRAME, false);
        extract(valid(), &mut output, "Fixture", 4096).unwrap();
        assert_eq!(output, FRAME);
        for invalid in [
            fixture("../Fixture.heic", "Fixture", FRAME, false),
            fixture(NAME, "Other", FRAME, false),
            fixture(NAME, "Fixture", FRAME, true),
            fixture(NAME, "Fixture", &[0; 64], false),
        ] {
            assert!(extract(invalid, io::sink(), "Fixture", 4096).is_err());
        }
        assert!(extract(valid(), io::sink(), "Fixture", 12).is_err());
    }
}
