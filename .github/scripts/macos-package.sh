#!/bin/bash
# Exercise the exact packaged app on a fresh machine of the right architecture.
set -euo pipefail
test "$RUNNER_ENVIRONMENT" = github-hosted
test "$RUNNER_OS" = macOS
test "$GITHUB_EVENT_NAME" = workflow_dispatch
case "$CPU" in
  x64) arch=x86_64 ;;
  arm64) arch=arm64 ;;
  *) exit 2 ;;
esac
test "$(uname -m)" = "$arch"
image="Stillcut-mac-$CPU.dmg"
archive="Stillcut-mac-$CPU.app.tar.gz"
work=$(mktemp -d "$RUNNER_TEMP/stillcut-verify.XXXXXX")
mkdir -p "$work/disk" "$work/update"
hdiutil verify -quiet "$image"
hdiutil attach -nobrowse -readonly -quiet -mountpoint "$work/disk" "$image"
trap 'hdiutil detach -quiet "$work/disk"' EXIT
ditto "$work/disk/Stillcut.app" "$work/Stillcut.app"
test -L "$work/disk/Applications"
bundles=("$work/Stillcut.app")
exe=Contents/MacOS/stillcut-desktop
if [ -f "$archive" ]; then
  tar -xzf "$archive" -C "$work/update"
  bundles+=("$work/update/Stillcut.app")
  cmp "$work/Stillcut.app/$exe" "$work/update/Stillcut.app/$exe"
fi
for bundle in "${bundles[@]}"; do
  codesign --verify --deep --strict --verbose=2 "$bundle"
  # Older updater releases predate the persistent certificate. Standalone
  # builds have no updater archive and can still use ad hoc signatures.
  if [[ -f "$archive" && ! "$RELEASE_TAG" =~ ^v1\.0\.[0-3]$ ]]; then
    (cd "$GITHUB_WORKSPACE" && node --input-type=module - "$bundle" <<'JS'
import { verifyMacIdentity } from './scripts/mac-signing.mjs'
verifyMacIdentity(process.argv[2])
console.log('Verified the pinned Mac app identity.')
JS
    )
  fi
  # Older Apple lipo treats every argument after -verify_arch as a CPU.
  lipo "$bundle/$exe" -verify_arch "$arch"
  test "$(plutil -extract CFBundleShortVersionString raw "$bundle/Contents/Info.plist")" = "${RELEASE_TAG#v}"
done
# The welcome screen only. No UI automation, privacy prompts or device access.
"$work/Stillcut.app/$exe" >"$work/launch.log" 2>&1 &
app=$!
sleep 8
kill -0 "$app" || { tail -30 "$work/launch.log"; exit 1; }
pid="$app" swift -e '
import AppKit
guard let raw = ProcessInfo.processInfo.environment["pid"], let pid = Int32(raw),
      let app = NSRunningApplication(processIdentifier: pid), app.isFinishedLaunching,
      app.bundleIdentifier == "app.stillcut.desktop", app.terminate() else { exit(1) }
'
for i in {1..15}; do
  if ! kill -0 "$app" 2>/dev/null; then
    wait "$app" || { tail -30 "$work/launch.log"; exit 1; }
    echo "Verified launch and exit on $arch"
    exit 0
  fi
  sleep 1
done
echo "App did not quit after launch"
exit 1
