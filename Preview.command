#!/bin/sh
# A Finder shortcut for a local, already-built preview. Nothing is installed.
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
umask 077
url='http://127.0.0.1:4123'
app="$PWD/release/Stillcut.app"
if [ ! -d "$app" ]; then app="$PWD/desktop/target/release/bundle/macos/Stillcut.app"; fi
ours=
preview=
cleanup() {
  if [ -n "$ours" ]; then
    kill "$ours" 2>/dev/null || true
    wait "$ours" || true
  fi
  if [ -n "$preview" ]; then
    /bin/rm -rf -- "$preview"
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
  # Optional local artwork belongs only on loopback. Keep the distributable
  # build clean and copy neither stale HTML nor anything outside the catalog.
  local_root="$PWD/.data/preview-release/web"
  if [ -d "$local_root" ] && [ ! -L "$local_root" ] && [ ! -L "$PWD/.data" ] && [ ! -L "$PWD/.data/preview-release" ]; then
    preview="$(mktemp -d "${TMPDIR:-/tmp}/stillcut-preview.XXXXXX")"
    /usr/bin/ditto --noextattr --norsrc web/dist "$preview/web"
    for folder in local-wallpapers browsers; do
      source_dir="$local_root/$folder"
      if [ ! -d "$source_dir" ] || [ -L "$source_dir" ] || [ ! -f "$source_dir/catalog.json" ] || [ -L "$source_dir/catalog.json" ]; then continue; fi
      mkdir -p "$preview/web/$folder"
      for asset in "$source_dir"/*.jpg "$source_dir"/*.png "$source_dir"/catalog.json; do
        if [ -f "$asset" ] && [ ! -L "$asset" ]; then
          cp "$asset" "$preview/web/$folder/"
        fi
      done
    done
    export STILLCUT_WEB="$preview/web"
  fi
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
