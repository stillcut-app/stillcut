# <img src="web/public/stillcut.svg" width="32" height="32" alt=""> Stillcut

Take a screenshot, turn a recording into a short walkthrough, and share it from a server you control. The desktop app works locally. The browser editor, private project library and public links run on your own domain.

[Get Stillcut](https://github.com/stillcut-app/stillcut/releases/latest) · [Watch the launch film](https://github.com/stillcut-app/stillcut/releases/latest/download/Stillcut-launch.mp4) · [Self-host](docs/self-hosting.md) · [API](docs/api.md) · [Security](SECURITY.md)

![Stillcut motion editor with a live preview, a style inspector and separate tracks for text, camera moves and clips](web/public/social.png)

## Get the app

| Platform | Download | Before recording |
| --- | --- | --- |
| macOS 15+ | [Apple silicon](https://github.com/stillcut-app/stillcut/releases/latest/download/Stillcut-mac-arm64.dmg) · [Intel](https://github.com/stillcut-app/stillcut/releases/latest/download/Stillcut-mac-x64.dmg) | Drag Stillcut to Applications and [enable direct capture](docs/desktop.md#macos-permissions). |
| Windows | [x64](https://github.com/stillcut-app/stillcut/releases/latest/download/Stillcut-windows-x64.exe) · [ARM64](https://github.com/stillcut-app/stillcut/releases/latest/download/Stillcut-windows-arm64.exe) | Check WebView2 and [set up FFmpeg](docs/encoder.md) in the app before recording. Portable ZIPs are also available. |
| Debian 12+ | [x64](https://github.com/stillcut-app/stillcut/releases/latest/download/Stillcut-linux-x64.deb) · [ARM64](https://github.com/stillcut-app/stillcut/releases/latest/download/Stillcut-linux-arm64.deb) | Install with `sudo apt install ./Stillcut-linux-x64.deb` or the matching ARM file to resolve dependencies. Check [Wayland support](docs/desktop.md). |
| Chrome and Edge | [Extension](https://github.com/stillcut-app/stillcut/releases/latest/download/Stillcut-extension.zip) | Follow the [setup guide](docs/extension.md) to capture full pages or preview responsive layouts. |
| Phone or tablet | Open `/app` on your HTTPS server | Import an image or system recording. Camera and browser screen sharing depend on device support. |

Use the [checksums](https://github.com/stillcut-app/stillcut/releases/latest/download/SHA256SUMS) to check your download. Since 1.0.4, Mac updater releases use a consistent self-signed app identity. They lack Apple notarization. Windows builds lack Authenticode signatures. The OS may block a downloaded app. You can [build from source](docs/desktop.md) or sign your own distribution. Stillcut checks [release signatures](docs/updates.md) separately before installing an update.

## What you can do

<p>
  <img src="docs/images/native-video.png" width="31%" alt="Choose a display, window, area or camera and adjust the target frame rate">
  <img src="docs/images/record-motion.png" width="31%" alt="Preview how a click changes the zoom, duration, easing and motion blur">
  <img src="docs/images/record-cursor.png" width="31%" alt="Pick a cursor, size, smoothing, color and click indicator">
</p>

| Task | Tools |
| --- | --- |
| [Organize your workspace](docs/library.md) | Search with ⌘K or Ctrl+K, start from six editable examples or a blank canvas, organize local collections and tag a selection. |
| [Capture](docs/capture.md) | Draw a region, mark it up, copy it or save it in one step. Record your screen with optional sound, microphone, camera and editable pointer on supported systems. |
| [Instant replay](docs/replay.md) | Keep the last 15 seconds to 5 minutes of one display. Save a local clip with a [custom shortcut](docs/shortcuts.md) while the buffer continues. |
| [Edit](docs/editor.md) | Crop and redact, read text locally, add a frame or wallpaper, trim clips, smooth a zoom and save a look to reuse. Switch between a still and a motion project. |
| [Make clips](docs/clips.md) | Cut by time or transcript, edit captions, and export an MP4, WebM or [GIF](docs/gif.md). [Optional integrations](docs/desktop-ai.md) can suggest edits for review. |
| [Bring your library](docs/imports.md) | Import exported files from Loom and Cap, along with supported titles, notes and subtitle files. |
| [Edit with MCP](docs/mcp.md) | Give a local client access to selected cloud projects. Preview trims, zooms and redactions, then approve a revision-checked edit or undo it. Starts read-only. |
| [Work across devices](docs/self-hosting.md) | Pair your devices, store private projects in SQLite and local storage or a private S3-compatible bucket, and edit from the dashboard. |
| [Share](docs/sharing.md) | Send an unlisted link or QR code, add chapters and captions, collect timed feedback, and revoke access. The server serves image and video metadata for chat previews. |

No account or AI provider is required for capture, local editing or export. Read [platform details](docs/desktop.md) and the [feature comparison](docs/feature-comparison.md) for supported modes and limits.

## Run locally

On your development Mac, double-click **Preview.command** in a built project to open the website and local Mac app together. It reuses Stillcut on port 4123 when available. If it starts a server, leave that Terminal window open while you preview. For a sample project, open [the motion editor](http://127.0.0.1:4123/app?demo). The Mac app starts at the recorder. Choose **Library → Try the sample project** to edit without screen access.

The Apple silicon server archive includes the compiled server and web app. Install FFmpeg with the `ffprobe` program, H.264 encoding via libx264 and AAC support. On a Mac with Homebrew, run `brew install ffmpeg`. Extract the archive and run `Start Stillcut.command` or `./stillcut` from the extracted directory. The server stores local data in `.data` by default. Keep that folder when upgrading.

For the source build install [Node.js](https://nodejs.org/) 22.12 or newer, [stable Rust](https://rustup.rs/) and [FFmpeg](https://ffmpeg.org/). Node 24 was used for development. Ensure `cargo`, `ffmpeg` and `ffprobe` are on PATH.

```sh
npm ci
npm run build
npm start
```

Open `http://127.0.0.1:4123`. A loopback link works only on that computer. For links that other people and Discord can fetch, follow [the public HTTPS guide](docs/self-hosting.md). Never forward an unprotected development server or expose its storage directory.

## Host it yourself

For a native Linux installation, extract the `amd64` or `arm64` Linux server archive and follow the [native Linux instructions](docs/self-hosting.md#native-linux-archives). These packages include the browser app and require an external FFmpeg installation. Point the desktop app at your server in **Settings → Server**.

Use the [self-hosted archive](https://github.com/stillcut-app/stillcut/releases/latest/download/Stillcut-selfhost.zip) or the project source. On a server with Docker Compose and a domain pointing to it, run

```sh
cp .env.example .env
# Set the domain, operator name, public contact address and private upload key.
docker compose config --quiet
docker compose up -d --build
```

The included Caddy configuration terminates TLS and proxies to the internal app. Only the proxy publishes ports. The service uses SQLite and a persistent media volume. Copy any platform downloads into `release/` using the names in [the guide](docs/self-hosting.md). The web page lists only available files.

Before public use, review the [terms](web/src/site/Policy.tsx), acceptable use and privacy text for your installation, set the contact information, establish a reporting process and test backups. The included text is a starting point for the operator. Infrastructure, jurisdiction and moderation practices vary.

## Capture, edit and share

1. Use **⌘/Ctrl Shift 2** for an area screenshot or **⌘/Ctrl Shift 6** to start and stop recording on desktop. Change keys under **Settings → General → Keyboard shortcuts**. In the browser, choose a source in its own picker.
2. Select your source. On supported devices you can add microphone audio, system sound, a delay and camera input. Permission prompts depend on the OS and browser. See [the platform notes](docs/desktop.md) and [recorder controls](docs/capture.md).
3. Choose **Stop** to open the recording in the editor. On Mac, use the menu bar timer to pause, resume or stop. Switch between **Static** and **Motion**. Crop and annotate, add a frame or wallpaper, adjust perspective, trim or split clips, place manual zooms and type timed captions. On macOS, Windows and local X11, **Zoom on click** can follow clicks in display or area recordings. Open **Export → View original** to inspect the source.
4. The editor keeps incoming originals locally while decoding. **Done** commits the edits. **Export** renders a separate image or video. If another window changed the same project, choose **Save a copy** to keep both versions. Back up important work before clearing app or site data.
5. To share, open the share controls, check the rendered result, choose the title and expiry, then upload. For completed captures you want to send immediately, enable **Auto-upload**. Incoming files and interrupted recordings open for review.
6. In **Shared**, switch between a preview page and a direct PNG or MP4. Anyone with a link can download the media. Set an expiry or delete the link to stop new access. Recipients and chat services may keep independent copies.

On desktop, **Export → Pin on top** keeps a rendered screenshot visible while you work. **Read QR code** scans the current frame locally. To send your own link to a phone, choose **Show QR code** after uploading it.

Use a solid mask for private content. Pixelation can leave information recognizable. Verify a moving recording throughout its duration. Your local original still contains the unedited content, and editing a project never changes existing uploads.

## Developer tools

```sh
npm run dev           # Development web app on 5135 and a local Rust API on 4123
npm run desktop       # Tauri desktop development and the Vite UI
npm run studio        # Storybook on 6006, without opening a browser
npm run studio:build  # Static component workshop in workshop/dist
npm run package       # Package the desktop app for the current host
```

The website uses shadcn/ui with Base UI. Phosphor icons appear on the website and dashboard, and Lucide icons label the capture and editing tools. Fonts load locally and transitions respect reduced motion. The [UI workshop](docs/design.md) is development only. Read [the release checks](docs/testing.md), [renderer notes](docs/engine.md) and [bridge contract](docs/bridge.md) for technical details.

## Layout

| Directory | Contents |
| --- | --- |
| `desktop/` | Tauri, platform capture adapters, local files, tray, shortcuts and streaming HTTP client |
| `web/src/capture/` | Recorder, source picker, browser capture and annotation overlay |
| `web/src/studio/` | Editor, inspector, crop tool, clip and effect timeline |
| `web/src/engine/` | Canvas and WebGL preview, local video and audio export |
| `server/` | Axum, SQLite, uploads, media preparation, metadata, feedback, reports and session pairing |
| `extension/` | Chromium Manifest V3 page capture and local handoff |
| `workshop/` | Storybook fixtures for key UI states |
| `release/` | Optional compiled downloads and archives |

## Project

The desktop shell, capture adapters and media server use Rust. The web interface and rendering engine use TypeScript. See the [contribution guide](CONTRIBUTING.md), [release process](docs/releasing.md) and [private reporting policy](SECURITY.md).

Stillcut’s original code is available under the [Apache License 2.0](LICENSE). See [credits](docs/credits.md) and the [bundled third-party notices](web/public/third-party.txt) for dependencies and artwork.
