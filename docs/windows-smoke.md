# Windows x64 and ARM64 release smoke tests

Run [Windows installer smoke test](../.github/workflows/windows-smoke.yml) manually for a stable release or a published prerelease. It starts two disposable [GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners). Each job has a ten-minute timeout and runs independently. The workflow requires only `contents: read` and no repository secrets.

| Target | Hosted runner | Required assets alongside `SHA256SUMS` |
| --- | --- | --- |
| x64 | `windows-2025` | `Stillcut-windows-x64.exe` and `Stillcut-windows-x64.zip` |
| ARM64 | `windows-11-arm` | `Stillcut-windows-arm64.exe` and `Stillcut-windows-arm64.zip` |

## Run from GitHub

1. Review the release in this repository. Use its exact `vX.Y.Z` tag and confirm all five assets are present. For QA before promotion, publish it as a **prerelease** in the public repository with the same final tag. Anyone can download those assets. The workflow rejects drafts because [GitHub restricts draft visibility](https://docs.github.com/en/rest/releases/releases#list-releases).
2. Open **Actions → Windows installer smoke test → Run workflow**. Choose the **default branch** to use the current harness. Enter the tag and select **Require a published prerelease** only for prerelease QA. The release type must match the selection.
3. Check that **both** architecture jobs pass and log the same `SHA256SUMS` digest. Promotion to a stable release is manual. Keep the tested assets unchanged or rerun the tests. The workflow never publishes or edits releases.

Alternatively, run one [GitHub CLI command](https://cli.github.com/manual/gh_workflow_run) from a checkout.

```sh
# Stable release
gh workflow run windows-smoke.yml --field tag=v1.0.0

# Public prerelease with the final version tag
gh workflow run windows-smoke.yml --field tag=v1.0.0 --field prerelease=true
```

## What it checks

- The [PowerShell harness](../.github/scripts/windows-smoke.ps1) refuses local and self-hosted execution. It also refuses existing Stillcut files, registration, a Start menu shortcut or a running instance in the test profile.
- Each job downloads only its two packages and the checksum file. It checks release asset sizes, GitHub digests when available and exactly one matching checksum per package. The harness hashes all eight portable files directly from the ZIP without extracting it.
- The installer must identify the target architecture and version. Both installers use an x86 NSIS bootstrap. The [PE headers](https://learn.microsoft.com/en-us/windows/win32/debug/pe-format#machine-types) of `Stillcut.exe` and `WebView2Loader.dll` must match the target in both the ZIP and the installation. [IsWow64Process2](https://learn.microsoft.com/en-us/windows/win32/api/wow64apiset/nf-wow64apiset-iswow64process2) checks the host architecture and confirms both app launches run natively.
- The shipped installer runs silently with `/S`. The app must have a matching product version, all eight payload hashes, the per-user registry entry, shortcut and uninstaller.
- The installed app must display a visible main window with **Welcome to Stillcut** and an enabled **Get started** control. Windows UI Automation reads only this app’s window. A WebView2 child must belong to the app. The harness does not click through setup, grant permissions, record media, take screenshots or attach a debugger.
- The fixture asks the verified Stillcut UI thread to quit and requires a successful exit. It leaves unrelated processes alone. It adds harmless marker files to the app folder, local projects and roaming profile.
- A second installation of the same version uses `/P /UPDATE /R`. It must preserve the markers, replace the managed files correctly and relaunch into the same usable setup view. Silent uninstall must remove every managed file, shortcut and registry entry while preserving all markers.

If the hosted image lacks the [Microsoft WebView2 Runtime](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution), the harness verifies Microsoft’s signature on the official Evergreen bootstrapper before installing it on that VM. Checkout disables credential persistence. Only the download step sets `GH_TOKEN`. The installer and app inherit selected Windows environment settings and an isolated WebView2 profile.

## Limits

The test exercises the same-version installer path. Use the [manual Windows checklist](windows-installer.md) for upgrades from an older version, interactive setup and recording on physical hardware. The hosted runner account can have elevated privileges, so verify a standard user account separately. Checksums compare downloads to the selected release and cannot establish the publisher’s identity independently. Use the [signed desktop feed checks](updates.md) for updater verification.
