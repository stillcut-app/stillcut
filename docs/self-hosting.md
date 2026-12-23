# Hosting Stillcut

## Choose the addresses

One Rust process serves the website, dashboard, API and media. Docker Compose separates the public website and dashboard by default. For `STILLCUT_DOMAIN=shots.example.org` these are the two addresses.

| Address | What visitors see |
| --- | --- |
| `https://shots.example.org` | Website, downloads, policies and public `/s/{id}` previews and `/m/{id}/…` media |
| `https://web.shots.example.org` | Dashboard at `/app`, settings, editor and private cloud projects |

Point both DNS names at the same server using A records and, when reachable over IPv6, AAAA records. Open TCP 80 and 443 to Caddy. UDP 443 enables HTTP/3. Keep the application port private. Use complete origins without path prefixes. Public links need reachable HTTPS with a trusted certificate. Chat providers can fetch a pasted link before anyone opens it.

- **One host** — Set `STILLCUT_WEB_ORIGIN=` explicitly in Compose and configure only the public DNS record. Leaving the variable absent selects the dashboard subdomain through [Compose interpolation](https://docs.docker.com/reference/compose-file/interpolation/).
- **Custom dashboard** — Set `STILLCUT_WEB_ORIGIN=https://studio.example.org` and configure DNS for that name alongside the public host.
- **Standalone Rust** — The default is one host. Set `STILLCUT_WEB_ORIGIN` to a second HTTPS origin to split them. The default development address is `http://127.0.0.1:4123`. HTTP requires loopback.

In split mode a request to the public `/app` or `/app/…` redirects to the dashboard. Its root opens `/app`. Both redirects preserve the query string. Policy and help pages use the public host. The server provides both origins via `/api/config`. Each browser calls its own origin’s API. Use the exact dashboard origin for [extension imports](extension.md), since the handoff rejects redirects.

**Upgrading an existing host?** Keep `STILLCUT_WEB_ORIGIN=` for the first upgrade. Cookies and local editor storage stay on the original origin. Before moving the dashboard, back up local projects, link a second device and confirm that device can see your private projects and shared links. Use the second device to pair the new dashboard. A DNS change does not transfer browser data.

## Docker Compose with Caddy

1. Extract the self-hosted archive on the server. Keep the `release/` folder in place.
2. Copy `.env.example` to `.env` and restrict it with `chmod 600 .env`. Set `STILLCUT_DOMAIN` to the bare public hostname and choose the dashboard address above. Enter the public operator name, contact email and optional location. Generate a private upload key with `openssl rand -hex 32` and store it as `STILLCUT_UPLOAD_KEY`. Exclude `.env` and rendered Compose configurations from logs and support bundles.
3. Review the copy in `web/src/site/Policy.tsx` and set your operator details. Decide who reviews reports, how requests are handled, where providers process data, what logs are kept and how long backups last. Adapt the policy and notices to those practices with appropriate legal advice.
4. With Docker Compose installed, run

```sh
docker compose config --quiet
docker compose up -d --build
docker compose ps
docker compose logs --tail=80 app proxy
```

5. Visit the dashboard, open **Settings → Server** and enter the upload key when prompted. Pair other devices under **Settings → Devices**. Save a harmless test recording to the cloud, open it on a paired device, then publish a link and test it from a different network.
6. Monitor free space and CPU during transcodes. The app runs as UID 65532 with a read-only root filesystem and a writable media volume at `/data`. Allow room for temporary copies, thumbnails, the database and backups.

The upload key controls **new library creation**. It cannot restore an existing library. Rotating it leaves existing device sessions active until revoked or expired. A pairing code grants another device access to all cloud originals, edits and shared items in the library. Keep another device linked before clearing your only session.

Caddy is the only service with public ports. By default the app uses an [internal Docker network](https://docs.docker.com/reference/compose-file/networks/) and Caddy has separate Internet access for certificate management. For remote storage or hosted processing, set `STILLCUT_APP_NETWORK=egress` in `.env` and run `docker compose up -d`. This allows outbound connections from the app. It does not publish an application port. Keep unrelated containers off these networks.

## Native Linux archives

The Linux server packages include a statically linked Rust binary, browser app, browser extension and documentation. Choose `amd64` for x86-64 or `arm64` for AArch64. They do not install a system service or include FFmpeg. Use the server distribution’s maintained FFmpeg, ffprobe and Caddy packages. Check that the FFmpeg build has the libx264 and AAC encoders.

Run the following as a dedicated, unprivileged user in a directory you control. Keep the data directory separate from the extracted version.

```sh
case "$(uname -m)" in
  x86_64) arch=amd64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) echo 'Build the server from source for this architecture.' >&2; exit 1 ;;
esac
tar -xzf "Stillcut-server-linux-$arch.tar.gz"
cd "stillcut-linux-$arch"
umask 077
export STILLCUT_DATA="$HOME/.local/share/stillcut"
./stillcut
```

This runs the loopback server. Open `http://127.0.0.1:4123/healthz` from the same machine. For service use, terminate the test process and set the variables in the next section. Use an absolute `STILLCUT_DATA` directory and a working directory containing `web/dist`. Keep the upload key in a private environment file for your service manager.

For Caddy on the same host, change `app:4123` in the supplied [Caddyfile](../Caddyfile) to `127.0.0.1:4123` and give Caddy the bare `STILLCUT_DOMAIN`. For split mode supply the same `STILLCUT_WEB_ORIGIN` to Caddy and Rust. Leave it empty for one host. Caddy expands the [address variables before parsing](https://caddyserver.com/docs/caddyfile/concepts). Give the proxy only these two values.

## Existing reverse proxy or native process

Use the release server or `target/release/stillcut` plus `web/dist`. Keep a private writable data directory. Set environment variables in the process supervisor. The executable reads process environment variables. Only Docker Compose reads `.env` automatically.

```sh
export STILLCUT_ORIGIN=https://shots.example.org
# Optional second host
# export STILLCUT_WEB_ORIGIN=https://web.shots.example.org
export STILLCUT_BIND=127.0.0.1:4123
export STILLCUT_DATA=/srv/stillcut/data
export STILLCUT_WEB=/srv/stillcut/web/dist
export STILLCUT_DOWNLOADS=/srv/stillcut/release
# Set STILLCUT_UPLOAD_KEY and operator details in the supervisor.
./stillcut
```

Forward both configured names to the same loopback listener. Preserve the requested `Host`, `Origin` and byte ranges. Replace incoming `X-Real-IP` with the verified remote address before setting `STILLCUT_TRUST_PROXY=1`. Leave it off when requests can reach the app directly. Do not cache link pages, private projects, session responses, deletions or errors. Public media must revalidate so links can be revoked.

Allow raw bodies up to `STILLCUT_UPLOAD_MB` on both `POST /api/uploads` and `POST /api/projects`. Allow up to 2 MiB for project edits and clip requests. Set upstream timeouts to cover uploads, conversion and optional transcription. The server allows up to 30 minutes for receiving a media body and 850 seconds for a transcription job. Serve `/api/*` on each host without a cross-origin redirect.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `STILLCUT_BIND` | `127.0.0.1:4123` | Private listen address |
| `STILLCUT_ORIGIN` | Loopback URL with the bind port | Canonical website and public preview origin |
| `STILLCUT_WEB_ORIGIN` | Same as origin in Rust, dashboard subdomain in Compose | Dashboard and editor origin |
| `STILLCUT_DOMAIN` | Required in Compose | Public hostname used by Compose and Caddy |
| `STILLCUT_APP_NETWORK` | `private` | Compose network for the app. Choose `egress` for remote dependencies. |
| `STILLCUT_OPERATOR` | Generic operator label | Public name on policy pages |
| `STILLCUT_CONTACT` | Empty | Public support and privacy email |
| `STILLCUT_LOCATION` | Empty | Optional operator location |
| `STILLCUT_DATA` | `.data` | Private SQLite, media and temporary files |
| `STILLCUT_WEB` | `web/dist` | Built web files |
| `STILLCUT_DOWNLOADS` | `release` | Public release allowlist directory |
| `STILLCUT_UPLOAD_KEY` | Empty outside Compose | 12–256 bytes if set. Empty allows open library creation. |
| `STILLCUT_UPLOAD_MB` | 512 | Per-upload and normalized media limit in MiB |
| `STILLCUT_LIBRARY_MB` | 2048 | Library quota in MiB, including previews, originals and edits. Maximum 500 projects and live links combined. |
| `STILLCUT_STORAGE_MB` | 16384 | Global media and project quota in MiB |
| `STILLCUT_MAX_SECONDS` | 1800 | Maximum video duration, 5 to 14400 seconds |
| `STILLCUT_WORKERS` | 1 | Concurrent processing slots. Start with one on small hosts. |
| `STILLCUT_TRUST_PROXY` | 0 | Use a trusted proxy’s overwritten `X-Real-IP` header |
| `STILLCUT_FFMPEG`, `STILLCUT_FFPROBE` | Names on PATH | Paths to media executables |
| `STILLCUT_DESKTOP_ORIGIN` | Loopback URL | Optional build-time initial server for the desktop app |

## Optional private R2 or S3 storage

With the storage variables empty, files stay in the local data volume. For object storage, use a dedicated **private** bucket and grant the app object read, write and delete access to that bucket only. For R2 choose [Object Read & Write scoped to the bucket](https://developers.cloudflare.com/r2/api/tokens/). Keep public access disabled. Configure these values together in the server environment.

```dotenv
STILLCUT_APP_NETWORK=egress
STILLCUT_R2_ACCOUNT_ID=<32 hexadecimal characters>
STILLCUT_S3_BUCKET=stillcut-media
STILLCUT_S3_REGION=auto
STILLCUT_S3_ACCESS_KEY_ID=<bucket access key ID>
STILLCUT_S3_SECRET_ACCESS_KEY=<bucket secret>
```

For another S3-compatible service, replace the account ID with `STILLCUT_S3_ENDPOINT=https://storage.example.org` and set the service’s region. The endpoint must support path-style addressing, signed PUT, GET, HEAD and DELETE requests and byte ranges. Use the actual storage origin without a bucket, path or credentials. Both browsers and the server need to reach it directly.

Add a [bucket CORS rule](https://developers.cloudflare.com/r2/buckets/cors/) for each origin that can initiate a browser upload. For a dashboard-only workflow keep just the dashboard address. For a single-host deployment keep just the public address. This R2 example permits uploads from both the dashboard and the public sample editor.

```json
[
  {
    "AllowedOrigins": ["https://web.shots.example.org", "https://shots.example.org"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["Content-Type"]
  }
]
```

Apply the settings with `docker compose up -d`. Check the dashboard’s `/api/config` for `storage.direct` set to `true` and the expected endpoint. Try both a private cloud save and a published image. If the browser PUT fails, check CORS, the endpoint, the machine clocks and the bucket key permissions.

The browser obtains a 15-minute [signed PUT URL](https://developers.cloudflare.com/r2/api/s3/presigned-urls/) for a fixed-size staging object from `POST /api/storage/tickets`. It uploads without Stillcut cookies, then claims the ticket at `POST /api/projects` or `POST /api/uploads`. Treat signed URLs as private. The server reads and validates the staged file, processes it and writes the final objects. Public viewers fetch through Stillcut so revocation and expiry still apply. The [API guide](api.md) covers clients that send media directly to the Rust server.

Existing local objects remain local. The database records which backend owns each stored object. Changing the endpoint or bucket, or disabling storage, makes earlier bucket objects unavailable until their matching backend returns. Back up the volume and bucket together. The server still needs local working space and bandwidth.

Deleting a share, project or library through the app immediately revokes access through Stillcut. A background worker groups deletions for 250 milliseconds and removes up to 128 due objects per batch from the matching bucket. A separate one-minute sweep picks up expirations, command-line removals and pending work after a restart. If the bucket is unavailable, the worker backs off for a minute. Storage usage can take longer to fall for large libraries or during an outage.

## Optional transcription and clip suggestions

Both server providers default to `off`. Their endpoints require a device session. On a network server set `STILLCUT_UPLOAD_KEY` before enabling either provider. Check **Settings → Integrations** after applying changes. A disabled endpoint returns 503. Review the data flow with users before turning on a hosted service.

| Action | Setting | Data processed on request |
| --- | --- | --- |
| Transcribe a cloud video | `STILLCUT_TRANSCRIBE=whisper` or `openai` | Audio mixed from all tracks of the original, including trimmed or muted sections |
| Suggest clips | `STILLCUT_EDIT_PROVIDER=ollama` or `openai` | Numbered transcript lines and the user’s editing instruction. The server maps line numbers back to times. |

### Local transcription

Prepare a trusted [whisper.cpp](https://github.com/ggml-org/whisper.cpp) `whisper-cli` for the Linux container’s architecture with its ggml libraries linked in, plus a compatible model. Place both in a dedicated directory as `whisper-cli` and `model.bin`. Give UID 65532 directory search and file read permissions and make the CLI executable. Use the host’s absolute directory path in `.env`.

```dotenv
STILLCUT_TRANSCRIBE=whisper
STILLCUT_WHISPER_DIR=/srv/stillcut/whisper
```

Compose mounts that directory read-only at `/opt/whisper`. For different names set `STILLCUT_WHISPER_BIN` and `STILLCUT_WHISPER_MODEL` to the corresponding **container** paths. A standalone Rust process uses paths on its own host and looks for `whisper-cli` on PATH by default. The model path is required. No outbound network access is needed for local transcription.

### Local suggestions

The optional [Ollama container](https://docs.ollama.com/docker) uses the [app’s network namespace](https://docs.docker.com/reference/compose-file/services/), listens on `127.0.0.1:11434` and has [cloud features disabled](https://docs.ollama.com/faq). Its model volume persists across upgrades. Set these values in `.env`.

```dotenv
COMPOSE_PROFILES=ollama
STILLCUT_EDIT_PROVIDER=ollama
STILLCUT_EDIT_MODEL=qwen3:4b
```

Allow outbound access for the initial model download, then recreate the services with the network selected in `.env`. Stop the local model service first when replacing the app’s network namespace.

```sh
STILLCUT_APP_NETWORK=egress docker compose up -d --build
docker compose exec ollama ollama pull qwen3:4b
docker compose stop ollama
docker compose up -d --force-recreate app ollama proxy
```

Keep `STILLCUT_APP_NETWORK=private` in `.env` when all dependencies run locally. For an existing Ollama service, omit the Compose profile and set `STILLCUT_OLLAMA_ORIGIN` to its origin. HTTP is accepted only on loopback. A remote service needs HTTPS, outbound connectivity and access controls appropriate for private transcripts.

### Hosted processing

To use OpenAI, enable `STILLCUT_APP_NETWORK=egress`, provide a server-only `STILLCUT_OPENAI_API_KEY` and set either or both provider settings to `openai`. Keep unused providers off. The server uses the [audio transcription API](https://developers.openai.com/api/docs/guides/speech-to-text) for audio chunks and estimates cue timing. Editing uses the Responses API with `STILLCUT_EDIT_MODEL` or its provider default. Clear any local model override when changing providers. Apply settings with `docker compose up -d` and monitor usage and costs. The [desktop ChatGPT connection](desktop-ai.md) has separate credentials.

## Link previews

`/s/{id}` returns HTML with absolute Open Graph image or video metadata before JavaScript executes. `/m/{id}/shot.png`, `/m/{id}/clip.mp4` and `/m/{id}/preview.jpg` are public only while the link is live. Video is normalized to an MP4 with H.264, optional AAC audio, metadata near the beginning and byte-range support. Files already in the supported format can be remuxed. Never require a login or bot challenge for these URLs if you expect previews. Keep upload and management APIs protected.

To check the deployment configure `ORIGIN` below and use the ID of your own harmless test upload.

```sh
curl -fsS "$ORIGIN/healthz"
curl -fsS -A 'Discordbot/2.0' "$ORIGIN/s/$ID" | grep 'og:'
curl -sSI "$ORIGIN/m/$ID/clip.mp4"
curl -sS -H 'Range: bytes=0-63' -D - -o /dev/null "$ORIGIN/m/$ID/clip.mp4"
```

Expect HTML metadata with HTTPS URLs, `video/mp4` and a 206 response with a Content-Range. Test an image by using `shot.png`. If Discord shows only a poster, copy Direct MP4 from the Shared page. [Discord preview behavior](https://support.discord.com/hc/en-us/articles/42500550752919-About-Discord-Link-Previews-and-the-Discordbot) depends on the client, channel permissions, file, network and cache. No server metadata can force a particular client to play an embedded video.

## Moderation

The in-app form at `/report` stores a notice and returns a reference. It does not send email or make a moderation decision. Review it regularly as an operator. The server logs a receipt ID for new notices. Reports include contact information when supplied. Handle the output as private data.

```sh
docker compose exec app stillcut reports
docker compose exec app stillcut remove SHARE_ID
docker compose exec app stillcut resolve RECEIPT
```

For the native server, use `./stillcut reports`, `./stillcut remove SHARE_ID` or `./stillcut resolve RECEIPT` with the same data directory. Check IDs before removal. Removing a capture invalidates its public link and deletes its hosted media, poster and feedback. Resolving a report deletes the notice. The cleanup job removes unresolved notices after 90 days. Feedback can also be disabled or cleared by the owner from Link settings.

## Updates and backups

Use one server process per data directory. Stop the app before copying the database and media as a unit. Back up the full volume, including any SQLite WAL files. Treat the archive as sensitive, as it includes unredacted media, report data and device records. Record the deployed version and keep the configuration separately. The following example streams a local backup from a one-off container. With object storage, snapshot the private bucket during the same pause, before restarting the app. With the optional Ollama profile, stop the sidecar first and start it again after the app.

```sh
umask 077
docker compose stop app
docker compose run --rm --no-deps -T --entrypoint tar app -C /data -czf - . > stillcut-backup.tar.gz
# Complete the matching bucket snapshot here if applicable.
docker compose start app
tar -tzf stillcut-backup.tar.gz | head
```

Test a restore into a fresh volume on an isolated instance. Use a separate storage environment for a restore drill so cleanup cannot modify production objects. Verify `/healthz`, a known link and a private project. To upgrade, preserve the volume and configuration, replace the source folder and run `docker compose up -d --build` under the same Compose project name. Avoid deleting volumes during upgrades. Expired and revoked URLs can remain cached by other services after removal.

## Optional desktop downloads

The server exposes only files that exist in `STILLCUT_DOWNLOADS` and match these names. Test signatures, notarization and platform compatibility before offering them publicly.

```text
Stillcut-mac-arm64.dmg
Stillcut-mac-x64.dmg
Stillcut-windows-x64.exe
Stillcut-windows-arm64.exe
Stillcut-windows-x64.zip
Stillcut-windows-arm64.zip
Stillcut-linux-x64.AppImage
Stillcut-linux-x64.deb
Stillcut-linux-arm64.deb
Stillcut-extension.zip
Stillcut-source.zip
Stillcut-server-mac-arm64.zip
Stillcut-server-linux-amd64.tar.gz
Stillcut-server-linux-arm64.tar.gz
Stillcut-launch.mp4
Stillcut-selfhost.zip
SHA256SUMS
```

The self-host bundle includes checksums for its own downloads. To offer the standalone bundle itself on your download page, copy it to the downloads directory after extraction and use the checksums from the GitHub release. The launch film streams only when someone opens it.

See the [Caddy reverse proxy reference](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) and [Compose configuration guide](https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/) for adapting the stack.
