# System wallpapers

In the desktop editor, open **Background → Wallpaper → Browse wallpapers**. The system tab lists supported stock pictures on this computer. The Mac inspector also shows up to six quick picks. A practice project can start with one installed image. Opening an existing project preserves its saved background.

## Older Mac pictures

Select **Classics** in the macOS collection to filter for Catalina, Big Sur, Monterey and Ventura. The filter appears when a larger catalogue includes those titles. Availability depends on what Apple supplies with this version of macOS. A cloud icon means the Mac has a local preview but needs the original picture. Select a tile to see the download size, then confirm **Download & use**. Cancelling leaves the project unchanged. Browsing the gallery and opening the practice project require no wallpaper downloads.

Stillcut converts the selected image to a still frame for the project. It never changes the desktop wallpaper, reads the current wallpaper setting or scans personal photos. To install a picture for macOS itself, use [Apple’s Wallpaper settings](https://support.apple.com/guide/mac-help/mchlp1103/mac). Reopen Stillcut to refresh its inventory. If a favourite picture is absent, use **My images** to import a file you have permission to use.

The app and public website ship no Apple or Microsoft wallpaper files. A selected background can be visible in shared or exported media. Check the rights to artwork before distributing it.

## Private Mac website preview

The public website cannot enumerate a device’s system folders. On a local Mac preview, run the following command from the repository root with Node 22 or later. It prepares the named stock HEIC files in the script, including Mac Pink, iMac Purple and iMac Yellow. This command works offline.

```sh
node scripts/preview-wallpapers.mjs
```

To add **Big Sur Graphic**, **Ventura Graphic**, **Monterey Graphic** and **Catalina**, opt in with `--classics`. The script needs the current debug desktop binary. Build it once after setting up the [desktop development environment](desktop.md).

```sh
cargo build --locked --manifest-path desktop/Cargo.toml
node scripts/preview-wallpapers.mjs --classics
```

This requests only those four titles, one at a time, using the same Apple catalogue and verification path as the desktop editor. If all four are missing, the current catalogue requires about 287 MB of downloads in total. The helper uses installed originals when available. It cannot supply an image Apple omits from the local inventory. Retry the command after a failed transfer. A successful conversion creates a private checksum receipt so subsequent runs can reuse that image offline.

The preview reads `catalog.json`, `<id>.jpg` and `<id>-thumb.jpg` under `.data/preview-release/web/local-wallpapers/`. Serve the prepared web root only on loopback. The editor recognizes the private preview on port 4123 and its development proxy on port 5135. Refresh an open editor after preparing files. Keep this directory and the adjacent private receipts out of public hosting and release artifacts. The release packager excludes both `.data` and `local-wallpapers`.

If you already have this private preview running, refresh `http://127.0.0.1:4123/app?demo`. For a fresh preview, build the release server and web app with `npm run build` first. The following macOS commands merge the public app into the private web root, preserving prepared wallpaper files. Use them with port 4123 free.

```sh
ditto web/dist .data/preview-release/web
STILLCUT_BIND=127.0.0.1:4123 \
STILLCUT_ORIGIN=http://127.0.0.1:4123 \
STILLCUT_DATA="$PWD/.data/preview-release/data" \
STILLCUT_WEB="$PWD/.data/preview-release/web" \
target/release/stillcut serve
```

The macOS debug binary exposes `--preview-wallpapers list` for JSON and `thumb ID`, `full ID` or `download ID` after the same flag for a JPEG on stdout. Only `download` permits a network request. No operation accepts a file path or a URL. Release builds omit this helper.

## Desktop API

```ts
import { invoke } from '@tauri-apps/api/core'

type Wallpaper = {
  id: string
  title: string
  system: 'macOS' | 'Windows' | 'Linux'
  downloadBytes?: number
}
const pictures = await invoke<Wallpaper[]>('system_wallpapers')
const preview = (id: string) => invoke<string>('system_wallpaper', { id, thumbnail: true })
const background = (id: string) => invoke<string>('system_wallpaper', { id, thumbnail: false })
// Call only after the user confirms the displayed title and size.
const download = (id: string) => invoke<string>('system_wallpaper', { id, thumbnail: false, download: true })
```

Only the local main webview can request pictures. IDs are opaque and match an in-memory catalogue. A missing, changed or invalid asset leaves the existing background in place. The longest JPEG edge is 208 pixels for thumbnails or 2,560 pixels for full backgrounds. Detailed images may be reduced further to fit the 1,400,000-character data URL limit. A full-size background can use a large part of a 2 MiB cloud project document. Keep thumbnails out of snapshots.

## Sources and safeguards

| Platform | Stock sources                                                                                                                                                         |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS    | `/System/Library/Desktop Pictures`, its `.wallpapers` folder, and `/System/Library/Wallpapers/.default`. Image I/O downsamples HEIC, HEIF, JPEG and PNG directly in memory. The system `sips` utility handles fallback conversions. |
| Windows  | `Web\Wallpaper` and `Web\4K\Wallpaper` inside the system Windows directory. JPEG and PNG.                                                                             |
| Linux    | `/usr/share/backgrounds`, `/usr/share/wallpapers` and `/usr/share/xfce4/backdrops`. JPEG and PNG.                                                                     |

The reader rejects links, Windows reparse points, unsupported formats and ordinary files above 64 MiB. On Unix the source and its parent directories must be root-owned and protected against writes by group or other users. Conversion happens off the UI thread.

For Apple’s optional pictures, Stillcut matches a local `.madesktop` descriptor to its exact thumbnail and the system MobileAsset inventory under `/System/Library/AssetsV2/com_apple_MobileAsset_DesktopPicture`. Installed system packages take precedence. For missing originals the app accepts only the system catalogue’s exact desktop-picture package paths on [Apple’s HTTPS download host](https://support.apple.com/en-us/101555), `updates.cdn-apple.com`. It refuses redirects, caps both archive and image at 160 MiB, checks the exact download length and catalogue checksum, and verifies the package identity before extracting one regular HEIC member. It discards temporary originals and archives after conversion. The desktop process keeps at most twelve of these rendered JPEGs in memory.

## Verification

`cargo test --manifest-path desktop/Cargo.toml --locked wallpapers:: -- --test-threads=1` checks the catalogue, image limits and synthetic packages. On macOS it also exercises both sizes of an installed picture when available. These tests do not fetch Apple artwork or capture the screen.

After building the server and website, run `npm run test:wallpapers` for a disposable HTTP fixture using synthetic JPEGs. Use `STILLCUT_STOCK_PREVIEW=http://127.0.0.1:4123 npm run test:wallpapers` against a running private preview. The latter checks the actual local catalogue and suppresses screenshot artifacts.
