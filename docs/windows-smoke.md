# Windows x64 and ARM64 release smoke tests

Run [Windows installer smoke test](../.github/workflows/windows-smoke.yml) manually for a stable release or a published prerelease. It starts two disposable [GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners). Each job has a ten-minute timeout and runs independently. The workflow requires only `contents: read` and no repository secrets.

| Target | Hosted runner | Required assets alongside `SHA256SUMS` |
| --- | --- | --- |
| x64 | `windows-2025` | `Stillcut-windows-x64.exe` and `Stillcut-windows-x64.zip` |
| ARM64 | `windows-11-arm` | `Stillcut-windows-arm64.exe` and `Stillcut-windows-arm64.zip` |

## Run from GitHub

1. Review the release in this repository. Use its exact `vX.Y.Z` tag and confirm all five assets are present. For QA before promotion, publish it as a **prerelease** in the public repository with the same final tag. Anyone can download those assets. The workflow rejects drafts because [GitHub restricts draft visibility](https://docs.github.com/en/rest/releases/releases#list-releases).
2. Open **Actions → Windows installer smoke test → Run workflow**. Choose the **default branch** to use the current harness. Enter the tag and select **Require a published prerelease** only for prerelease QA. The release type must match the selection.
3. Check that **both** architecture jobs pass and log the same `SHA256SUMS` digest. Read each job summary for native capture coverage. A green job can include explicitly skipped tests. Promotion to a stable release is manual. Keep the tested assets unchanged or rerun the tests. The workflow never publishes or edits releases.

Alternatively, run one [GitHub CLI command](https://cli.github.com/manual/gh_workflow_run) from a checkout.

```sh
# Stable release
gh workflow run windows-smoke.yml --field tag=v1.0.0

# Public prerelease with the final version tag
gh workflow run windows-smoke.yml --field tag=v1.0.0 --field prerelease=true

# Test a new prerelease starting with a stable installation
gh workflow run windows-smoke.yml --field tag=v1.0.1 --field prerelease=true --field upgrade_from=v1.0.0

# Retry only one architecture after a runner issue
gh workflow run windows-smoke.yml --field tag=v1.0.0 --field prerelease=true --field architecture=arm64
```

## What it checks

- The [PowerShell harness](../.github/scripts/windows-smoke.ps1) refuses local and self-hosted execution. It also refuses existing Stillcut files, registration, a Start menu shortcut or a running instance in the test profile.
- For each requested tag the job downloads the matching EXE, portable ZIP and checksum file. It checks release asset sizes, GitHub digests when available and exactly one matching checksum per package. The harness hashes all eight portable files directly from the ZIP without extracting it.
- The installer must identify the target architecture and version. Both installers use an x86 NSIS bootstrap. The [PE headers](https://learn.microsoft.com/en-us/windows/win32/debug/pe-format#machine-types) of `Stillcut.exe` and `WebView2Loader.dll` must match the target in both the ZIP and the installation. [IsWow64Process2](https://learn.microsoft.com/en-us/windows/win32/api/wow64apiset/nf-wow64apiset-iswow64process2) checks the host architecture and confirms both app launches run natively.
- The shipped installer runs silently with `/S`. The app must have a matching product version, all eight payload hashes, the per-user registry entry, shortcut and uninstaller.
- The first launch and the installer’s automatic restart must each show a visible main window with **Welcome to Stillcut** and an enabled **Get started** control. Windows UI Automation reads only this app’s window. A WebView2 child must belong to the app. Neither launch advances past setup.
- The fixture asks the verified Stillcut UI thread to quit and requires a successful exit. It leaves unrelated processes alone. It adds harmless marker files to the app folder, local projects and roaming profile.
- A second installation uses `/P /UPDATE /R`. It must preserve the markers, replace the managed files correctly and relaunch into the same usable setup view. Silent uninstall must remove every managed file, shortcut and registry entry while preserving all markers.

If the hosted image lacks the [Microsoft WebView2 Runtime](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution), the harness verifies Microsoft’s signature on the official Evergreen bootstrapper before installing it on that VM. Checkout disables credential persistence. Only the download step sets `GH_TOKEN`. The installer and app inherit selected Windows environment settings and an isolated WebView2 profile.

## Synthetic capture coverage

The Windows app must first start and present its onboarding controls through Windows UI Automation. A runner that cannot launch WebView2 fails that check before the separate capture phase. On a clean runner with no runtime, setup must initially stop with exit code 3 and leave the installation path and registry untouched. The test also repeats uninstall after changing the Start menu shortcut to point at a fixture file and checks that the replacement survives byte for byte.

After reinstall, the [capture harness](../.github/scripts/windows-capture.ps1) reports three results per architecture.

| Summary row | A pass verifies |
| --- | --- |
| Software reference | An in-memory chart crops to a 480×320 PNG with the expected quadrant colors. With FFmpeg available, twelve synthetic frames also survive an H.264 encode and decode. |
| Native rendering and screenshot | The installed app captures a 480×320 region or a selected 480×320 window. The summary identifies the path exercised. The saved project PNG must have the expected dimensions and all four quadrant colors. |
| Native recording | The saved MP4 contains a single H.264 stream. At least ten frames decode, at least 80% match the chart and both color states appear in multiple frames. |

The [Windows fixture](../.github/scripts/windows-surface.cs) uses a fresh GitHub-hosted VM for each architecture. A [Windows job](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) confines the app and its encoder. Captured frames stay in the guest. The fixture refuses to run on a developer machine or a self-hosted runner.

- **x64** uses the guest’s standard display because WebView2 can return [invalid window handle](https://github.com/MicrosoftEdge/WebView2Feedback/issues/2005) on an alternate desktop. The fixture draws a full-screen chart and checks display identity, ownership and focus before sending input. It verifies the painted setup button, dismisses onboarding and presses Ctrl+Shift+2. A drag and Enter save the region. Ctrl+Shift+6 starts and stops the recording.
- **ARM64** uses Windows UI Automation to capture a named window. x64 uses this path too if the initial chart cannot take focus before the app launches. The fixture closes the first chart, checks the interactive desktop again and creates a uniquely named window. It verifies the selected title in Stillcut before invoking **Capture window** or **Record window**. On 1.0.1 and later it reopens the controls, pauses, changes the chart color once and verifies that the window minimizes again on resume. It reopens the controls to stop. Both colors must survive in the saved recording. The 1.0.0 check changes the chart without pausing. A named-window run leaves global shortcuts for a separate interactive test.

If a locked, headless or unsuitable runner cannot establish the guest display, the summary marks both native tests **Skipped**. The baseline lifecycle and software checks still run. Once the installed app starts in isolation, a missing or incorrect capture fails the job. Rerun skipped cases on a suitable hosted runner or cover them on dedicated QA hardware.

Both video checks use native static FFmpeg 8.1.3 and FFprobe from a fixed release archive. The harness fetches it anonymously and checks its SHA-256 against the [Microsoft WinGet manifest](https://github.com/microsoft/winget-pkgs/blob/master/manifests/b/BtbN/FFmpeg/GPL/8/1/8.1.3-20261130/BtbN.FFmpeg.GPL.8.1.installer.yaml) before extracting the two executables to runner temporary storage. An unavailable download or missing `gdigrab` or `libx264` skips video. A digest or architecture mismatch fails the job. When refreshing the archive, update both hashes and the exact archive paths together. The release packages remain unchanged.

## Testing an upgrade

Set `upgrade_from` to a lower, published stable tag from this repository. The harness verifies both sets of files before running either installer. It launches the older app and places test data in its profile. It then installs the selected release using the same flags as the in-app updater, checks every installed file against that release’s ZIP, verifies that the application restarted and checks its data. A later fresh installation also tests setup without a previous version. Omit `upgrade_from` for a same-version reinstall.

### Testing the live feed

After promotion, select `live_update` with an earlier `upgrade_from` and the current stable `tag`. Leave `prerelease` off. This mode is limited to the public Stillcut repository. Both Windows jobs start the earlier installer on a clean runner, complete onboarding and open Settings. They check for an update, verify the version on the confirmation screen and choose **Install and restart**. The job waits for the updater to relaunch the app on its own. It checks the new files against the target portable ZIP, confirms that onboarding stayed complete and runs the same capture and uninstall checks.

```sh
gh workflow run windows-smoke.yml --ref main -f tag=v1.0.3 -f upgrade_from=v1.0.1 -f live_update=true
```

Use the current latest tag when repeating this check. A changed feed, mismatched confirmation or missing restart fails the test.

## Limits

Use the [manual Windows checklist](windows-installer.md) for interactive setup and recording on physical hardware. The hosted runner account can have elevated privileges, so verify a standard user account separately. Checksums compare downloads to the selected release and cannot establish the publisher’s identity independently. Use the [signed desktop feed checks](updates.md) for independent package verification.
