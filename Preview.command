#!/bin/sh
# A Finder shortcut for a local, already-built preview. Nothing is installed.
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
umask 077
url='http://127.0.0.1:4123'
app="$PWD/release/Stillcut.app"
if [ ! -d "$app" ]; then app="$PWD/release/previews/Stillcut.app"; fi
ours=
cleanup() {
  if [ -n "$ours" ]; then
    kill "$ours" 2>/dev/null || true
    wait "$ours" || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
ready() {
  curl --noproxy '*' -fs --max-time 2 "$url/api/config" | grep -q '"product":"Stillcut"'
}
if ! ready; then
  if [ ! -x target/release/stillcut ] || [ ! -f web/dist/index.html ]; then
    echo "Build the local website with npm run build first. See README.md."
    exit 1
  fi
  export STILLCUT_BIND='127.0.0.1:4123' STILLCUT_ORIGIN="$url"
  export STILLCUT_WEB=web/dist STILLCUT_DOWNLOADS=release
  target/release/stillcut serve &
  ours=$!
  n=0
  until ready; do
    if ! kill -0 "$ours" 2>/dev/null || [ "$n" -gt 99 ]; then
      echo "Stillcut could not start on $url. Check port 4123 and your FFmpeg installation."
      exit 1
    fi
    n=$((n + 1))
    sleep .1
  done
fi
echo "Website     $url/"
echo "Editor      $url/app?demo"
if [ -d "$app" ]; then
  /usr/bin/codesign --verify --strict --deep "$app"
  echo "Desktop     $app"
fi
if [ "${STILLCUT_PREVIEW_CHECK:-}" = 1 ]; then exit 0; fi
/usr/bin/open "$url/"
if [ -d "$app" ]; then /usr/bin/open "$app"; fi
if [ -n "$ours" ]; then
  echo "Keep this window open for the local server. Press Control-C here to stop it."
  wait "$ours"
  ours=
fi
