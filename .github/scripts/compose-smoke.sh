#!/bin/bash
# Test Compose on a clean, disposable runner without publishing an installation.
set -euo pipefail
test "$RUNNER_ENVIRONMENT" = github-hosted
test "$GITHUB_EVENT_NAME" = workflow_dispatch
test "$RUNNER_OS" = Linux
test ! -e .env
umask 077
dir=$(mktemp -d)
# A separate project name and loopback port keep all test storage isolated.
name="stillcut-fixture-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
cat > "$dir/.env" <<'ENV'
STILLCUT_DOMAIN=stillcut.test
STILLCUT_OPERATOR=Example
STILLCUT_CONTACT=reports@example.org
ENV
echo "STILLCUT_UPLOAD_KEY=$(openssl rand -hex 32)" >> "$dir/.env"
awk '{ print } NR == 1 {print "    tls internal"}' Caddyfile > "$dir/Caddyfile"
cat > "$dir/override.yml" <<YAML
services:
  proxy:
    ports: !override
      - "127.0.0.1::443"
    volumes:
      - "$dir/Caddyfile:/etc/caddy/Caddyfile:ro"
YAML
compose() {
  docker compose -p "$name" --env-file "$dir/.env" -f compose.yaml -f "$dir/override.yml" "$@"
}
clean() {
  result=$?
  trap - EXIT
  if [[ "$result" != 0 ]]; then
    compose ps
    compose logs --tail 22 app proxy
  fi
  compose down --volumes --remove-orphans
  exit "$result"
}
trap clean EXIT
compose config --quiet
compose up -d --wait --build
port=$(compose port proxy 443 | sed 's/^127\.0\.0\.1://')
[[ "$port" =~ ^[0-9]+$ ]]
compose cp proxy:/data/caddy/pki/authorities/local/root.crt "$dir/ca.crt"
request() {
  curl -sS --noproxy '*' --cacert "$dir/ca.crt" --connect-to "::127.0.0.1:$port" --max-time 30 "$@"
}
web=https://web.stillcut.test
site=https://stillcut.test
test "$(request -f "$site/healthz")" = ok
request -f "$site/" > "$dir/site"
grep -q '<h1' "$dir/site"
request -f "$web/app" > "$dir/app"
grep -q '/assets/' "$dir/app"
test "$(request -o /dev/null -w '%{redirect_url}' "$site/app?demo")" = "$web/app?demo"
auth() {
  request -f --cookie-jar "$dir/cookie" --cookie "$dir/cookie" -H 'x-stillcut: 1' "$@"
}
sed -n 's/^STILLCUT_UPLOAD_KEY=//p' "$dir/.env" |
  jq -Rc '{accessKey:.,device:"Isolated Compose test"}' |
  auth -H 'content-type: application/json' --data-binary @- "$web/api/library" > "$dir/library"
device=$(jq -er '.devices[]|select(.current)|.id' "$dir/library")
upload() {
  auth -H "x-stillcut-device: $device" -H "content-type: $1" --data-binary "@$2" "$web/api/uploads?kind=$3&ttl=3600" | jq -er .id
}
photo=$(upload image/png web/public/mark.png image)
video=$(upload video/mp4 web/public/examples/valley.mp4 video)
echo "Uploaded one screenshot and one recording to disposable Compose volumes"
# Recreate services in place, keeping volumes. Rebuild the port mapping.
compose up -d --wait --force-recreate
port=$(compose port proxy 443 | sed 's/^127\.0\.0\.1://')
[[ "$port" =~ ^[0-9]+$ ]]
for id in "$photo" "$video"; do
  request -f -A Discordbot "$site/s/$id" > "$dir/page"
  grep -q 'property="og:image"' "$dir/page"
  if [[ "$id" == "$video" ]]; then
    grep -q 'property="og:video:secure_url"' "$dir/page"
    test "$(request -r 0-127 -o "$dir/chunk" -w '%{response_code}' "$site/m/$id/clip.mp4")" = 206
    test "$(wc -c < "$dir/chunk")" = 128
  else
    request -f "$site/m/$id/shot.png" -o "$dir/photo"
    file "$dir/photo" | grep -q 'PNG image data'
  fi
  auth -X DELETE -H "x-stillcut-device: $device" "$web/api/uploads/$id"
  test "$(request -o /dev/null -w '%{response_code}' "$site/s/$id")" = 404
done
echo 'Verified TLS, split origins, upload, download, metadata, restart persistence and revocation'
