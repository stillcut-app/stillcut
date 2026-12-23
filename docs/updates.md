# Desktop updates and server release notes

## Check for a desktop update

1. Open **Settings** and choose **What’s new** or **Update available** at the bottom.
2. Choose **Check now** to check GitHub Releases. **Check for updates automatically** is optional and starts off. It checks shortly after launch and on a 12-hour cycle while Stillcut is visible and idle. Closing the app stops checks. Changing the setting does not install anything.
3. If there is a newer stable build, choose **Review update**. Save your changes, finish recording and close any area selection. Choose **Install and restart** to download that version, or **Cancel** to keep your current version.
4. Stillcut checks the release again before downloading. If it changed, review the new version first. The installer verifies the downloaded package before replacing the app. Your operating system may ask for approval.

Automatic checks download metadata only. They send a request to GitHub with Stillcut’s version and do not send your captures, projects or sharing-server credentials. A failure to reach GitHub does not stop local capture or editing. If installation fails, reopen Stillcut if needed, save your work and try a fresh check. You can also install a trusted standalone download.

| Platform | Installation behavior |
| --- | --- |
| macOS 15+ | Move **Stillcut.app** into Applications before checking. Eject the disk image. The updater replaces the application bundle and requests a restart. |
| Windows | The app closes as the [per-user installer](windows-installer.md) starts. Successful installation relaunches Stillcut. Starting the update from a portable folder installs a managed copy and leaves the portable folder in place. |
| Linux | In-app installation requires the Stillcut Debian package. The installer uses `dpkg` and may request administrator approval. If dependencies are missing, install the matching standalone package with your normal package manager. |

The updater supports x64 and ARM64 release builds. Development builds cannot install updates. A check or download does not reserve the recorder. Installation takes an exclusive capture lock, so a recording that began during the transfer must finish before you retry. The browser app and the self-hosted server follow the [server deployment process](self-hosting.md).

## Maintain a signed desktop feed

Use the [standalone release workflow](releasing.md) for ordinary downloads. It has no private key and leaves the GitHub **Latest** designation unchanged. For an in-app release, prepare the signed artifacts locally **before** publishing the release for that tag. Use a reviewed checkout, a trusted build machine and a fresh staging directory. Never pass signing material to a pull request or a remote build.

### Protect the signing key

Existing installations trust the public key embedded at build time. Keep the corresponding private key outside the checkout, staging tree, server data volume and release assets. Store an encrypted offline backup, keep its passphrase separately and test restoring it in a private environment before shipping. Keep the old signing key available for clients that still trust it. Losing it prevents those installations from accepting updates signed only with a new key. See the [Tauri updater key guidance](https://v2.tauri.app/plugin/updater/).

For a **new distribution only**, generate a separate key once with the [Tauri signer](https://v2.tauri.app/reference/cli/). Use a new destination and choose a passphrase when prompted.

```sh
umask 077
mkdir -p "$HOME/.config/stillcut-release"
./node_modules/.bin/tauri signer generate --write-keys "$HOME/.config/stillcut-release/updater.key"
```

Copy only the public key into `desktop/updater.pub` and `plugins.updater.pubkey` in `desktop/tauri.conf.json`. Set the public repository in [updates.rs](../desktop/src/updates.rs), the corresponding endpoint in [tauri.conf.json](../desktop/tauri.conf.json) and the project links in [catalog.ts](../web/src/site/catalog.ts) before building clients. Keep `requireSignedVersion` enabled. Replacing the public key in source cannot change what existing clients trust.

### Mac app identity

The Mac app signature helps macOS [recognize the installed app](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements). The updater signature verifies each download independently. For Mac updater packages from 1.0.4 onward, the [packager](../scripts/mac-signing.mjs) requires a persistent, code-signing-only certificate and a matching private key. The current distribution uses a self-signed leaf certificate. It provides no Apple Developer ID or notarization. Windows builds lack Authenticode signatures.

Keep the Mac certificate and key together in an owner-only directory outside the checkout and all build outputs. Back them up securely and separately from the updater key. Do not install a self-signed certificate as a trusted root. Use [rcodesign](https://gregoryszorc.com/docs/apple-codesign/stable/apple_codesign_getting_started.html) on the trusted packaging Mac. Set `RCODESIGN_BIN` to its absolute path if needed.

For a **new distribution only**, choose a new app identifier, then create the identity once with OpenSSL 3. The commands below create a new directory and record its public fingerprint in the fork. Never regenerate it during a build.

```sh
set -eu
umask 077
export STILLCUT_MAC_IDENTITY_DIR="$HOME/.config/stillcut-release/macos"
mkdir -m 700 "$STILLCUT_MAC_IDENTITY_DIR"
openssl req -new -x509 -newkey rsa:3072 -nodes -days 3652 -sha256 \
  -keyout "$STILLCUT_MAC_IDENTITY_DIR/signing.key" \
  -out "$STILLCUT_MAC_IDENTITY_DIR/signing.crt" \
  -subj '/CN=Local macOS release signing' \
  -addext 'basicConstraints=critical,CA:FALSE' \
  -addext 'keyUsage=critical,digitalSignature' \
  -addext 'extendedKeyUsage=critical,codeSigning'
openssl x509 -in "$STILLCUT_MAC_IDENTITY_DIR/signing.crt" -outform DER | shasum -a 256 | awk '{print $1}' > desktop/mac-release.sha256
```

Only commit `desktop/mac-release.sha256`. The private key above is unencrypted on disk. Protect the packaging account and use an encrypted volume. The packager pins both the app identifier and leaf certificate in the designated requirement and checks the result with Apple’s `codesign`. The release test checks both extracted updater bundles. Changing the certificate or moving from ad hoc builds can require [fresh approval](desktop.md#macos-permissions). For public Developer ID distribution, follow [Apple’s signing process](https://developer.apple.com/documentation/xcode/creating-distribution-signed-code-for-the-mac/) and finish notarization before assembling and signing the downloads.

### Build and verify

Follow the [platform build instructions](testing.md) for both architectures on Mac, Windows and Linux. Align the application, website, extension, lockfiles and package versions with an existing stable `vX.Y.Z` tag. The updater uses `X.Y.Z` inside the manifest. Prepare a clean `release/` directory and review the [packager](../scripts/release.mjs).

Set `STILLCUT_MAC_IDENTITY_DIR` to the existing protected Mac signing directory. A standalone build can still use ad hoc signing for local development. If you package the same reviewed build in stages, keep `SOURCE_DATE_EPOCH` at the original signing time in Unix seconds for each pass. The packager rejects future dates and dates before the certificate was issued.

On the trusted Apple silicon packaging Mac, provide `TAURI_SIGNING_PRIVATE_KEY_PATH` as an absolute local path. Supply `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` through your private signing environment. Do not put its value in shell history or a project file. The packaging script signs noninteractively.

```sh
export TAURI_SIGNING_PRIVATE_KEY_PATH="$HOME/.config/stillcut-release/updater.key"
npm run release:mac -- --linux --intel --windows --windows-arm --deb --deb-arm --sign-updates
unset TAURI_SIGNING_PRIVATE_KEY_PATH TAURI_SIGNING_PRIVATE_KEY_PASSWORD
```

The [signer](../scripts/updates.mjs) creates a detached `.sig` for each of the six updater packages. It writes `Stillcut-update.json` with `version`, `pub_date` and a `platforms` map of exact download URLs and signatures. It also signs the complete manifest as `Stillcut-update.json.sig`. Keep the bytes unchanged after signing.

Versions 1.0.0 and 1.0.1 expect the original repository address for both the feed and the downloads. For official Stillcut releases, the signer also writes `latest.json` and `latest.json.sig` for those clients. Both manifests use the same release version, date, packages and package signatures. Only the repository prefix differs. Keep the [GitHub transfer redirect](https://docs.github.com/en/repositories/creating-and-managing-repositories/transferring-a-repository) active by leaving the original repository name unused. New installations contact the organization directly. Forks should set their own repository and verification key.

| Platform entries | Update files |
| --- | --- |
| `darwin-aarch64`, `darwin-x86_64` | `Stillcut-mac-arm64.app.tar.gz`, `Stillcut-mac-x64.app.tar.gz` |
| `windows-aarch64`, `windows-x86_64` | `Stillcut-windows-arm64.exe`, `Stillcut-windows-x64.exe` |
| `linux-aarch64`, `linux-x86_64` | `Stillcut-linux-arm64.deb`, `Stillcut-linux-x64.deb` |

Run the following checks from the repository root with dependencies already cached. The Rust test needs the **absolute** path to the release directory. Without `STILLCUT_VERIFY_RELEASE` it skips the file checks.

```sh
(cd release && shasum -a 256 -c SHA256SUMS)
STILLCUT_VERIFY_TREE=1 npm run test:release
node tests/windows-installer.mjs release
STILLCUT_VERIFY_RELEASE="$PWD/release" MACOSX_DEPLOYMENT_TARGET=15.0 \
  cargo test --offline --locked --manifest-path desktop/Cargo.toml \
  updates::tests::signed_release_files -- --exact --test-threads=1
```

The offline Rust test verifies the manifest, target URLs, package signatures and signed version against the bundled public key. It performs no installation or update request. The client limits the manifest to 128 KiB, its signature to 4 KiB and each downloaded package to 180 MiB. Check the actual installer and relaunch on test machines for each supported platform.

### Publish the feed

Create a draft [GitHub release](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository) for the verified tag. Attach the reviewed files listed in `SHA256SUMS` and the checksum file itself. Confirm that all six packages, their matching signatures and each signed manifest pair are present. Publish the stable release and mark it **Latest** only after review. Use a new version if a published package needs replacement.

The app reads `/releases/latest/download/Stillcut-update.json` and its sibling `.sig` from the configured public GitHub repository. Each package must be available at `/releases/download/vX.Y.Z/<filename>`. Until the first signed release is public and marked **Latest**, checks may report an unavailable release. The self-hosted sharing server cannot redirect the updater or supply executable packages.

### Verify the live update feed

After marking the signed version as **Latest**, check out the matching release tag and run this one network test. It downloads the manifest and all six packages from GitHub with the desktop client's redirect policy. It checks the version, target URLs and signatures without launching or installing anything. Ordinary test runs skip this download.

```sh
MACOSX_DEPLOYMENT_TARGET=15.0 cargo test --locked --manifest-path desktop/Cargo.toml \
  updates::tests::published_feed -- --ignored --exact --nocapture
```

## Publish a changelog for one server

The public `/changelog` page and Settings show operator entries under **From this server** alongside Stillcut’s own release notes. The read-only endpoint is `GET /api/changelog`. These notes do not select an update or trigger a download.

Save a complete list as `notes.json`. Entries are displayed in file order.

```json
[
  {
    "version": "1.0.0",
    "date": "2026-12-23",
    "title": "New capture tools",
    "changes": ["You can now add click indicators before sharing a recording."]
  }
]
```

Review the current list, then replace it with a validated file using the same data directory and environment as the running server.

```sh
docker compose exec -T app stillcut changelog
docker compose exec -T app stillcut changelog - < notes.json
```

A native installation uses `./stillcut changelog` to print the list and `./stillcut changelog notes.json` to replace it. Pass `-` to read standard input. An empty array clears the operator entries. The command validates before replacing the previous list and needs no server restart.

Use at most 40 entries and 64 KiB of JSON. Versions or labels accept up to 32 ASCII letters, numbers, periods, underscores and hyphens. Use a valid `YYYY-MM-DD` date, a plain-text title up to 96 characters and 1–16 plain-text changes of up to 360 characters each. Keep personal details and private operational information out of public notes.
