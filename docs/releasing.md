# Releasing Stillcut

For official [signed updates](updates.md), include both `Stillcut-update.json` and the compatibility feed `latest.json` together with their detached signatures. Verify the feeds before promotion so installations from before the organization transfer can upgrade.

Use the **Release** workflow on GitHub.com for standalone downloads. A run defaults to **stage**. Staging creates a review artifact and leaves GitHub Releases untouched. Publishing takes a separate manual run. Neither step needs a repository secret. For a release that will reach the in-app updater, follow the [signed release process](updates.md) before publishing. The workflow never holds a private signing key.

## Prepare the tag

1. Review the release commit and its dependencies. Use a protected default branch and [tag rules](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository) so only trusted maintainers can create or change release tags. Staging executes the tagged build scripts.
2. Set the same version in `package.json`, `package-lock.json` (both root entries), `server/Cargo.toml`, `desktop/Cargo.toml`, `desktop/tauri.conf.json`, `extension/manifest.json`, `web/src/version.ts` and `tools/mcp/server.mjs`. Refresh both Cargo lockfiles after changing crate versions. The release test checks that the packaged website points to the same tag.
3. Check that [CI](../.github/workflows/ci.yml) passed for that commit. CI runs on pushes and pull requests with read-only repository access. It checks the web app, Rust server, API and a browser workflow, compiles the desktop app on Windows and Linux, and lints and tests the desktop bridge on macOS.
4. Create and push a release tag such as `v1.0.0` on that commit. The workflow only accepts an existing `vX.Y.Z` tag, including the leading `v`.

## Stage and review

In **Actions → Release → Run workflow**, select the **default branch** for the workflow definition. Select **stage**, enter the existing tag, and leave **Stage run ID** empty. The workflow resolves the tag once and checks out the same commit on each builder.

Open the successful run’s summary. Record the numeric run ID and source commit. [Download the review artifact](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts) named `Stillcut-<tag>-<commit>` within 14 days. The summary includes the SHA-256 digest of the complete artifact ZIP. Intermediate build files expire after one day.

Extract the artifact into an empty directory. From that directory verify all downloads with `shasum -a 256 -c SHA256SUMS` on macOS or `sha256sum -c SHA256SUMS` on Linux.

| Downloads | Expected contents |
| --- | --- |
| macOS | Apple silicon and Intel disk images for macOS 15+ |
| Windows | x64 and ARM64 per-user installers and portable ZIPs with matching WebView2 loaders, licenses and notices |
| Linux | x64 and ARM64 Debian packages |
| Servers | Linux amd64 and arm64 static binaries with web assets, plus a Mac arm64 server ZIP |
| Sources | Source, extension and self-hosted ZIPs |

The [packager](../scripts/release.mjs) and [release test](../tests/release.mjs) check archive contents, binary architectures, checksums, disk images and local server playback. They do not open the desktop app. Before publishing, run the [manual checks](testing.md) on the supported hardware. Verify first launch, capture permissions, a screenshot, audio recording, editing, export, private storage and a real share link on your own test deployment. Review the [desktop prerequisites](desktop.md) for WebView2 and FFmpeg.

**Signing matters.** This standalone workflow uses ad hoc signing for Mac downloads. The [signed updater process](updates.md#mac-app-identity) uses a persistent app identity. Neither process includes Apple notarization. Windows executables are unsigned. The operating system may block downloaded apps. If you need Developer ID notarization or Windows code signing, prepare a signed release separately and verify it after signing. The publish operation uploads the staged bytes exactly as reviewed.

## Publish a reviewed bundle

Run **Release** again on the default branch. Select **publish**, use the **same tag**, and supply the numeric run ID from the successful staging summary. Use the ID from `/actions/runs/<id>`, which differs from the run number and artifact ID.

Only the publish job requests `contents: write`. It downloads the [artifact from the specified run](https://github.com/actions/download-artifact), checks the workflow, tag, source commit, expected files and checksums, and confirms the tag still points to the verified object. It runs no project or archive code. It uses [`gh release create --verify-tag`](https://cli.github.com/manual/gh_release_create) to publish the fourteen downloads and checksum file. It leaves the **Latest** designation unchanged.

An existing release or draft for that tag stops publication. Inspect any draft left by an interrupted upload manually. The workflow never deletes or replaces assets. If an artifact expired or its source changed, stage again and review the new run before publishing.

Run the macOS and Linux package checks on standalone releases too. They verify the disk images, installed apps and Linux packages. If the release also includes updater files, the checks require the matching Mac updater archives and compare their executables to the installed apps.

For signed updater releases, publish as a prerelease first. Run the [Windows checks](windows-smoke.md) and [macOS and Linux checks](../.github/workflows/package-smoke.yml) against the tag with the prerelease option enabled. Each workflow tests both x64 and ARM64. Inspect all six results and compare the release digests with the local manifest before promoting the release to Latest. Repeat the checks against a stable tag with the prerelease option disabled.

If GitHub cancels a queued Apple silicon job for lack of capacity, the package workflow can retry just that architecture on the [hosted Xcode 27 image](https://github.com/actions/runner-images). Use the same tag and prerelease setting. This runs the same package and launch checks. Keep the results for the other three targets from the full run.

```sh
gh workflow run package-smoke.yml --field tag=v1.0.0 --field prerelease=true --field apple_silicon_retry=true
```

## Maintain the builders

The [workflow](../.github/workflows/release.yml) targets [GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners). Ensure the repository can use both ARM64 Linux and Intel macOS runners. If a hosted runner or SDK is retired, update the pinned environment and stage a test release before distributing it.

- Use Node 24, Rust 1.100.1, the committed lockfiles and full commit hashes for GitHub Actions. Update the [action pins](https://docs.github.com/en/actions/reference/security/secure-use) and their version comments together.
- The [Intel](https://github.com/actions/runner-images/blob/main/images/macos/macos-15-Readme.md) and [Apple silicon](https://github.com/actions/runner-images/blob/main/images/macos/macos-15-arm64-Readme.md) runners select Xcode 26.3 with a macOS 15.0 deployment target. The Swift dependencies reference Metal declarations from the macOS 26 SDK behind runtime availability checks. Keep the Intel Swift compatibility archive checks when changing Xcode. Apple silicon also runs the final packager.
- Both Linux architectures build natively in the pinned [Rust Debian 12 image](https://hub.docker.com/_/rust). This keeps the GTK desktop binaries compatible with Debian 12. The servers use musl. Update the multi-architecture image digest with the Rust toolchain.
- Windows release builds use the [Rust GNU LLVM targets](https://doc.rust-lang.org/rustc/platform-support/windows-gnullvm.html) and the checksum-verified [LLVM-MinGW UCRT toolchain](https://github.com/mstorsjo/llvm-mingw/releases/tag/20261215). Windows CI also checks MSVC. When updating WebView2, review both loader hashes in the packager and the matching files under `desktop/licenses/`.
- The packaging Mac installs [NSIS](https://formulae.brew.sh/formula/makensis) and [7-Zip](https://formulae.brew.sh/formula/sevenzip). The [installer test](../tests/windows-installer.mjs) verifies each Windows installer’s payload against the matching portable ZIP without launching it. See [Windows installer checks](windows-installer.md) for a manual installation test.
