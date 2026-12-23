# Set up desktop screen recording

Stillcut uses a local FFmpeg installation for screen video on Windows and Linux. Screenshots, camera-only recording and the macOS screen recorder work independently. The [web recorder](capture.md) uses the browser's own media features.

1. Open **Record → Recording options → Screen recorder setup**. The first attempt to record also opens setup if the local encoder is missing or incompatible.
2. If Stillcut found FFmpeg, check the displayed path and choose **Check again**. On Windows, **Download and use** can set up a private copy if a compatible encoder is missing. To use a separate installation, choose **Choose FFmpeg**.
3. When you see **Ready to record**, choose **Done**. Press **Record screen** when you're ready to begin. Completing setup never starts a recording.

## Windows

### Download through Stillcut

The x64 and ARM64 apps offer a matching native build of **FFmpeg 8.1.3**. The setup panel shows the architecture, download size and space needed while unpacking. The link opens [BtbN’s GitHub release](https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/tag/autobuild-2026-11-30-12-45). Both third-party archives include the GNU GPL version 3 license. FFmpeg lists [BtbN among its Windows build providers](https://ffmpeg.org/download.html#build-windows).

| Windows app | Download | Space during setup | Installed copy |
| --- | ---: | ---: | ---: |
| x64 | 198 MB | 366 MB | 168 MB |
| ARM64 | 138 MB | 235 MB | 97 MB |

Choose **Download and use** to authorize downloading, verifying and testing the program. Stillcut contacts GitHub directly for the fixed build. An existing private copy is verified and reused if available. The program runs under your Windows account. It checks its capabilities without opening your screen or devices. No administrator access, package manager or change to PATH is needed.

**Cancel download** stops setup before the final save. Leaving the setup panel during the download also cancels it. If the download or verification fails, the current selection stays in place. Choose **Retry download** or use one of the manual options below.

Stillcut checks the archive length and SHA-256 before opening the ZIP. It extracts only the exact `bin\ffmpeg.exe` entry for the selected build and checks that executable’s size and SHA-256 separately. The temporary ZIP is removed and the private copy lives under `%LOCALAPPDATA%\app.stillcut.desktop\encoders`. Stillcut does not bundle FFmpeg, install it system-wide or silently update it.

To reclaim disk space, choose **Forget selection → Use automatic detection**, quit Stillcut and remove only the version folder shown in the previous selection. If a private copy has changed unexpectedly, remove that copy before trying the download again. An explicit `STILLCUT_FFMPEG` override takes precedence and disables setup changes.

### Install with WinGet

On an x64 PC, expand **Install with WinGet**, choose **Copy install command** and run the following in Windows Terminal. Review the package source, publisher and prompts before continuing.

```powershell
winget install --id Gyan.FFmpeg.Essentials --exact --source winget --scope user
```

This selects the [WinGet catalog](https://learn.microsoft.com/en-us/windows/package-manager/winget/install) and requests a per-user installation. The package is a [third-party build by Gyan](https://www.gyan.dev/ffmpeg/builds/). WinGet checks the download against the package manifest's installer hash. Keep the default checks enabled. Stillcut never runs the WinGet command.

- **Windows on Arm** can run the x64 build under [Windows 11 x64 emulation](https://learn.microsoft.com/en-us/windows/arm/apps-on-arm-x86-emulation). A compatible native ARM64 build can reduce CPU overhead. Windows 10 on Arm needs an alternative compatible build.
- If WinGet is unavailable, or the package does not match your architecture or installation scope, use **Other FFmpeg builds** to open the [FFmpeg download page](https://ffmpeg.org/download.html#build-windows). Get a trusted build for your machine and verify the distributor's published checksums before extracting it. Choose the extracted `bin\ffmpeg.exe`.
- After installation, choose **Check again**. Stillcut also checks the standard WinGet link folders. If a changed PATH has not reached the running app, choose the executable directly or quit Stillcut from the tray and reopen it.

Windows needs FFmpeg 7.0 or later, `libx264` and [gdigrab](https://ffmpeg.org/ffmpeg-devices.html#gdigrab). Stillcut selects windows by handle, supported by [FFmpeg 7.0](https://ffmpeg.org/doxygen/7.0/gdigrab_8c_source.html). Use a build with AAC and PCM support for system sound and DirectShow for microphone recording. The native [WASAPI loopback](https://learn.microsoft.com/en-us/windows/win32/coreaudio/loopback-recording) records the default Windows output without an extra loopback driver. See [desktop audio settings](desktop.md#windows-and-linux-recording) before recording a call or sharing notifications.

## Linux

Use your distribution's package manager. On [Debian](https://packages.debian.org/stable/ffmpeg) and [Ubuntu](https://ubuntu.com/server/docs/how-to/software/package-management/), review and run the following in your terminal if the repository provides a compatible build.

```sh
sudo apt install ffmpeg
```

Choose **Check again**. If your package lacks H.264 encoding, check your distribution's multimedia packages or use a trusted [alternative build](https://ffmpeg.org/download.html#build-linux). Choose the executable named `ffmpeg`. Stillcut needs FFmpeg 5.1 or later for its variable frame timing options, `libx264`, and the input for your session.

| Session | Required input                                            | Recording support                                |
| ------- | --------------------------------------------------------- | ------------------------------------------------ |
| X11     | [x11grab](https://ffmpeg.org/ffmpeg-devices.html#x11grab) | Screen, area or window                           |
| Wayland | `rawvideo`                                                | Screen or area through the system sharing portal |

For sound, use a build with [PulseAudio input](https://ffmpeg.org/ffmpeg-devices.html#pulse) and AAC. The session also needs an available audio source. If a local file records successfully but playback fails, check your WebKitGTK and GStreamer playback plugins.

## Choose an installed file

**Choose FFmpeg** opens the native file chooser. Check the resolved path in the app before clicking **Test and use**. Testing executes the chosen file under your account, so only select a program from a source you trust. The check confirms recording features. It cannot certify the publisher or the safety of an arbitrary file. **Cancel** leaves your current selection intact. A failed check also leaves the previous selection unchanged.

After a successful check Stillcut saves the local path and a SHA-256 fingerprint in `recording/ffmpeg.json` under its app configuration directory. It verifies the fingerprint on first use and again when file metadata changes. If you upgrade the chosen executable, select the updated file again to approve it. To stop using a selection, choose **Forget selection → Use automatic detection**. This removes Stillcut's saved selection and leaves the executable alone.

The app checks these locations in order.

1. The absolute executable path in `STILLCUT_FFMPEG`, if set. Remove or change the variable and restart to change an override.
2. The file you approved in setup. If this file goes missing or changes unexpectedly, setup asks you to resolve it before recording.
3. A sibling `ffmpeg.exe` or `ffmpeg` in the Stillcut application folder.
4. Absolute directories in the app's PATH, then Windows WinGet link folders.

Keep the application and encoder in folders you trust. Normal discovery checks those trusted locations without a download. **Check again** or the first screen recording request runs FFmpeg with [read-only capability queries](https://ffmpeg.org/ffmpeg.html#Generic-options) for version, formats, encoders and filters. These commands do not open a display, microphone, camera, media file or network service. The check verifies the input, H.264 encoder, MP4 output, pause and resume support, and required scale and crop or padding filters. Device permissions, available audio sources and capture performance still depend on the machine. A successful check is reused until the executable changes or the app restarts.

## Maintaining the Windows pins

Review the fixed archives and their SHA-256 values against the [Microsoft WinGet manifest](https://github.com/microsoft/winget-pkgs/blob/master/manifests/b/BtbN/FFmpeg/GPL/8/1/8.1.3-20261130/BtbN.FFmpeg.GPL.8.1.installer.yaml). Keep archive and executable sizes, digests, member names and release URL together in [the native package module](../desktop/src/encoder/package.rs). Keep the [Windows smoke fixture](windows-smoke.md) in sync.

The portable Rust tests use synthetic ZIPs. For an offline check of actual assets on macOS, Linux or Windows, set `STILLCUT_TEST_FFMPEG_ARCHIVES` to a directory containing the reviewed `win64.zip` and `winarm64.zip`. Run `cargo test --manifest-path desktop/Cargo.toml encoder::package::tests::offline_windows_archives -- --ignored`. It authenticates and decompresses both to a discard sink without executing a Windows program.
