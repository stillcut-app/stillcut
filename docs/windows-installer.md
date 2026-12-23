# Stillcut for Windows

## Install or run portable

Check **Settings → System → About → System type** and choose the matching download. The installers support Windows 10 and 11. Use a standard user account. These local builds are unsigned. Compare the SHA-256 digest with a copy of `SHA256SUMS` from a trusted source before running a download.

| PC | Install for this user | Portable folder |
| --- | --- | --- |
| Intel or AMD, 64-bit | `Stillcut-windows-x64.exe` | `Stillcut-windows-x64.zip` |
| Windows on ARM64 | `Stillcut-windows-arm64.exe` | `Stillcut-windows-arm64.zip` |

Finish any recording and choose **Quit Stillcut** from the tray before upgrading. Run the matching installer, then open Stillcut from Start. Setup uses `%LOCALAPPDATA%\Programs\Stillcut`, adds a Start menu shortcut and registers an entry under **Settings → Apps → Installed apps**. It requires no administrator privileges. The installer refuses a different processor architecture or a conflicting unmanaged copy in the destination.

For portable use, extract the entire ZIP into its own folder, then open `Stillcut.exe`. Keep `WebView2Loader.dll` next to it. The portable and installed apps use the same local account data, including projects, preferences and device pairing.

Both downloads include the Microsoft WebView2 **loader**, its license and notices, and Stillcut's notices. Obtain the [Evergreen WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) from Microsoft if your device lacks it. For screen recording, open [Screen recorder setup](encoder.md#windows). Use **Download and use** to fetch and verify a private copy of FFmpeg, or check an existing installation of version 7 or later. Choose a trusted build with libx264, AAC, DirectShow and gdigrab. [System audio](desktop.md#windows-and-linux-recording) can use the built-in Windows playback mix without a separate driver. The installer works offline and never installs dependencies silently.

Setup checks the [Microsoft runtime registry entries](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution#detect-if-a-webview2-runtime-is-already-installed) for the current account and the machine before writing any app files. If the runtime is missing, choose whether to open Microsoft’s website, install the Evergreen Runtime and run Setup again. For an offline device, transfer the matching Evergreen Standalone Installer first. A silent install exits with code 3 when the runtime is missing and opens no browser.

## Upgrade and remove

Running a newer installer replaces the managed files in place. Setup stages the files before swapping them and attempts to restore the previous files if replacement fails. It never force-quits Stillcut. If files are locked, finish the active capture and exit the app before retrying.

Uninstall through **Installed apps** or run `%LOCALAPPDATA%\Programs\Stillcut\Uninstall.exe`. Removal targets only package files, the uninstaller, its registry entry and the shortcut it created. Setup leaves extra files, separately installed FFmpeg, preferences, local projects, recordings and cloud copies alone. Disconnect the device in Stillcut settings before handing the Windows profile to someone else. To remove a portable copy, first move any personal files out of its folder, then delete the extracted app files.

### Automation

Use the uppercase switches supported by the [Tauri updater](https://v2.tauri.app/plugin/updater/) and [NSIS](https://nsis.sourceforge.io/Docs/Chapter3.html). They control a local installer. They do not configure a feed or authenticate an update.

| Switch | Behavior |
| --- | --- |
| No switches | Interactive installer with an option to open Stillcut. |
| `/P` | Show progress and skip the welcome and finish pages. Setup still reports failures and can ask you to retry if the running app has files open. |
| `/S` | Silent install. Also supported by the generated uninstaller. |
| `/UPDATE` | Wait up to ten seconds for the previous app to exit. Preserve a shortcut the user removed. From a portable copy, install into the standard user folder and leave the portable copy unchanged. |
| `/R` | Open Stillcut after a successful install. |
| `/NS` | Skip creating a new Start shortcut. |
| `/ARGS` | End of installer flags. Additional app arguments are intentionally ignored. |

For example, a user can apply a downloaded update with PowerShell. The parent process can examine the installer's exit code. A successful install returns zero.

```powershell
$setup = Start-Process -FilePath '.\Stillcut-windows-x64.exe' -ArgumentList '/P', '/UPDATE' -Wait -PassThru
$setup.ExitCode
```

Use [Tauri's NSIS updater parameters](https://github.com/tauri-apps/plugins-workspace/blob/v2/plugins/updater/src/updater.rs) with the matching installer executable for each architecture. Sign and verify updater artifacts separately before enabling automatic update delivery. A portable ZIP contains an ordinary application executable.

## Package on macOS or Linux

Follow the [target build instructions](testing.md#package) first. Use Node.js 22.12 or later, the repository's npm dependencies, `zip`, `unzip`, and Unicode [NSIS 3.13](https://nsis.sourceforge.io/) with its standard headers, stubs and plugins. The tests use [7-Zip](https://www.7-zip.org/). On macOS, the Homebrew formulae are [makensis](https://formulae.brew.sh/formula/makensis) and [sevenzip](https://formulae.brew.sh/formula/sevenzip). You can set `MAKENSIS_BIN` and `SEVEN_ZIP_BIN` to absolute executable paths.

An alternative for Apple silicon packaging hosts is to extract the checksum-pinned Homebrew bottle under a temporary directory. These SHA-256 values come from the [official formula metadata](https://formulae.brew.sh/api/formula/makensis.json) for version 3.13. The short-lived pull token is public and anonymous. The compiler runs locally without a global install.

```sh
set -eu
case "$(sw_vers -productVersion | cut -d. -f1)" in
  15) digest=02605964f5fb05003331867c10cf89dbfa0bf4eeeca7ee397787a4d8084837ac ;;
  26|27) digest=e7c507dc02c50a630db44948fc68ff4dea7c2bae64592d96d134952c2624ddc1 ;;
  *) echo 'Use makensis from the system package manager on this host.' >&2; exit 1 ;;
esac
tools_dir=$(mktemp -d)
trap 'rm -rf "$tools_dir"' EXIT
token=$(curl -q -fsS 'https://ghcr.io/token?scope=repository:homebrew/core/makensis:pull&service=ghcr.io' | node -p "JSON.parse(require('node:fs').readFileSync(0,'utf8')).token")
curl -q -fsSL --proto '=https' --proto-redir '=https' -H "Authorization: Bearer $token" \
  "https://ghcr.io/v2/homebrew/core/makensis/blobs/sha256:$digest" -o "$tools_dir/bottle.tgz"
unset token
echo "$digest  $tools_dir/bottle.tgz" | shasum -c -a 256
tar -xzf "$tools_dir/bottle.tgz" -C "$tools_dir"
export MAKENSIS_BIN="$tools_dir/makensis/3.13/bin/makensis"
npm run release -- --windows --windows-arm
node tests/windows-installer.mjs release
```

The [release script](../scripts/release.mjs) validates the application and Microsoft loader against the target architecture, checks the loader digest, and packs the same directory into a ZIP and an [NSIS installer](../scripts/windows.nsi). Both installers have a 32-bit Unicode bootstrap that checks the native machine before installing the x64 or ARM64 app. NSIS uses its zlib compression module.

The [archive test](../tests/windows-installer.mjs) reads both installers with 7-Zip, checks PE headers, verifies that setup and removal request the caller's existing privileges, and compares each payload file with the matching ZIP by SHA-256. To check a single architecture, use `node tests/windows-installer.mjs release arm64` or `node tests/windows-installer.mjs release x64`. It never executes a Windows program.

Before distribution use clean, non-administrator Windows accounts on both architectures. Test an interactive install, open from Start, create a sample project, and quit from the tray. Check a passive upgrade, a silent upgrade, and removal through Installed apps. Confirm the shortcut and registration disappear while the project, preferences and a harmless extra file survive. Reinstall and confirm that the sample reopens. Also try a mismatched installer, locked executable and existing portable files in the target directory. Each must fail without replacing those files.
