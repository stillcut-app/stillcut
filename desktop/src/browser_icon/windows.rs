//! Read the default icon resource from a known installed browser. No launch,
//! shell associations, browser profile reads, directory scans or PATH lookups.
use ::windows::{
    Win32::{
        Foundation::{ERROR_SUCCESS, S_OK},
        Graphics::Gdi::{
            BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, CreateDIBSection,
            DIB_RGB_COLORS, DeleteDC, GdiFlush, HDC, SelectObject,
        },
        Storage::{
            FileSystem::{
                FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS,
                FILE_ATTRIBUTE_RECALL_ON_OPEN, FILE_ATTRIBUTE_REPARSE_POINT, GetDriveTypeW,
            },
            Packaging::Appx::{GetPackagePathByFullName, GetPackagesByPackageFamily},
        },
        System::Com::CoTaskMemFree,
        UI::{
            Shell::{
                FOLDERID_Desktop, FOLDERID_Downloads, FOLDERID_LocalAppData, FOLDERID_ProgramFiles,
                FOLDERID_ProgramFilesX86, KF_FLAG_DONT_VERIFY, SHDefExtractIconW,
                SHGetKnownFolderPath,
            },
            WindowsAndMessaging::{DI_NORMAL, DrawIconEx, HICON},
        },
    },
    core::{GUID, Owned, PCWSTR, PWSTR, w},
};
use image::{ExtendedColorType, ImageEncoder, codecs::png::PngEncoder};
use std::{
    ffi::OsString,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::MetadataExt,
    },
    path::{Component, Path, PathBuf, Prefix},
};

const SIZE: i32 = 96;
const PIXEL_BYTES: usize = (SIZE * SIZE * 4) as usize;

pub(super) fn installed(brand: &str) -> Option<Vec<u8>> {
    let exe = match brand {
        "brave" => r"BraveSoftware\Brave-Browser\Application\brave.exe",
        "chrome" => r"Google\Chrome\Application\chrome.exe",
        "edge" => r"Microsoft\Edge\Application\msedge.exe",
        "helium" => r"imput\Helium\Application\chrome.exe",
        "safari" => r"Safari\Safari.exe",
        "tor" => {
            return [FOLDERID_Desktop, FOLDERID_Downloads]
                .iter()
                .find_map(|folder| {
                    extract(&known_folder(folder)?.join(r"Tor Browser\Browser\firefox.exe"))
                });
        }
        "arc" => return packaged(w!("TheBrowserCompany.Arc_ttt1ap7aakyb4"), "Arc.exe"),
        "dia" => return packaged(w!("TheBrowserCompany.Dia_ttt1ap7aakyb4"), "Dia.exe"),
        _ => return None,
    };
    [
        FOLDERID_ProgramFiles,
        FOLDERID_ProgramFilesX86,
        FOLDERID_LocalAppData,
    ]
    .iter()
    .find_map(|folder| extract(&known_folder(folder)?.join(exe)))
}

fn known_folder(folder: &GUID) -> Option<PathBuf> {
    // SAFETY: the OS supplies a NUL-terminated string owned by the caller.
    // Copy it before releasing it with the matching COM allocator.
    unsafe {
        let ptr = SHGetKnownFolderPath(folder, KF_FLAG_DONT_VERIFY, None).ok()?;
        if ptr.is_null() {
            return None;
        }
        let path = OsString::from_wide(ptr.as_wide());
        CoTaskMemFree(Some(ptr.0.cast()));
        Some(path.into())
    }
}

// MSIX version/architecture directories change on update. Ask Windows only
// about the vendor's exact package family. Cap both results and path lengths.
fn packaged(family: PCWSTR, exe: &str) -> Option<Vec<u8>> {
    let mut names = [PWSTR::null(); 8];
    let mut buffer = [0u16; 2048];
    let mut count = names.len() as u32;
    let mut capacity = buffer.len() as u32;
    // SAFETY: family is a fixed wide literal, both buffers have the supplied
    // capacities, and buffer remains live while using the resulting pointers.
    unsafe {
        if GetPackagesByPackageFamily(
            family,
            &mut count,
            Some(names.as_mut_ptr()),
            &mut capacity,
            Some(PWSTR(buffer.as_mut_ptr())),
        ) != ERROR_SUCCESS
        {
            return None;
        }
        names.get(..count as usize)?.iter().find_map(|name| {
            let mut path = [0u16; 1024];
            let mut size = path.len() as u32;
            if name.is_null()
                || GetPackagePathByFullName(
                    PCWSTR(name.0),
                    &mut size,
                    Some(PWSTR(path.as_mut_ptr())),
                ) != ERROR_SUCCESS
            {
                return None;
            }
            let root = path.get(..size as usize)?.strip_suffix(&[0])?;
            extract(&PathBuf::from(OsString::from_wide(root)).join(exe))
        })
    }
}

fn local_file(path: &Path) -> bool {
    let mut parts = path.components();
    let Some(Component::Prefix(prefix)) = parts.next() else {
        return false;
    };
    let Prefix::Disk(letter) = prefix.kind() else {
        return false;
    };
    if parts.next() != Some(Component::RootDir) {
        return false;
    }
    let root = [letter as u16, b':' as u16, b'\\' as u16, 0];
    // SAFETY: root is a NUL-terminated drive root. DRIVE_FIXED = 3.
    if unsafe { GetDriveTypeW(PCWSTR(root.as_ptr())) } != 3 {
        return false;
    }
    // Walk outward from the drive, refusing links, junctions, offline files
    // and cloud placeholders before descending into the next directory.
    let blocked = FILE_ATTRIBUTE_REPARSE_POINT.0
        | FILE_ATTRIBUTE_OFFLINE.0
        | FILE_ATTRIBUTE_RECALL_ON_OPEN.0
        | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS.0;
    let mut current = PathBuf::from(OsString::from_wide(&root[..3]));
    for part in parts {
        let Component::Normal(name) = part else {
            return false;
        };
        current.push(name);
        let Ok(meta) = current.symlink_metadata() else {
            return false;
        };
        if meta.file_attributes() & blocked != 0 {
            return false;
        }
        if !meta.is_dir() {
            return meta.is_file() && current == path;
        }
    }
    false
}

fn extract(path: &Path) -> Option<Vec<u8>> {
    if !local_file(path) {
        return None;
    }
    let wide: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut icon = Owned::<HICON>::default();
    // SAFETY: the path is terminated and the output is caller-owned.
    // Owned<HICON> calls DestroyIcon even on rendering or encoding failure.
    let result = unsafe {
        SHDefExtractIconW(
            PCWSTR(wide.as_ptr()),
            0,
            0,
            Some(&mut *icon),
            None,
            SIZE as u32,
        )
    };
    if result != S_OK || icon.is_invalid() {
        return None;
    }
    let pixels = draw(*icon)?;
    if !pixels.chunks_exact(4).any(|p| p[3] != 0) {
        return None;
    }
    let mut png = Vec::new();
    PngEncoder::new(&mut png)
        .write_image(&pixels, SIZE as u32, SIZE as u32, ExtendedColorType::Rgba8)
        .ok()?;
    (png.len() <= super::MAX).then_some(png)
}

struct MemoryDc(HDC);
impl Drop for MemoryDc {
    fn drop(&mut self) {
        // SAFETY: this DC is exclusively owned and never leaves this thread.
        unsafe {
            let _ = DeleteDC(self.0);
        }
    }
}

fn draw(icon: HICON) -> Option<Vec<u8>> {
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: SIZE,
            biHeight: -2 * SIZE, // top-down DIB, stacked black and white backgrounds
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    // SAFETY: 32 bpp rows are DWORD-aligned, so this DIB has exactly two
    // PIXEL_BYTES spans. No Rust slice exists until GDI has flushed its writes.
    // The DC drops before the owned HBITMAP (DeleteObject) on every path.
    unsafe {
        let mut bits = std::ptr::null_mut();
        let bitmap =
            Owned::new(CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0).ok()?);
        if bits.is_null() {
            return None;
        }
        let dc = CreateCompatibleDC(None);
        if dc.is_invalid() {
            return None;
        }
        let dc = MemoryDc(dc);
        let bits = bits.cast::<u8>();
        bits.write_bytes(0, PIXEL_BYTES);
        bits.add(PIXEL_BYTES).write_bytes(255, PIXEL_BYTES);
        let prev = SelectObject(dc.0, (*bitmap).into());
        if prev.is_invalid() {
            return None;
        }
        let drawn = [0, SIZE]
            .into_iter()
            .all(|y| DrawIconEx(dc.0, 0, y, icon, SIZE, SIZE, 0, None, DI_NORMAL).is_ok());
        SelectObject(dc.0, prev);
        if !GdiFlush().as_bool() || !drawn {
            return None;
        }
        let (dark, light) = std::slice::from_raw_parts(bits, 2 * PIXEL_BYTES).split_at(PIXEL_BYTES);
        Some(rgba(dark, light))
    }
}

// DrawIconEx handles both legacy masks and alpha icons. The difference
// between white and black backgrounds is 1 - alpha. Convert premultiplied
// BGR to straight RGBA without relying on the DIB's reserved byte.
fn rgba(dark: &[u8], light: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(dark.len());
    for (b, w) in dark.chunks_exact(4).zip(light.chunks_exact(4)) {
        let a = 255 - w[0].saturating_sub(b[0]);
        if a == 0 {
            out.extend_from_slice(&[0; 4]);
        } else {
            let alpha = u32::from(a);
            let color = |x: u8| ((u32::from(x) * 255 + alpha / 2) / alpha).min(255) as u8;
            out.extend_from_slice(&[color(b[2]), color(b[1]), color(b[0]), a]);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_paths_and_nonlocal_installations() {
        assert!(installed(r"..\chrome").is_none());
        assert!(installed(r"C:\Windows\explorer.exe").is_none());
        assert!(!local_file(Path::new(r"\\server\share\chrome.exe")));
        assert!(!local_file(Path::new(r"C:chrome.exe")));
    }

    #[test]
    fn recovers_alpha_and_color_from_both_backgrounds() {
        assert_eq!(
            rgba(
                &[0, 0, 0, 0, 0, 64, 128, 0, 255, 0, 0, 0],
                &[255, 255, 255, 255, 127, 191, 255, 255, 255, 0, 0, 0]
            ),
            [0, 0, 0, 0, 255, 128, 0, 128, 0, 0, 255, 255]
        );
    }

    #[test]
    fn extracts_the_builtin_explorer_icon_without_launching_it() {
        use ::windows::Win32::UI::Shell::FOLDERID_Windows;
        let path = known_folder(&FOLDERID_Windows)
            .unwrap()
            .join("explorer.exe");
        if !path.exists() {
            return; // Windows Server Core has no Explorer.
        }
        let png = extract(&path).expect("Windows Explorer has an icon resource");
        assert!(png.len() <= super::super::MAX);
        let decoded = image::load_from_memory_with_format(&png, image::ImageFormat::Png)
            .unwrap()
            .into_rgba8();
        assert_eq!(decoded.dimensions(), (SIZE as u32, SIZE as u32));
        assert!(decoded.pixels().any(|p| p[3] != 0));
    }
}
