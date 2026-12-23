//! An explicit Windows-only download. The release, both hashes, lengths and
//! exact ZIP member are compiled in. Nothing here accepts a URL or a filename.
use crate::{
    Cmd,
    files::{private_dir, random_name, remove_if_present},
};
use ring::digest::{Context, SHA256};
use std::{
    fs,
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use zip::ZipArchive;

const VERSION: &str = "8.1.3";
const RELEASE: &str = "autobuild-2026-11-30-12-45";
const UPSTREAM: &str = "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases";
const INVALID: &str = "The FFmpeg package did not match the verified build. Try again or choose a trusted local copy.";
const DISK: &str = "Couldn’t save FFmpeg. Check free space and access to your Stillcut app folder.";
const CANCELLED: &str = "Download cancelled.";

#[derive(Clone, Copy)]
struct Pin {
    size: u64,
    hash: &'static str,
}

#[derive(Clone, Copy)]
struct Build {
    stem: &'static str,
    archive: Pin,
    exe: Pin,
}

// Archive digests from microsoft/winget-pkgs, BtbN.FFmpeg.GPL.8.1,
// 8.1.3-20261130. The executable has a second, independent content pin.
fn build(arch: &str) -> Option<Build> {
    match arch {
        "x86_64" => Some(Build {
            stem: "ffmpeg-n8.1.3-1018-g945159fc5b-win64-gpl-8.1",
            archive: Pin {
                size: 197_534_738,
                hash: "69f58130894c67902d03a475cc3faec8ed621118f803b32a954d430035762264",
            },
            exe: Pin {
                size: 167_927_808,
                hash: "c093e1393774bb68b78c03fd719e63f5832aa2cbf3908889a45ab7336858095e",
            },
        }),
        "aarch64" => Some(Build {
            stem: "ffmpeg-n8.1.3-1018-g945159fc5b-winarm64-gpl-8.1",
            archive: Pin {
                size: 137_950_684,
                hash: "2c33782b84f6f6693a6a850a0905cfe570cc49016514c72c4c20b71ae52bfdd8",
            },
            exe: Pin {
                size: 96_296_960,
                hash: "8c120809b48d85842bcb3cefbe830d5f31c9b3adadf5364098d4082ef4d796f4",
            },
        }),
        _ => None,
    }
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Offer {
    version: &'static str,
    source: String,
    bytes: u64,
    installed_bytes: u64,
}

impl Build {
    fn offer(self) -> Offer {
        Offer {
            version: VERSION,
            source: format!("{UPSTREAM}/tag/{RELEASE}"),
            bytes: self.archive.size,
            installed_bytes: self.exe.size,
        }
    }

    fn url(self) -> String {
        format!("{UPSTREAM}/download/{RELEASE}/{}.zip", self.stem)
    }

    fn member(self) -> String {
        format!("{}/bin/ffmpeg.exe", self.stem)
    }
}

#[cfg(windows)]
pub(super) fn offer() -> Option<Offer> {
    build(std::env::consts::ARCH).map(Build::offer)
}

struct Verification {
    pin: Pin,
    bytes: u64,
    hash: Context,
}

impl Verification {
    fn new(pin: Pin) -> Self {
        Self {
            pin,
            bytes: 0,
            hash: Context::new(&SHA256),
        }
    }
    fn accept(&mut self, data: &[u8]) -> Cmd<()> {
        if data.len() as u64 > self.pin.size - self.bytes {
            return Err(INVALID.into());
        }
        self.bytes += data.len() as u64;
        self.hash.update(data);
        Ok(())
    }
    fn finish(self) -> Cmd<()> {
        let hex: String = self
            .hash
            .finish()
            .as_ref()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        if self.bytes != self.pin.size || hex != self.pin.hash {
            return Err(INVALID.into());
        }
        Ok(())
    }
}

fn copy_verified(
    mut input: impl Read,
    mut output: impl Write,
    pin: Pin,
    token: &CancellationToken,
) -> Cmd<()> {
    let mut verified = Verification::new(pin);
    let mut block = [0; 65536];
    loop {
        check(token)?;
        let n = input.read(&mut block).map_err(|_| INVALID)?;
        if n == 0 {
            break;
        }
        verified.accept(&block[..n])?;
        output.write_all(&block[..n]).map_err(|_| DISK)?;
    }
    verified.finish()?;
    output.flush().map_err(|_| DISK.into())
}

// The caller authenticates the complete archive before parsing it. Never
// extract paths or trust a file mode, alias, sibling DLL or installer script.
fn extract(
    source: impl Read + Seek,
    output: impl Write,
    package: Build,
    token: &CancellationToken,
) -> Cmd<()> {
    check(token)?;
    let mut archive = ZipArchive::new(source).map_err(|_| INVALID)?;
    let name = package.member();
    let entry = archive
        .get_by_raw_name(name.as_bytes())
        .map_err(|_| INVALID)?;
    if !entry.is_file()
        || entry.encrypted()
        || entry.name_raw() != name.as_bytes()
        || entry.size() != package.exe.size
        || entry.compressed_size() > package.archive.size
    {
        return Err(INVALID.into());
    }
    copy_verified(entry, output, package.exe, token)
}

// Dropping the installation removes only the files we created, including
// after cancellation, a failed capability check or a settings write error.
struct Stage {
    dir: PathBuf,
    keep: bool,
}

impl Stage {
    fn new(root: &Path) -> Cmd<Self> {
        let dir = root.join(format!(".setup-{}", random_name().map_err(|_| DISK)?));
        fs::create_dir(&dir).map_err(|_| DISK)?;
        let stage = Self { dir, keep: false };
        private_dir(&stage.dir).map_err(|_| DISK)?;
        Ok(stage)
    }
    fn publish(&mut self, destination: &Path) -> Cmd<()> {
        remove_if_present(&self.dir.join("package.zip")).map_err(|_| DISK)?;
        fs::rename(&self.dir, destination).map_err(|_| DISK)?;
        self.dir = destination.to_owned();
        Ok(())
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        if !self.keep {
            let _ = remove_if_present(&self.dir.join("package.zip"));
            let _ = remove_if_present(&self.dir.join("ffmpeg.exe"));
            let _ = fs::remove_dir(&self.dir);
        }
    }
}

// The shared encoder operation permit serializes setup. A late cancel from
// a closed panel can never cancel the next instance of that panel.
static ACTIVE: Mutex<Option<(Uuid, CancellationToken)>> = Mutex::new(None);

struct Transfer(CancellationToken);

impl Transfer {
    fn begin(id: &str) -> Cmd<Self> {
        let id = Uuid::parse_str(id).map_err(|_| "Start setup again.")?;
        let mut active = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
        if active.is_some() {
            return Err(super::BUSY.into());
        }
        let token = CancellationToken::new();
        *active = Some((id, token.clone()));
        Ok(Self(token))
    }
    fn finish(&self) -> Cmd<()> {
        ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).take();
        check(&self.0)
    }
}

impl Drop for Transfer {
    fn drop(&mut self) {
        self.0.cancel();
        ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).take();
    }
}

pub(super) fn cancel(id: &str) {
    if let Some((key, token)) = &*ACTIVE.lock().unwrap_or_else(|e| e.into_inner())
        && Uuid::parse_str(id).ok().as_ref() == Some(key)
    {
        token.cancel();
    }
}

fn check(token: &CancellationToken) -> Cmd<()> {
    if token.is_cancelled() {
        Err(CANCELLED.into())
    } else {
        Ok(())
    }
}

#[cfg(windows)]
pub(super) use windows::install;

#[cfg(windows)]
mod windows {
    use super::*;
    use crate::encoder::{
        Approved, BUSY, Candidate, OPERATION, Report, Stamp, approve, diagnose, local, named_local,
        setup_allowed, stamp,
    };
    use std::{
        fs::{File, OpenOptions},
        os::windows::fs::{MetadataExt, OpenOptionsExt},
        time::Duration,
    };
    use tauri::{AppHandle, Manager, ipc::Channel};
    use tokio::{io::AsyncWriteExt, time::timeout};

    const NETWORK: &str =
        "Couldn’t download FFmpeg from GitHub. Check your connection and try again.";
    const IDLE: Duration = Duration::from_secs(40);
    const MODIFIED: &str = "The saved FFmpeg package changed. Remove it from Stillcut’s encoders folder or choose a trusted file.";

    fn regular(path: &Path, directory: bool) -> Cmd<()> {
        let meta = fs::symlink_metadata(path).map_err(|_| MODIFIED)?;
        // Windows junctions and other reparse points can redirect a path.
        let expected = if directory {
            meta.is_dir()
        } else {
            meta.is_file()
        };
        if meta.file_attributes() & 0x400 != 0 || !expected {
            return Err(MODIFIED.into());
        }
        Ok(())
    }

    async fn download(
        stage: &Stage,
        package: Build,
        progress: &Channel<u8>,
        token: &CancellationToken,
    ) -> Cmd<File> {
        let client = crate::updates::client().map_err(|_| NETWORK)?;
        let request = client
            .get(package.url())
            .header(reqwest::header::ACCEPT_ENCODING, "identity")
            .timeout(Duration::from_secs(1800));
        let mut response = tokio::select! {
            biased;
            _ = token.cancelled() => return Err(CANCELLED.into()),
            response = timeout(IDLE, request.send()) => response.map_err(|_| NETWORK)?.map_err(|_| NETWORK)?,
        };
        if response.status() != reqwest::StatusCode::OK {
            return Err(NETWORK.into());
        }
        let expected = package.archive;
        if response
            .content_length()
            .is_some_and(|n| n != expected.size)
        {
            return Err(INVALID.into());
        }
        // Keep this same exclusive file handle through archive verification
        // and decompression. Close also discards a partial ZIP on app exit.
        let file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .read(true)
            .share_mode(0)
            .custom_flags(0x0400_0000) // FILE_FLAG_DELETE_ON_CLOSE
            .open(stage.dir.join("package.zip"))
            .map_err(|_| DISK)?;
        let mut output =
            tokio::io::BufWriter::with_capacity(256 << 10, tokio::fs::File::from_std(file));
        let mut verify = Verification::new(expected);
        progress.send(1).map_err(|_| CANCELLED)?;
        let mut sent = 1;
        let transfer: Cmd<()> = async {
            loop {
                let chunk = tokio::select! {
                    biased;
                    _ = token.cancelled() => return Err(CANCELLED.into()),
                    data = timeout(IDLE, response.chunk()) => data.map_err(|_| NETWORK)?.map_err(|_| NETWORK)?,
                };
                let Some(data) = chunk else {
                    break;
                };
                verify.accept(&data)?;
                output.write_all(&data).await.map_err(|_| DISK)?;
                let percent = 1 + (verify.bytes * 93 / expected.size) as u8;
                if percent > sent {
                    progress.send(percent).map_err(|_| CANCELLED)?;
                    sent = percent;
                }
            }
            verify.finish()
        }
        .await;
        // Finish any outstanding OS write before the RAII cleanup runs.
        let flushed = output.flush().await;
        let file = output.into_inner().into_std().await;
        transfer?;
        flushed.map_err(|_| DISK)?;
        Ok(file)
    }

    // Drop the Windows file lock before a failed setup removes its files,
    // even if the caller disappears while the worker is finishing.
    struct Prepared {
        _lock: File,
        file: Stamp,
        stage: Option<Stage>,
    }

    fn inspect(
        destination: PathBuf,
        source: Option<(File, Stage)>,
        package: Build,
        token: CancellationToken,
    ) -> Cmd<Prepared> {
        let stage = if let Some((mut zip, mut stage)) = source {
            zip.rewind().map_err(|_| DISK)?;
            let output = OpenOptions::new()
                .create_new(true)
                .write(true)
                .share_mode(0)
                .open(stage.dir.join("ffmpeg.exe"))
                .map_err(|_| DISK)?;
            extract(zip, output, package, &token)?;
            check(&token)?;
            stage.publish(&destination)?;
            Some(stage)
        } else {
            None
        };
        regular(&destination, true)?;
        let path = destination.join("ffmpeg.exe");
        regular(&path, false)?;
        // Only our single, static executable belongs in this folder. Never
        // load it from a cache directory containing an unexpected sidecar.
        let mut files = fs::read_dir(&destination).map_err(|_| MODIFIED)?;
        if !matches!(files.next(), Some(Ok(entry)) if entry.file_name() == "ffmpeg.exe")
            || files.next().is_some()
        {
            return Err(MODIFIED.into());
        }
        // Deny writes and replacement while checking capabilities. Also
        // authenticate a cached copy before offering it to the OS loader.
        let guard = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&path)
            .map_err(|_| DISK)?;
        let file = stamp(&path).map_err(|_| MODIFIED)?;
        if file.size != package.exe.size || file.path != path || !named_local(&file.path) {
            return Err(MODIFIED.into());
        }
        copy_verified(&guard, std::io::sink(), package.exe, &token)?;
        Ok(Prepared {
            _lock: guard,
            file,
            stage,
        })
    }

    pub(crate) async fn install(app: AppHandle, id: String, progress: Channel<u8>) -> Cmd<Report> {
        let package =
            build(std::env::consts::ARCH).ok_or("Choose a compatible Windows FFmpeg build.")?;
        let _operation = OPERATION.try_acquire().map_err(|_| BUSY)?;
        setup_allowed(&app)?;
        let transfer = Transfer::begin(&id)?;
        let token = &transfer.0;
        progress.send(0).map_err(|_| CANCELLED)?;
        let root = app
            .path()
            .app_local_data_dir()
            .map_err(|_| DISK)?
            .join("encoders");
        if !local(&root) {
            return Err(DISK.into());
        }
        private_dir(&root).map_err(|_| DISK)?;
        regular(&root, true)?;
        let root = root.canonicalize().map_err(|_| DISK)?;
        if !local(&root) {
            return Err(DISK.into());
        }
        let folder = root.join(format!("ffmpeg-{VERSION}-{}", &package.archive.hash[..16]));
        let source = match fs::symlink_metadata(&folder) {
            Ok(_) => None,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let stage = Stage::new(&root)?;
                let archive = download(&stage, package, &progress, token).await?;
                Some((archive, stage))
            }
            Err(_) => return Err(DISK.into()),
        };
        progress.send(95).map_err(|_| CANCELLED)?;
        let stop = token.clone();
        let mut prepared =
            tauri::async_runtime::spawn_blocking(move || inspect(folder, source, package, stop))
                .await
                .map_err(|_| DISK)??;
        let file = &prepared.file;
        let report = Report::new(&Candidate {
            origin: "choice",
            path: file.path.clone(),
            pin: Some(package.exe.hash.to_owned()),
        });
        progress.send(98).map_err(|_| CANCELLED)?;
        check(token)?;
        let mut report = diagnose(file, report, token).await;
        transfer.finish()?;
        if !report.ready {
            return Err(report.message);
        }
        progress.send(99).map_err(|_| CANCELLED)?;
        approve(
            &app,
            file,
            Approved {
                path: file.path.clone(),
                sha256: package.exe.hash.into(),
            },
            &mut report,
        )?;
        if let Some(stage) = &mut prepared.stage {
            stage.keep = true;
        }
        let _ = progress.send(100);
        Ok(report)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{self, Cursor};
    use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

    const ABC: Pin = Pin {
        size: 3,
        hash: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    };
    const SAMPLE: Build = Build {
        stem: "sample",
        archive: Pin {
            size: 4096,
            hash: "",
        },
        exe: ABC,
    };

    #[test]
    fn windows_offers_are_native_and_fully_pinned() {
        for (arch, label) in [("x86_64", "win64"), ("aarch64", "winarm64")] {
            let package = build(arch).unwrap();
            let offer = package.offer();
            assert!(
                offer
                    .source
                    .starts_with("https://github.com/FFmpeg-Builds/")
            );
            assert!(package.url().contains(&format!("-{label}-gpl-")));
            assert!(package.url().ends_with(".zip"));
            assert_eq!(offer.version, VERSION);
            assert_eq!(offer.bytes, package.archive.size);
            assert_eq!(offer.installed_bytes, package.exe.size);
            for pin in [package.archive, package.exe] {
                assert!((1..=super::super::LIMIT).contains(&pin.size));
                assert_eq!(pin.hash.len(), 64);
                assert!(
                    pin.hash
                        .bytes()
                        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
                );
            }
        }
        assert!(build("x86").is_none());
    }

    #[test]
    fn download_checks_each_chunk_and_final_content() {
        let mut valid = Verification::new(ABC);
        valid.accept(b"a").unwrap();
        valid.accept(b"bc").unwrap();
        valid.finish().unwrap();
        let mut excess = Verification::new(ABC);
        excess.accept(b"ab").unwrap();
        assert!(excess.accept(b"cd").is_err());
        assert_eq!(excess.bytes, 2);
        for bad in [b"ab".as_slice(), b"abd".as_slice()] {
            let mut verify = Verification::new(ABC);
            verify.accept(bad).unwrap();
            assert!(verify.finish().is_err());
        }
    }

    fn fixture(name: &str, data: &[u8], symlink: bool) -> Cursor<Vec<u8>> {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file("sample/bin/ffprobe.exe", options).unwrap();
        zip.write_all(b"ignored").unwrap();
        if symlink {
            zip.add_symlink(name, "abc", options).unwrap();
        } else {
            zip.start_file(name, options).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap()
    }

    #[test]
    fn only_a_regular_exact_member_matching_both_pins_is_written() {
        let name = SAMPLE.member();
        let stop = CancellationToken::new();
        let mut output = Vec::new();
        extract(fixture(&name, b"abc", false), &mut output, SAMPLE, &stop).unwrap();
        assert_eq!(output, b"abc");
        for wrong in [
            fixture("other/bin/ffmpeg.exe", b"abc", false),
            fixture("sample/bin/FFmpeg.exe", b"abc", false),
            fixture(&name, b"abc", true),
            fixture(&name, b"longer", false),
            fixture(&name, b"abd", false),
            Cursor::new(b"not a zip".to_vec()),
        ] {
            assert!(extract(wrong, io::sink(), SAMPLE, &stop).is_err());
        }
        stop.cancel();
        let result = extract(fixture(&name, b"abc", false), io::sink(), SAMPLE, &stop);
        assert_eq!(result.unwrap_err(), CANCELLED);
    }

    #[test]
    fn cancellation_cannot_cross_between_retries() {
        let first = Uuid::new_v4().to_string();
        let next = Uuid::new_v4().to_string();
        let transfer = Transfer::begin(&first).unwrap();
        assert!(Transfer::begin(&next).is_err());
        cancel(&next);
        assert!(!transfer.0.is_cancelled());
        cancel(&first);
        assert_eq!(transfer.finish().unwrap_err(), CANCELLED);
        drop(transfer);
        let retry = Transfer::begin(&next).unwrap();
        cancel(&first);
        retry.finish().unwrap();
        cancel(&next);
        assert!(!retry.0.is_cancelled());
    }

    #[test]
    fn failed_install_never_removes_previous_files() {
        let root = std::env::temp_dir().join(random_name().unwrap());
        private_dir(&root).unwrap();
        let manual = root.join("ffmpeg.exe");
        fs::write(&manual, b"keep me").unwrap();
        let destination = root.join("verified");
        for step in 0..3 {
            let mut stage = Stage::new(&root).unwrap();
            let temporary = stage.dir.clone();
            fs::write(stage.dir.join("package.zip"), b"download").unwrap();
            fs::write(stage.dir.join("ffmpeg.exe"), b"abc").unwrap();
            if step > 0 {
                stage.publish(&destination).unwrap();
            }
            stage.keep = step == 2;
            drop(stage);
            assert!(!temporary.exists());
            assert_eq!(destination.exists(), step == 2);
            assert_eq!(fs::read(&manual).unwrap(), b"keep me");
        }
        assert!(!destination.join("package.zip").exists());
        assert_eq!(fs::read(destination.join("ffmpeg.exe")).unwrap(), b"abc");
        fs::remove_dir_all(root).unwrap();
    }

    // Offline release maintenance only. Never write or execute a Windows
    // binary on the test host, including when that host is Windows.
    #[test]
    #[ignore = "set STILLCUT_TEST_FFMPEG_ARCHIVES to a local pair of verified ZIPs"]
    fn offline_windows_archives() {
        let dir = PathBuf::from(std::env::var_os("STILLCUT_TEST_FFMPEG_ARCHIVES").unwrap());
        for (arch, name) in [("x86_64", "win64.zip"), ("aarch64", "winarm64.zip")] {
            let package = build(arch).unwrap();
            let mut zip = fs::File::open(dir.join(name)).unwrap();
            let token = CancellationToken::new();
            copy_verified(&mut zip, io::sink(), package.archive, &token).unwrap();
            zip.rewind().unwrap();
            extract(zip, io::sink(), package, &token).unwrap();
        }
    }
}
