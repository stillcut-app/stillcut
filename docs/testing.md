# Testing and releasing Stillcut

## Local prerequisites

Use Node 24, stable Rust, a C compiler and a maintained FFmpeg build with ffprobe, libx264, AAC, libvpx and libopus. Use a disposable working directory for release tests. The browser scripts run one headless browser at a time. They start their own loopback services and use temporary libraries, generated tracks, test-only device inputs and a clipboard double. They do not require a public domain, a Discord account or a real screen recording.

Install dependencies and build the production frontend before the integration checks. Run each command separately on small machines. The scripts honor `PLAYWRIGHT_BROWSERS_PATH`. The main UI suite defaults to the installed Google Chrome on macOS and bundled Chromium elsewhere. Install the Playwright engines used by your checks.

```sh
npm ci
npx playwright install chromium webkit firefox
npm run build
npm test
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
```

`npm test` builds the debug service used by the browser suites. Set `STILLCUT_BIN` to an absolute executable path to use a different build. The API tests exercise the real database and media pipeline, including invalid media, revocation, reports, image normalization, MP4 remuxing, WebM conversion and mixing multiple audio streams.

## Background browser checks

```sh
npm run test:ui
npm run test:auto
npm run test:consent
npm run test:offline
npm run test:projects
STILLCUT_AUDIT=strict npm run test:site
npm run test:domains
npm run test:onboarding
npm run test:cloud
npm run test:imports
npm run test:clips
npm run test:looks
npm run test:recorder
npm run test:render
npm run test:compression
node tests/playhead.mjs
node tests/find-tool.mjs
node tests/handoff.mjs
node tests/encoder.mjs
node tests/weak-codecs.mjs
node tests/creative.mjs
node tests/pixels.mjs
node tests/qr.mjs
node tests/gif.mjs
node tests/guides.mjs
node tests/launch-site.mjs
npm run test:extension
npm run test:motion
npm run test:long
STILLCUT_SCREENSHOTS=/tmp/stillcut-tour npm run test:tour
STILLCUT_AUDIT=strict npm run test:visual
npm run studio:build
npm run test:studio
```

| Check | What to look for |
| --- | --- |
| UI | Create a library, edit an image and a motion project, reopen it, export, share, moderate, expire and revoke. Chromium also checks the offline shell. |
| Website | Check pre-rendered documents, canonical links and local assets. Move and mark a selection, copy and edit it, use timestamp links, search guides and switch package categories. |
| Split origins | Use 127.0.0.1 and localhost on the same ephemeral port to test separate cookies, private project access, cropped screenshot fragments and transfer of edits to the dashboard. |
| Onboarding | Run the interactive permission guide against simulated OS responses, decline access, recheck status and start locally. |
| Cloud | Use a temporary object-store fixture. Verify initial consent, direct PUT, remote reopen, concurrent changes, save as copy, API key revocation and deletion. |
| Imports | Import synthetic media and captions, match a rendered Cap project, handle duplicates and cancel a batch. Check individual consent for unedited Cap screen takes and ensure excluded tracks stay unread. |
| Clips | Save a shortened copy, check transcript timing and caption edits, and review simulated provider responses before applying cuts. |
| Looks | Test the built-in styles, saved presets, wallpaper persistence, mobile layout and undo. |
| `npm run test:dashboard` | Verify templates, multi-selection, local collections, cross-tab settings, storage estimates and mobile controls. |
| `npm run test:frames` | Export each of the eight browser styles in both themes and compare the normalized preview, compact crops and saved project. |
| Automatic upload | A saved image and recording create links after explicit opt-in. Failed uploads remain recoverable. An imported file stays local. |
| Consent | Verify that changing a session, pairing, revoking a device or switching off sharing elsewhere stops stale automatic uploads. |
| Offline | Install an update in another tab, keep an existing editor running, disconnect it and export from the previous cached app. |
| Projects | Test two concurrent editors, loss of a decoder, reload during Crop, protection of newer edits and independent saved versions. Verify file data and metadata together, including the fallback when private WebKit storage rejects a File. |
| Recorder | Synthetic screen, camera, microphone and system mix. Direct capture, stale access recovery, one-time picker isolation, selection, annotation, delayed recording and stop controls. |
| Renderer | Compare frames before and after redaction, check zoom, perspective and audio, cancel a render and decode the exported media. |
| Frame timing | Sample the playhead at the browser’s animation cadence on the site and in the editor. Verify single-frame stepping and count frames in a re-encoded 120 fps fixture. |
| Capture handoff | Copy, save or upload a marked-up crop with a simulated clipboard. Stop a recording and reopen it while a library resize is pending. Check that the editor keeps the correct window size. |
| Media compatibility | Exercise export without the preferred platform encoders, desktop FFmpeg setup and GIF decoding. Check frame timing and rendered details. |
| Public guides and QR | Check that captions and chapters require consent, links respect revisions, and reading a QR code from rendered pixels never follows a URL. |
| Extension | Use a temporary Chromium profile and a local test page. Pass a capture to the production app without publishing it. |
| Motion | Inspect transitions and reduced motion. Check that the inspector stays idle during playback. Export and decode a five-second 1080p sample. |
| Long recording | Generate a half-hour clip, scroll and zoom the timeline, and adjust short events near the end. |
| Tour | Record a single browser page and exercise the editor, rendering and local sharing. Uses the Playwright FFmpeg helper and system FFmpeg. |
| Visual | Inspect phone, compact, desktop, landscape and dark layouts. Strict mode turns the selected automated accessibility findings into test failures. |
| Workshop | Open the production components inside the built Storybook and interact with their controls. |

Use `STILLCUT_SCREENSHOTS` for a local output directory with the visual, UI and motion checks. Use `STILLCUT_CAPTURE_PREVIEWS` with the recorder and extension. Keep test output outside the shipped app.

```sh
STILLCUT_BROWSER=webkit npm run test:ui
STILLCUT_BROWSER=webkit npm run test:projects
STILLCUT_BROWSER=webkit npm run test:auto
STILLCUT_CAPTURE_BROWSER=webkit npm run test:recorder
STILLCUT_ENGINE_BROWSER=webkit npm run test:render
STILLCUT_BROWSER=firefox npm run test:visual
```

The automatic upload check uses a synthetic recording where the browser has `MediaRecorder`. In builds without a recorder, including some Linux WebKit builds, it opens and cancels the import picker, checks that nothing was uploaded, then verifies expiry and local retention with a screenshot. The native Linux recording test runs separately under Xvfb.

For the optional HTTPS check, put Caddy and OpenSSL on PATH or set `CADDY_BIN`. Run `npm run test:https`. A short-lived certificate is confined to the test process. The test fetches real HTTPS responses with a Discordbot user agent, checks the preview tags, fetches the media, verifies seeking and then removes the links. It never posts to Discord.

## Object storage and processing

The normal tests use a local storage double, an Ollama-compatible fixture and no external subscription. For an independent check against a real S3-compatible service, install [RustFS](https://github.com/rustfs/rustfs/releases) locally. Supply a path to its executable and use cURL with AWS SigV4 support. The test starts its own process on loopback with temporary keys and an empty volume, creates a disposable bucket and tears it down after the run. It ignores any existing bucket configuration.

```sh
RUSTFS_BIN=/path/to/rustfs npm run test:object-store
```

The local Whisper check is optional. Give `STILLCUT_TEST_SPEECH` a directory containing the test-only assets described in [the provider tests](../tests/providers.test.mjs). No recording devices are opened. For live hosted providers, use a test account, review processing costs and send a short, synthetic clip. Never commit credentials or test audio.

## Desktop checks

The private Mac smoke build puts a non-interactive orange panel behind your desktop. On disposable GitHub runners, the panel is visible so the virtual display can render it. Both paths use the display's native scale. ScreenCaptureKit queries only this process. The test checks the panel identifier and owner before capturing that one window, writing a PNG and checking pixel values through the hidden WKWebView and the editor. The copy check writes the PNG to a uniquely named AppKit pasteboard, reads back every byte, then releases the private pasteboard. It never requests access to the user's display or reads or writes their clipboard. Testing the system picker on a different application's window still requires interactive approval.

On an Apple silicon Mac with the development tools installed and macOS 15 or newer, run

```sh
export MACOSX_DEPLOYMENT_TARGET=15.0
cargo fmt --manifest-path desktop/Cargo.toml -- --check
cargo clippy --manifest-path desktop/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path desktop/Cargo.toml --locked -- --test-threads=1
npm run test:desktop
npm run test:desktop:share
```

The last two commands use the debug-only hidden app harness. They exercise the real webview, asset URLs, streamed upload bridge, local source files, preferences, editing and reopening. The sharing check renders a PNG and an MP4, sends them to a temporary Rust server on the same computer, opens their previews, seeks in the MP4 and counts decoded frames.

On macOS, the sharing check also enables auto-upload in a disposable profile. It records the test panel, stops from the menu and deliberately stalls the first video load. It checks that the Motion editor recovers through the temporary file reader and that choosing Done closes the reader. During the upload the test splits the clip, waits for the inline share link, checks that the split is intact and undoes it. It verifies that the server received exactly one new capture and fetches the published clip as a preview crawler would. The checks cover metadata, byte ranges and decoded H.264 frames. No message goes to Discord. The [desktop guide](desktop.md) covers the optional large-file fixture, the platform adapters and the permissions to check on hardware.

## Package

Refresh the artwork and notices after changing the design or runtime dependencies. Rebuild the app and service before packaging so their embedded resources match.

```sh
npm run icons
npm run notices
npm run artwork
npm run build
npm run release
```

`npm run release` makes the source, unpacked-extension and self-hosted ZIPs. Run the following on an Apple silicon Mac to add a locally signed desktop app, a verified disk image and a loopback server package. The app uses an ad hoc signature. Use your own Developer ID, hardened runtime and notarization process for external distribution.

```sh
(cd desktop && MACOSX_DEPLOYMENT_TARGET=15.0 ../node_modules/.bin/tauri build --ci --no-sign --bundles app -- --locked)
npm run release:mac
npm run test:release
```

For Linux, build `cargo build --release --locked --target x86_64-unknown-linux-musl` and `cargo build --release --locked --target aarch64-unknown-linux-musl` on suitable builders. Install the corresponding Rust targets, musl build tools and a target C compiler for the bundled SQLite dependency. Put each static `stillcut` binary under `target/<triple>/release/`. Pass `-- --linux` to the release command to include both. The test checks ELF architecture, absence of a dynamic interpreter, executable permissions and web assets. Set `COMPOSE_BIN` to the standalone Compose binary to validate the extracted Compose configuration as well.

For additional desktop downloads, build each target on a suitable builder with `cargo build --manifest-path desktop/Cargo.toml --release --features custom-protocol --locked --target <triple>`. Build the production web app first. Transfer the resulting `desktop/target/<triple>/release` output to the packaging Mac, including the matching Windows WebView2 loader in the Cargo build tree. Linux packages use a Debian 12-compatible WebKitGTK 4.1 and GTK 3 toolchain. The Mac targets need the macOS 15+ SDK and Swift.

| Artifact | Desktop target | Packaging flag |
| --- | --- | --- |
| Intel Mac | `x86_64-apple-darwin` | `--intel` |
| Windows x64 | `x86_64-pc-windows-gnullvm` | `--windows` |
| Windows ARM64 | `aarch64-pc-windows-gnullvm` | `--windows-arm` |
| Debian x64 | `x86_64-unknown-linux-gnu` | `--deb` |
| Debian ARM64 | `aarch64-unknown-linux-gnu` | `--deb-arm` |

For a complete release, make the target libraries available to Cargo on the packaging Mac. Run `cargo tree --manifest-path desktop/Cargo.toml --locked --target <triple>` for each desktop target, and the same command with `server/Cargo.toml` for the two musl targets. Generate combined attributions **before** building the web app and desktop binaries. The notices generator runs offline.

```sh
npm run notices -- x86_64-apple-darwin x86_64-pc-windows-gnullvm aarch64-pc-windows-gnullvm x86_64-unknown-linux-gnu aarch64-unknown-linux-gnu x86_64-unknown-linux-musl aarch64-unknown-linux-musl
# Build the web app, servers, app bundle and each additional target as described above.
npm run release:mac -- --linux --intel --windows --windows-arm --deb --deb-arm
npm run test:release
```

The release test verifies checksums, archive contents, the source exclusions and the extension manifest. On Mac it also launches a temporary copy of the packaged server, tests its download list and reads a byte range of a new upload. Compare `SHA256SUMS` with a trusted copy before moving binaries between hosts.

## Verify the installers on hosted machines

The default-branch workflows use disposable GitHub runners. No signing key, provider credentials or personal recordings are needed. The Compose check creates a throwaway installation with a private test certificate bound to a loopback port. It uploads example media, recreates the containers, checks the saved links and revokes them.

```sh
gh workflow run self-host-smoke.yml
```

To check a published prerelease before promoting it, substitute the matching release tag. Leave out `--field prerelease=true` for a stable release.

```sh
gh workflow run windows-smoke.yml --field tag=v1.0.0 --field prerelease=true
gh workflow run package-smoke.yml --field tag=v1.0.0 --field prerelease=true
```

| Target | Automated evidence | Test separately on a real device |
| --- | --- | --- |
| macOS Intel and Apple silicon | Mount DMG read-only, verify code signatures, compare the app to the updater archive, start and quit the first-launch screen | Gatekeeper on a quarantined download, privacy prompts, real microphone, FaceTime camera, multiple displays |
| Windows x64 and ARM64 | Verify installer and PE architecture, open WebView2, reinstall and remove while preserving test data. See [Windows smoke tests](windows-smoke.md). | SmartScreen, WASAPI output routing, DirectShow devices, HDR and mixed display scaling |
| Linux x64 and ARM64 | Install .deb and dependencies, launch in a new Xvfb session, capture a region and record a synthetic desktop. Decode H.264 and check that the WebKitGTK editor paints both reference colors after a seek. | Wayland portal, PipeWire audio and physical high-refresh displays |

The isolated app test maps its Linux window inside a dedicated virtual X11 session. WebKitGTK needs a mapped window to calculate a viewport. Hosted Windows runners use their disposable desktop. Local hidden Mac tests use a unique app identity, simulated permission handlers, and no global shortcuts or real clipboard. The Mac recording fixture allows only its own animated panel. It verifies Stop, playback pixels and timeline editing after pausing and resuming.

On macOS this test also needs to save while its window is completely hidden. It inherits the same [background scheduling setting](https://docs.rs/tauri/latest/tauri/webview/struct.WebviewWindowBuilder.html#method.background_throttling) as the packaged app. Its failure report distinguishes a pending file read or database request from a window resize, without recording file names or media.

## Before public use

- Check permission denial, display selection, high DPI and multiple monitors on real hardware. Confirm shortcut conflicts, tray behavior, microphone and system sound, camera, pause, stop and recovery after sleep.
- Test touch gestures, mobile imports, playback and file saving on your supported devices. Automated layout and accessibility checks cover only part of the experience. Check keyboard navigation, screen readers and zoom as well.
- Use the actual host, domain, configured operator details and upload restrictions. Confirm the volumes persist across restarts. Restore a backup in isolation and check deletion and report handling.
- Follow the [hosting guide](self-hosting.md) for a live preview check with a non-sensitive image and video. A synthetic crawler check does not exercise Discord’s own cache, permissions or clients. Do not rely on link expiry to recall downloaded copies.
