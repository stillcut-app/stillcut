# Stillcut desktop

Stillcut packages its TypeScript interface in a Tauri 2 window. Rust owns screen capture, shortcuts, the tray, the private file store and uploads. The app opens as a compact recorder. The editor and library have their own window sizes. Drag the header to move the window, or the grip to move the floating recording controls on macOS.

## First use

The permission guide opens before the recorder. You can try the sample or import a file without granting access to a screen, camera or microphone.

1. Open **Settings → Server**. Enter the HTTPS origin of your Stillcut installation, for example `https://clips.example.org`. For a server running on this computer the default is `http://127.0.0.1:4123`.
2. Connect to the server. Enter its upload key if required. To use an existing library, create a pairing code on a linked device and enter it here. A fresh device otherwise starts its own library.
3. Choose a display, window, area or camera. Click the source name to change the selection. When prompted, grant access only to the inputs you intend to use.
4. Choose **Stop** to open the recording in the motion editor. You can play, trim or annotate the clip before exporting. Enable auto-upload only if you want newly completed captures shared immediately. Anyone with a working link can view the capture. A Discord preview requires an internet-reachable HTTPS server.

By default, **⌘/Ctrl + Shift + 2** starts an area screenshot and **⌘/Ctrl + Shift + 6** starts or stops recording. Open **Settings → General → Keyboard shortcuts → Edit** to [change, clear or reset shortcuts](shortcuts.md). Closing the recorder during capture asks it to stop. See [capture controls](capture.md) for annotation shortcuts and area selection.

On Mac, choose **Record screen** to use the selected display directly. If you explicitly choose **Use macOS picker once**, the app shows a short countdown after you select a display. Press Escape to cancel. A running timer in the menu bar confirms recording. Click it for **Stop recording**, **Pause recording** or **Show recording controls**. To keep controls out of a display recording, use the timer or your shortcut. You can also click Stillcut in the Dock to show the controls.

On Windows, use the tray icon to stop the recording or reopen the controls. On Linux X11, restore the minimized window from the taskbar or window switcher. On Wayland, Stillcut hides the launcher before recording so it stays out of the video. Open Stillcut again from Applications to pause or stop your current recording. You can also run `stillcut-desktop` or use the tray where supported. Closing the idle Linux window exits the app.

On Linux you can finish a take without showing Stillcut in the last frames. Choose **Stop recording** from the app icon menu if your desktop supports quick actions, or assign `stillcut-desktop --stop-recording` to a keyboard shortcut in your desktop settings. This only stops an active take. If you have no recording in progress it opens Stillcut.

## Pin an image

Choose **Pin on top** in the image editor’s export menu to keep a read-only copy of the current render beside another app. Move it by the title bar and resize it by the edges. Edits made later stay in the project. Close the pin with the system window controls. Window placement and keeping windows above other apps depend on the desktop environment.

Pins stay in memory and disappear when closed or when Stillcut quits. Pinning does not upload the image. Keep up to two pins open. Each PNG can be up to 24 MiB and 24 megapixels, with combined limits of 32 MiB and 32 megapixels. A visible pin may appear in screen recordings.

## Native capture support

| Host | Stills and video | Sound and controls |
| --- | --- | --- |
| macOS 15+ | [ScreenCaptureKit](https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-in-macos) captures a display, window or area directly into PNG or H.264 MP4. | System sound, selectable microphone, pointer visibility, opt-in click zooms and an always-on-top timer. |
| Windows | [XCap](https://github.com/nashaofu/xcap) stills and FFmpeg GDI recording of a display, window or area. | Optional WASAPI system sound and selectable DirectShow microphone. Use the tray or shortcut to stop. |
| Linux on X11 | XCap stills and FFmpeg X11 recording of a display, window or area. | PulseAudio or a compatible PipeWire service for the microphone and system monitor. |
| Linux on Wayland | XCap captures a display or area through the compositor, up to 30 fps. Window stills vary by compositor. For single-window recording use a browser with a window picker. | The compositor controls available sources, cursor capture, shortcuts, placement and prompts. Some desktops need an app indicator extension for tray menus. |

On Wayland, a working screenshot doesn't guarantee that the ScreenCast portal can start a video stream. Recording depends on PipeWire, a [portal backend for your desktop](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.ScreenCast.html) and enough output information to match the display you selected. A headless Sway session with the software renderer could take screenshots in our tests, but its portal couldn't deliver video. If the picker closes without starting a recording, check the desktop's screen sharing service. A browser with a working screen picker or a local X11 session can also record a display.

Camera-only capture uses the system webview and its permission prompts. Camera availability, media decoding and accelerated export depend on that webview and device. Mobile devices can use the web app and import media from the system recorder.

### Camera overlay

On macOS, Windows and local X11, choose **Record → Camera overlay**, select an input by name and start from the launcher. Each take needs a new selection. The camera stays off while you choose it. Tray and shortcut starts clear the selection. The overlay appears in the lower right of the saved video, including any successful auto-upload. It cannot be moved after capture. Turn on the microphone separately to record sound.

On macOS, grant camera access when prompted. Stillcut uses [AVFoundation](https://developer.apple.com/documentation/avfoundation/avcapturevideodataoutput) with a built-in or external video camera that supports 640×480 or 1280×720. The camera starts with the recording and closes on pause. Resume uses the same camera. Camera overlays limit screen capture to 60 fps and camera input to 30 fps. A temporary, video-only camera file stays on this Mac for each active segment.

After **Stop**, keep Stillcut open while it combines the camera and screen in one [Core Image](https://developer.apple.com/documentation/coreimage/cicontext) render. The encoder prefers hardware acceleration and copies the original audio tracks. Long or high-resolution takes need extra time and disk space. The webview and uploader cannot read the private camera cache. Stillcut removes the temporary camera files when processing or discarding finishes. Startup clears abandoned clips when no instance is using them. If the camera fails or the overlay cannot be completed, any recoverable screen recording opens for review with automatic sharing disabled. Screen-only recordings skip this render.

Windows resolves the selected [DirectShow device](https://ffmpeg.org/ffmpeg-devices.html#dshow) by its alternative name. Linux lists primary [V4L2](https://ffmpeg.org/ffmpeg-devices.html#video4linux2_002c-v4l2) nodes and rechecks the selected device on resume. Some drivers expose nodes without a usable video mode. If an input fails, check camera access, close other camera apps or choose a different device. On Wayland and remote X11 use the web recorder for an overlay.

One FFmpeg process [composites](https://ffmpeg.org/ffmpeg-filters.html#overlay) the camera into the screen recording with one H.264 encode. It accepts up to 30 camera samples per second and caps the screen target at 60 fps, with a reduced Auto budget. Pause closes the camera and resume requests the same device. A stopped input or stalled encoder can interrupt the take. Stillcut opens recoverable footage for review and skips automatic sharing on interruption.

### Frame rate and compression

**Auto** follows the selected display’s refresh rate. Window recordings use the display reported for that window at the start. Without usable timing information Auto requests up to 60 fps. macOS, Windows and local X11 can request up to 120 fps through 1440p. A 4K target and remote X11 top out at 60 fps. Wayland caps the video pipe at 30 fps. A manual setting also respects the selected display and platform limits.

On Windows and X11, Stillcut sets the capture rate on [gdigrab](https://ffmpeg.org/ffmpeg-devices.html#gdigrab) or [x11grab](https://ffmpeg.org/ffmpeg-devices.html#x11grab). Rates above 60 require a reported high refresh rate and a source of at most 3,686,400 pixels. A smaller output still requires reading the whole source. Selecting an area reduces the input too. Auto estimates CPU headroom from available logical processors and source size. For 1080p on a 120 Hz screen, four processors target 60 fps, six target 90 fps and eight target 120 fps. Choose a manual rate to override the estimate.

These are sampling targets. The grabbers can read the same image more than once, and a busy machine can fall behind. Stillcut uses [variable frame timing](https://ffmpeg.org/ffmpeg.html#Advanced-options) to preserve gaps without interpolating motion or filling a missed frame budget. When a Wayland compositor stops sending updates, a final hold preserves elapsed time. With audio active, the recorder also sends a hold about once per second to bound buffering.

On macOS, Stillcut reads the [display mode](https://developer.apple.com/documentation/coregraphics/cgdisplaymode/refreshrate) and can use the [screen’s maximum frame rate](https://developer.apple.com/documentation/appkit/nsscreen/maximumframespersecond) for variable refresh displays. The [capture interval](https://developer.apple.com/documentation/screencapturekit/scstreamconfiguration/minimumframeinterval) sets a ceiling. [ScreenCaptureKit delivers updates as the source changes](https://developer.apple.com/videos/play/wwdc2022/10155/), so static content, power saving and encoder load can lower the recorded rate. [The macOS recording writer](https://developer.apple.com/documentation/screencapturekit/screcordingoutputconfiguration) manages H.264 compression. Use a smaller recording resolution or adjust quality when exporting for smaller files.

Windows and Linux encode once using [FFmpeg’s libx264](https://ffmpeg.org/ffmpeg-codecs.html#libx264_002c-libx264rgb). **Compact**, **Balanced** and **High** use constant rate factors of 27, 21 and 17. Peak bitrate limits scale with output dimensions and frame rate. A native size check allows space for buffered frames and the MP4 index. If the final file still exceeds the server limit, Stillcut keeps it for review and skips automatic upload.

### macOS permissions

For direct screenshots, recording and replay, turn on **Stillcut** in **System Settings → Privacy & Security → Screen & System Audio Recording**. Enable **Microphone** or **Camera** only for features you use. Open **Screenshot → Area → Select area** to draw on the frozen display. Clicking **Window** lists windows inside Stillcut. Previews require an explicit click.

**If the switch is already on** after replacing the app, macOS may still recognize the previous build. Follow these steps once for the installed copy.

1. Choose **Show this copy in Finder** in Stillcut’s Screen access view. Check that you opened the app you intend to use in Applications.
2. Choose **Open System Settings**. Select the old Stillcut entry, click **−**, then click **+** and choose the installed app you just located. Allow access.
3. If the change hasn’t taken effect, click **Quit & reopen** in the idle launcher after visiting Settings. Returning to the access view only checks the grant. It never takes a screenshot or starts recording.
4. Choose **Select area** again. Escape cancels the selection. If auto-upload is on, turn it off before testing with private content.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/screen-access-dark.png">
  <img src="images/screen-access.png" width="315" alt="The Stillcut Screen access view with buttons for System Settings, Finder and Quit &amp; reopen.">
</picture>

**Screen access detected** means the system permission check passed. It doesn’t test a capture or read your window list. If **Show sources** still fails, the same view keeps the repair controls available. Quit and reopen the app before trying again.

macOS uses a [code identity](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements) to recognize an app across updates. Older ad hoc builds could have a different identity after every rebuild. Mac updater packages from 1.0.4 use a [persistent release identity](updates.md#mac-app-identity). Development builds and copies signed by other publishers can still need separate approval.

For a one-time screenshot or recording, choose **Use macOS picker once**. This explicitly opens the system sharing panel. Stillcut uses only the approved filter. A display selection stays active through area selection and the same recording. Cancelling leaves the screen unshared. Your previous display or window remains selected for future shortcuts and replay. On macOS versions before 15.2, area selection with multiple displays may need persistent access because the picker cannot always identify the chosen display.

If you select **Main display**, Stillcut remembers which screen was primary when you started the capture. Unplugging it during a countdown stops that take. Reconnect it or choose another display and start again.

### Cursor movement and clicks

For display and area recordings on macOS, Windows and local Linux X11, you can separately opt into an editable cursor, click indicators or suggested zooms. These options start off. An editable cursor hides the pointer in the original footage so the editor can draw it once. Click indicators and zoom suggestions use left-button presses only. For a single window, add zooms manually. Wayland uses the [screen sharing portal’s default cursor mode](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.ScreenCast.html).

The recorder samples only during active recording. It records movement and click locations as fractions of the chosen area, with a timestamp for the editor. It hides the pointer outside that area and stops sampling while paused. It never saves raw desktop coordinates or keyboard input. Very long recordings use fewer movement samples.

### Windows and Linux recording

Install FFmpeg with H.264 encoding through libx264 and AAC support. Windows needs [FFmpeg 7.0 or later with the gdigrab device](https://ffmpeg.org/doxygen/7.0/gdigrab_8c_source.html) for reliable window selection by handle. On Linux, install FFmpeg 5.1 or later and the GStreamer playback plugins used by WebKitGTK. Open **Recording options → Screen recorder setup** to check your encoder. The [encoder guide](encoder.md) covers installation and choosing a file. Stillcut checks the absolute path in `STILLCUT_FFMPEG`, your approved selection, the app directory, absolute PATH entries and Windows WinGet links in that order. Windows also offers **Download and use** for an optional, verified FFmpeg build from GitHub. It stays in Stillcut’s application data. On macOS, screen capture runs without FFmpeg.

On Windows and Linux, a local MP4 export can also use this encoder if the webview cannot write H.264 and AAC. Stillcut renders the edited video to a temporary WebM, converts it privately with FFmpeg, then offers the MP4 in the save dialog. Canceling the conversion stops the encoder. Saving a WebM directly skips the conversion.

On Windows, turn on **Microphone** and choose **Recording options → Microphone input**. **Automatic** uses `STILLCUT_MIC_DEVICE` if configured, otherwise the first available DirectShow microphone. A manual choice takes precedence. Stillcut checks the chosen device before recording and keeps the same device across pauses. If you unplug it, choose a new input.

On Windows, **System audio** uses [WASAPI loopback](https://learn.microsoft.com/en-us/windows/win32/coreaudio/loopback-recording) on the default multimedia playback device. **It can include every app playing on that output, including notifications and calls, even when recording a single window.** Turn it off when sharing sensitive material. Windows can exclude protected audio. Audio sent to another output is outside this mix. Microphone and system audio have separate switches and are mixed into a single stereo track when both are on.

The app only opens the playback stream after you opt in and start a take. An absent or incompatible playback endpoint stops setup. Pause closes the stream. Resume requires the original device to be the default again. Changing or disconnecting that device can interrupt a take. Review any recovered clip before sharing. The recorder uses [Windows packet timestamps](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudiocaptureclient-getbuffer) to keep sound aligned through silent periods. The native audio pipe has a bounded queue and stores no separate audio file.

For an existing custom setup, `STILLCUT_SYSTEM_AUDIO_DEVICE` explicitly selects a DirectShow input such as Stereo Mix in place of WASAPI. Only use a trusted loopback source. Run `ffmpeg -list_devices true -f dshow -i dummy` on Windows to see [DirectShow device names](https://ffmpeg.org/ffmpeg-devices.html#dshow). On Linux the two audio variables override the PulseAudio sources `default` and `@DEFAULT_MONITOR@`.

## Files, network and performance

- On Linux the editor opens a short-lived reader on `127.0.0.1` for each local video. On Mac it uses this reader only if the usual file preview stalls. The reader opens one file in Stillcut’s work or projects directory. A random URL lets the preview and export decoder seek independently. No folder listing or upload is available on this port. Closing the project cancels the reader.
- A new capture or import is saved as a local original before the editor tries to decode it. Use **Done** to keep your edits and return to the library. Using a tray command or shortcut from the editor saves your work before switching. Finish a crop or export first.
- The native close button and Quit wait for the local edit to finish saving. A failed save keeps the editor open for recovery. Close returns to the tray where supported. For a cloud project, choose **Done** to sync pending edits with the server before switching devices.
- If another window saved the project first, use **Save a copy** to keep both versions. This protects changes such as a new redaction from being replaced by an older tab.
- On Mac, the main webview can finish a save when the app is hidden. Preview playback and update checks pause until the window is visible.
- If a capture ends unexpectedly, Stillcut brings the recovered footage back for review. Automatic upload skips interrupted takes. Discarding a paused session deletes its temporary segments without joining them.
- If macOS stops recording because disk space is low, free space on the startup disk before trying again. When macOS finishes writing a playable clip, Stillcut opens it in the editor for review. If the file never finished saving, Stillcut reports the storage problem without offering a clip.
- Screen frames stay outside the webview during recording. macOS writes H.264 through [SCRecordingOutput](https://developer.apple.com/documentation/screencapturekit/screcordingoutput). Windows and X11 send frames straight to the encoder. Wayland passes frames through a bounded pipe.
- Pausing closes the active video and audio streams. Resume reopens the selected source. Stop joins the recorded sections using [AVFoundation passthrough](https://developer.apple.com/documentation/avfoundation/avassetexportpresetpassthrough) or FFmpeg stream copy. Keep enough free space for both the sections and the combined file. An uninterrupted recording needs only its original file.
- The app stages temporary media in the app cache under `work`. It removes uncommitted files older than seven days on launch. Draft source files move to `projects` under the app’s local data directory. Removing an uploaded link and removing a local project are independent operations.
- The server address and per-origin session cookies live in `server.json` in the app configuration directory. On macOS this is `~/Library/Application Support/app.stillcut.desktop/`. Unix directories are private to the account and the settings file uses mode 0600. Treat that file as a credential. Disconnect devices from Settings before sharing or moving a user profile.
- Remote connections require HTTPS. The native API client rejects redirects and keeps session cookies separate by origin. Uploads read the selected file in 128 KiB chunks. The app sends its share title and media bytes. The local path stays on your device.

## Develop and package

Use Node.js 22.12 or later, a current stable Rust toolchain, and the [Tauri host prerequisites](https://v2.tauri.app/start/prerequisites/). Mac builds need Swift, Clang and the macOS 26 SDK or newer. CI uses Xcode 26.3 and targets macOS 15. Windows builds need MSVC and WebView2. Debian-based Linux builds also need `pkg-config libclang-dev libxcb1-dev libxrandr-dev libdbus-1-dev libpipewire-0.3-dev libwayland-dev` for XCap.

Run `npm ci` in the project root. For development, start `npm run dev:web` and then run `npm run desktop` in a second terminal. The desktop client reads the Vite UI from `http://127.0.0.1:5135` and connects to the configured Stillcut server separately.

For a release, build on each target operating system from the project root.

```sh
npm run build:web
npm run package
```

Set `STILLCUT_DESKTOP_ORIGIN` before packaging to change the default server for fresh installations. Output goes to `desktop/target/release/bundle/`. Follow the Tauri guides for [macOS signing and notarization](https://v2.tauri.app/distribute/sign/macos/) and [Windows signing](https://v2.tauri.app/distribute/sign/windows/) when distributing to others.

To include a Windows or Linux encoder in the installer, follow [Tauri’s sidecar naming convention](https://v2.tauri.app/develop/sidecar/). Place your build at `desktop/bin/ffmpeg-<target-triple>`, adding `.exe` on Windows. Run `npm run package -- --config with-encoder.json` after building the web UI. Review [FFmpeg’s distribution terms](https://ffmpeg.org/legal.html) for the build you include.

## Verification

Run the following from the project root with FFmpeg and ffprobe available. For macOS, set `MACOSX_DEPLOYMENT_TARGET=15.0` in the build environment.

```sh
cargo test --manifest-path desktop/Cargo.toml --locked -- --test-threads=1
cargo clippy --manifest-path desktop/Cargo.toml --locked --all-targets -- -D warnings
node desktop/tests/bridge.mjs
npm run build:web
node desktop/tests/app.mjs
```

Both integration tests use a debug-only runner, a fresh identifier, a private webview and a temporary loopback server. Local Mac tests run in the background without creating a tray icon, registering shortcuts, reading the system clipboard or opening the camera or microphone.

The Mac recorder test uses a single animated panel owned by the test process. It passes only that panel’s filter to ScreenCaptureKit. It checks the countdown, the writer’s start signal, pause and resume, stopping from the menu action, the first preview pixels and a real split and undo. The separate bridge test checks H.264 frames and seeks in WebKit. Neither test grants screen access. On a physical Mac, also check Apple’s picker, the visible menu bar and a stop initiated from Control Center.

For focused Windows system audio coverage, run `cargo test --manifest-path desktop/Cargo.toml --locked capture::loopback -- --test-threads=1`. The timing, endpoint change, queue and pipe checks use synthetic data on macOS, Windows and Linux. When FFmpeg is installed, the pipe check encodes and decodes synthetic audio tones with a generated video, verifying timing and the end of the stream with and without a simulated microphone. Windows also checks a synthetic endpoint format structure. These checks do not open audio hardware.

The bridge check exercises binary IPC, private file paths, video byte ranges, decoding and authenticated uploads with synthetic media. The app check runs a copy of the bundled `web/dist` frontend. It switches recorder modes, changes the resolution and frame rate, opens the sample through the library, seeks on the timeline, splits a clip, tests undo and redo, renames the project and clicks **Done**. It checks the original file and empty shared library, then reloads the frontend to verify recorder preferences, reopen the edited project from IndexedDB and check appearance and server settings. Neither check needs a running Stillcut server.

For the rendering integration test, set `STILLCUT_RENDER_FIXTURE` to a temporary JavaScript path, run `node tests/engine-bridge.mjs`, then rerun the bridge test with the same environment. Set `STILLCUT_RENDER_VIDEO` to an optional synthetic MP4 in the system temporary directory for long-file tests.

Before distributing a build, check real permissions, hotkeys, display scaling, tray behavior and recording on that operating system. Verify that a paused interval is absent from both audio and video. Test window and area capture with a harmless sample and inspect the saved file before enabling auto-upload.
