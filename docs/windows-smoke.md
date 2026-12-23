# Windows x64 release smoke test

Run [Windows installer smoke test](../.github/workflows/windows-smoke.yml) after publishing a stable release. The workflow uses one disposable GitHub-hosted Windows Server 2025 x64 VM with a ten-minute timeout. It requires read access to repository contents and no repository secrets.

## Run from GitHub

1. Make sure the release in this repository has an existing tag such as `v1.0.0` and contains `Stillcut-windows-x64.exe`, `Stillcut-windows-x64.zip` and `SHA256SUMS`. Review the release before running its installer.
2. Open **Actions → Windows installer smoke test → Run workflow**. Choose the **default branch** to use the current harness. Enter the **published tag** in the tag field. Drafts and prereleases are rejected.
3. Open the **Install, open, update and remove Stillcut** job. Success requires both app launches and the final data-retention check. The workflow does not publish artifacts, edit the release or trigger any other release job.

The equivalent [GitHub CLI command](https://cli.github.com/manual/gh_workflow_run) from a checkout uses the default branch and the explicit version tag.

```sh
gh workflow run windows-smoke.yml --field tag=v1.0.0
```

## What it checks

- The [PowerShell harness](../.github/scripts/windows-smoke.ps1) refuses local and self-hosted execution. It also refuses existing Stillcut files, registration, a Start menu shortcut or a running instance in the test profile.
- Both downloads must match exactly one entry each in the release checksum file. The installer must identify itself as Stillcut Setup for x64 and match the requested version. The harness hashes all eight portable files directly from the ZIP without extracting it.
- The shipped installer runs silently with `/S`. The app must have a matching x64 executable and product version, all eight payload hashes, the per-user registry entry, shortcut and uninstaller.
- The installed app must display a visible main window with **Welcome to Stillcut** and an enabled **Get started** control. Windows UI Automation reads only this app’s window. A WebView2 child must belong to the app. The harness does not click through setup, grant permissions, record media, take screenshots or attach a debugger.
- The fixture asks the verified Stillcut UI thread to quit and requires a successful exit. It leaves unrelated processes alone. It adds harmless marker files to the app folder, local projects and roaming profile.
- A second installation of the same version uses `/P /UPDATE /R`. It must preserve the markers, replace the managed files correctly and relaunch into the same usable setup view. Silent uninstall must remove every managed file, shortcut and registry entry while preserving all markers.

If the hosted image lacks the [Microsoft WebView2 Runtime](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution), the harness verifies Microsoft’s signature on the official Evergreen bootstrapper before installing it on that VM. The GitHub token is scoped to the download step. The installer and app inherit only selected Windows environment settings and an isolated WebView2 profile.

## Limits

The test exercises the same-version installer path. Use the [manual Windows checklist](windows-installer.md) for a real previous-version upgrade, a non-administrator account, ARM64 devices, interactive setup and recording. The runner account can have elevated privileges. Checksums compare downloads to the selected release and cannot establish the publisher’s identity independently. Use the [signed desktop feed checks](updates.md) for updater verification.
