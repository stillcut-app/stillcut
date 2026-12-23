# Installed system wallpapers

The desktop editor can show artwork already installed with the operating system. The app ships no Apple or Microsoft wallpaper files. It does not inspect the current wallpaper setting, a personal photo library, a home directory or a cloud catalogue. A machine without supported local artwork returns an empty list.

## Editor integration

Request the list when opening the background picker. Load small previews for visible entries and fetch a full image only after the user chooses one.

```ts
import { invoke } from '@tauri-apps/api/core'

type Wallpaper = { id: string, title: string, system: 'macOS' | 'Windows' | 'Linux' }
const installed = await invoke<Wallpaper[]>('system_wallpapers')
const preview = (id: string) => invoke<string>('system_wallpaper', { id, thumbnail: true })
const background = (id: string) => invoke<string>('system_wallpaper', { id, thumbnail: false })
```

The two image requests return `data:image/jpeg;base64,` URLs. The longest edge is at most 208 pixels for thumbnails or 2,560 pixels for full backgrounds. Each URL fits within 1,400,000 characters. Detailed images may be reduced further. A full-size background can still use much of a 2 MiB cloud project document. Keep thumbnails out of snapshots.

Only the local main webview can call these commands. IDs are opaque and match an in-memory list built once per process. A missing, changed or invalid file returns a generic error. Keep the current background and offer another choice. Relaunch the app to refresh installed entries.

## Stock locations

| Platform | Locations and formats |
| --- | --- |
| macOS | `/System/Library/Desktop Pictures` and installed scenes in its `.wallpapers` folder. HEIC, HEIF, JPEG and PNG use the system `sips` utility. Small system thumbnails are used only for entries with a full local picture. |
| Windows | `Web\Wallpaper` and `Web\4K\Wallpaper` inside the system Windows directory. JPEG and PNG. |
| Linux | `/usr/share/backgrounds`, `/usr/share/wallpapers` and `/usr/share/xfce4/backdrops`. JPEG and PNG. |

The Rust reader rejects links, Windows reparse points, unsupported formats and files larger than 64 MiB. On Unix the source and its parent directories must be root-owned and not writable by the group or other users. Conversion happens off the UI thread. macOS uses a private temporary directory and removes its conversion output after reading it. Other systems decode one image at a time with size limits.

The commands do not make a network request. A selected background becomes visible in exported or shared media. Check the rights to any artwork you plan to distribute.

Run `cargo test --manifest-path desktop/Cargo.toml --locked wallpapers:: -- --test-threads=1` for catalogue and image tests. On macOS the tests also exercise both sizes of an installed picture when available. They do not capture a screen or change the desktop wallpaper.
