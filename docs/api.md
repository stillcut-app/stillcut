# Stillcut API

The [OpenAPI 3.1](https://spec.openapis.org/oas/v3.1.0.html) contract is served at `/openapi.json`. Its source is `web/public/openapi.json`, copied into `web/dist` in server bundles. Use `webOrigin` from `GET /api/config` for the dashboard and private cloud. Use `origin` for public links. These can be different hosts. Paired devices manage both private projects and published captures through the same library.

The examples use a POSIX-style shell, cURL and jq. Set `BASE` to the trusted dashboard origin of your installation, without a trailing slash. The default local address below serves only devices on this machine. In a split deployment use the dashboard address, such as `https://web.shots.example.org`. Verify the returned origins before supplying a credential.

```sh
BASE=http://127.0.0.1:4123
curl --fail-with-body --silent --show-error "$BASE/healthz"
CONFIG=$(curl --fail-with-body --silent --show-error "$BASE/api/config")
PUBLIC=$(printf '%s' "$CONFIG" | jq -er .origin)
printf '%s\n' "$CONFIG" | jq '{origin, webOrigin, uploadKey, limit, seconds, storage, features}'
```

All POST, PATCH and DELETE requests to Stillcut require `x-stillcut: 1`. Send JSON with `Content-Type: application/json`. Uploads take raw file bytes. Browser writes must use the page’s own origin. Even in split mode, a dashboard write to the public host returns 403. IDs are opaque and case-sensitive. Times are Unix seconds unless a field denotes a duration or media position. Sizes are bytes.

## Choose a credential

For editor integrations, [set up the local MCP server](mcp.md). It uses the project API on this page. You can inspect and preview without granting the client write tools.

Use a separate key per integration. Each API token starts with `sc_` and grants exactly one permission. Send the entire token as `Authorization: Bearer …`. The examples assume the matching values are already available as private shell variables. Keep them out of source control, logs and browser bundles.

| Permission | Variable | Allowed operations |
| --- | --- | --- |
| `upload` | `UPLOAD_TOKEN` | Publish an unlisted capture and create a media upload ticket |
| `read` | `READ_TOKEN` | List active shared captures |
| `projects` | `PROJECT_TOKEN` | Read, create, update and delete private projects, read originals and request project tickets |
| Device session | `JAR` | All three permission groups, library and key management, pairing, moderation and explicitly requested provider calls |

A valid device session can replace a bearer header on supported operations. To use it, replace the authorization header with `--cookie "$JAR"`. A bad bearer header on those operations returns 401 even when a session cookie is present. For a device-only operation, use the session alone.

The operator’s upload key controls **new library creation**. It cannot restore an existing library. To join an existing library, pair with a device that already has access.

### Use a device session

For interactive scripts, store the session in a private, temporary cookie jar. A fresh jar opens a new library unless you use the pairing flow first. These examples create a new library when run without an existing cookie. If your server requires an upload key, set `STILLCUT_UPLOAD_KEY` in the environment first.

```sh
umask 077
JAR=$(mktemp)
trap 'rm -f "$JAR"' EXIT
LIBRARY=$(jq -cn '{device:"Local CLI", accessKey:(env.STILLCUT_UPLOAD_KEY // "")}' |
  curl --fail-with-body --silent --show-error \
    --cookie "$JAR" --cookie-jar "$JAR" \
    --header 'x-stillcut: 1' --header 'Content-Type: application/json' \
    --data-binary @- "$BASE/api/library")
DEVICE=$(printf '%s' "$LIBRARY" | jq -er '.devices[] | select(.current) | .id')
```

An HTTPS session uses a host-only `__Host-stillcut` cookie. HTTP on loopback uses `stillcut`. Calling `POST /api/library` with the current cookie extends the session for 365 days. The result contains `devices`, active `items` and total hosted bytes in `used`. Private projects are listed separately at `GET /api/projects`.

Pass `x-stillcut-device` with the reviewed device ID when performing sensitive operations through a session. A changed device returns 409 on endpoints that require session authentication. This optional check is ignored with bearer tokens. Opening and linking a library use their own flows. Public feedback accepts anonymous visitors, so a failed session check there leaves the caller without owner privileges.

A temporary cookie jar is removed when this shell exits. Link another device before using a temporary session for important data. Never discard the only active session for a library you need to keep managing.

| Method and path | Behavior |
| --- | --- |
| `POST /api/pair` | Generate a single-use code for the active library. Replaces a previous code and expires after 10 minutes. |
| `POST /api/link` | Send `{"code":"…","device":"Office laptop"}` from the receiving device. Save the response cookie. Each library supports up to 20 paired devices. |
| `POST /api/pair/cancel` | Invalidate the current code. Returns 204. |
| `DELETE /api/devices/{id}` | Unlink a device and clear pending codes. The last active session cannot be removed. |
| `DELETE /api/library` | Permanently remove all hosted projects, shares, keys and sessions for the current library. Local files are separate. |

### Create and revoke API keys

Create a key with a device session. Save the token immediately. Later key listings return metadata only.

```sh
ISSUED=$(curl --fail-with-body --silent --show-error --cookie "$JAR" \
  --header 'x-stillcut: 1' --header "x-stillcut-device: $DEVICE" \
  --header 'Content-Type: application/json' \
  --data '{"label":"Capture publisher","scope":"upload","days":30}' "$BASE/api/keys")
UPLOAD_TOKEN=$(printf '%s' "$ISSUED" | jq -er .token)
KEY_ID=$(printf '%s' "$ISSUED" | jq -er .id)
unset ISSUED
curl --fail-with-body --silent --show-error --cookie "$JAR" "$BASE/api/keys"
```

`GET /api/keys` lists active keys. `DELETE /api/keys/{id}` revokes a key by ID and returns 204. A library supports 20 active keys with lifetimes of 1–365 days. A token cannot issue another key, pair a device or erase a library.

## Publish a reviewed file

Anyone with the resulting link can view the capture. Export a reviewed render first, especially when an edit covers private data. Select `kind=image` for PNG, JPEG or WebP and `kind=video` for MP4, MOV or WebM. Set the optional `x-stillcut-name` header to an unpadded base64url encoding of a UTF-8 title of 1–100 characters.

The examples stream files with [cURL’s upload option](https://curl.se/docs/manpage.html#-T) and set the Stillcut HTTP method to POST. Send a raw body without multipart encoding.

```sh
NAME=$(printf '%s' 'Release walkthrough' | base64 | tr '/+' '_-' | tr -d '=\r\n')
ITEM=$(curl --fail-with-body --silent --show-error \
  --header "Authorization: Bearer $UPLOAD_TOKEN" --header 'x-stillcut: 1' \
  --header "x-stillcut-name: $NAME" --header 'Content-Type: video/mp4' \
  --request POST --upload-file reviewed.mp4 "$BASE/api/uploads?kind=video&ttl=86400")
ID=$(printf '%s' "$ITEM" | jq -er .id)
printf '%s/s/%s\n' "$PUBLIC" "$ID"
curl --fail-with-body --silent --show-error "$PUBLIC/api/public/$ID"
```

A successful upload returns **201** and the capture metadata. The title defaults to `Recording` or `Screenshot`. The optional `ttl` is one of 0, 3600, 86400, 604800 or 2592000 seconds. Zero or omitted means no expiration when creating a share.

| URL on the public origin | Result |
| --- | --- |
| `/s/{id}` | HTML with server-rendered share metadata. Chat clients decide whether and how to embed it. |
| `/api/public/{id}` | JSON metadata, including dimensions, duration, expiry and feedback availability |
| `/api/public/{id}/guide` | Published video chapters and timed transcript, when present |
| `/m/{id}/clip.mp4` | Published video |
| `/m/{id}/shot.png` | Published screenshot |
| `/m/{id}/preview.jpg` | JPEG preview for either kind |

Media accepts HEAD and byte ranges. Append exactly `?download=1` for an attachment. Public previews require a reachable HTTPS server. Revoking a share stops future access through Stillcut. It cannot remove a copy previously downloaded or cached elsewhere.

List active shares with a **read** token.

```sh
curl --fail-with-body --silent --show-error \
  --header "Authorization: Bearer $READ_TOKEN" "$BASE/api/uploads"
```

A device session in the owning library can PATCH `/api/uploads/{id}` with any of `title`, `ttl`, `feedback`, or `clearFeedback`. Setting a TTL restarts it from the edit time. Disabling feedback preserves existing comments and reactions. Setting `clearFeedback` to true removes them. DELETE on the same path revokes the share and returns 204.

### Public video chapters and transcript

An owning device can include a `guide` object in the same PATCH as the title or expiry. Each chapter’s `time` and each cue’s `start` and `end` are seconds in the exported video. Omit `revision` on first publication. To edit or clear existing text, send the current `guideRevision` from the item as `guide.revision`. If another device has changed it, reload after a 409 and review the new text before saving.

```json
{
  "guide": {
    "chapters": [{"time": 0, "title": "Introduction"}],
    "cues": [{"start": 0.1, "end": 1.8, "text": "Choose a display."}]
  }
}
```

An omitted `guide` leaves public text unchanged. Empty arrays with the matching revision remove it. Keep the serialized guide within 512 KiB, with up to 100 chapters and 3,000 cues. Anyone with the link can retrieve published text. The endpoint does not expose a private project’s source transcript.

### Feedback and reports

Feedback starts disabled. GET `/api/public/{id}/feedback` returns `comments`, `reactions` and `current` when enabled. Each visitor generates a distinct private UUID per link and sends it in `x-stillcut-feedback`. This header is optional for reading and required for changes. Preserve that UUID privately to manage the visitor’s own comments and reaction.

| POST body on the feedback path | Effect |
| --- | --- |
| `{"action":"comment","text":"I like the new controls","time":2.4}` | Add a comment of up to 600 characters. Time is optional and must be inside a video. |
| `{"action":"react","value":"celebrate"}` | Set a reaction. Values are `like`, `love`, `celebrate`, `funny` and `idea`. Use null to clear. |
| `{"action":"delete","comment":"…"}` | Remove your comment. A linked owner can moderate other comments too. |

Each link allows 100 comments and 10,000 reactions. To report abuse, POST `/api/reports` with the share ID in `item`, a `reason`, a `detail` of 5–2,000 characters, and optionally an `email`. The response contains a receipt. Supported reason values are in the OpenAPI contract.

## Store a private project

A **projects** token can read original files, including content hidden, muted or trimmed in an edit. Choose this permission only for clients you trust with those originals.

```sh
PROJECT=$(curl --fail-with-body --silent --show-error \
  --header "Authorization: Bearer $PROJECT_TOKEN" --header 'x-stillcut: 1' \
  --header 'Content-Type: video/mp4' --request POST --upload-file original.mp4 \
  "$BASE/api/projects?kind=video")
PROJECT_ID=$(printf '%s' "$PROJECT" | jq -er .id)
REVISION=$(printf '%s' "$PROJECT" | jq -er .revision)
jq -cn --argjson version "$REVISION" '{revision:$version,title:"Private walkthrough"}' |
  curl --fail-with-body --silent --show-error --request PATCH \
    --header "Authorization: Bearer $PROJECT_TOKEN" --header 'x-stillcut: 1' \
    --header 'Content-Type: application/json' --data-binary @- "$BASE/api/projects/$PROJECT_ID"
```

Creation returns **201**, revision 1 and an empty `snapshot`. Use `x-stillcut-name` to choose an initial title. It defaults to `Untitled`. A successful PATCH increments the revision. Supplying `snapshot` replaces the complete edit object. Omit it for a rename. On **409**, fetch the current version and reconcile the edits before resubmitting. Preserve unrecognized snapshot fields.

| Endpoint | Result |
| --- | --- |
| `GET /api/projects` | Private project summaries ordered by last update |
| `GET /api/projects/{id}` | Metadata, revision and complete snapshot |
| `GET /api/projects/{id}/thumbnail` | JSON with `thumb`, a JPEG data URL or empty string |
| `GET /api/projects/{id}/source` | Original bytes. Supports HEAD and Range. |
| `DELETE /api/projects/{id}` | Remove the private original and edits. An optional JSON revision guard protects newer edits. Separate public renders remain available. |

For a guarded deletion, send both `Content-Type: application/json` and the last reviewed revision, for example `{"revision":2}`. A mismatch returns **409** and leaves the project intact. A DELETE without a request body or Content-Type removes the current version unconditionally. Successful deletion returns **204**.

The editor uses version 1 snapshots. Keep the serialized snapshot within 1,900,000 bytes and its JPEG data URL within 420,000 bytes. Each track allows 4,096 entries with unique IDs. A supplied document needs at least one clip of positive duration and no more than 172,800 seconds of combined playback after speed adjustments. The editor checks the full document shape before opening it. See the `Document` and `Snapshot` schemas in `/openapi.json` for fields, bounds and accepted local background formats.

### Optional transcript and highlight requests

Both operations require a device session. Omit the `Authorization` header entirely or the server returns **401**. Check `GET /api/config` before using them. The `features.transcript` values are `off`, `whisper` and `openai`. The `features.plan` values are `off`, `ollama` and `openai`. A disabled provider returns **503**. Configuration identifies the selected service without probing availability.

Only run these examples after confirming who processes the material. Transcription uses all audio tracks of the original project, including muted and trimmed sections. Highlight planning sends numbered transcript lines and an optional instruction to the configured provider. The server maps the selected lines back to timestamps. See [provider configuration and data flows](self-hosting.md#optional-transcription-and-clip-suggestions).

For this example the project must belong to the same library as the session. The first request returns 1–3,000 `{start, end, text}` cues. The second returns 1–6 non-overlapping `{start, end, title, reason}` intervals. Times are source seconds and transcription timestamps can be approximate. Both operations leave the edit unchanged.

```sh
PLAN=$(curl --fail-with-body --silent --show-error --cookie "$JAR" \
  --header 'x-stillcut: 1' --header "x-stillcut-device: $DEVICE" \
  --header 'Content-Type: application/json' --data '{}' \
  "$BASE/api/projects/$PROJECT_ID/transcript" |
  jq -ce 'select(type=="array" and length>0) |
    {cues:.[0:10],instruction:"Find a concise opening explanation."}') &&
printf '%s' "$PLAN" |
  curl --fail-with-body --silent --show-error --cookie "$JAR" \
    --header 'x-stillcut: 1' --header "x-stillcut-device: $DEVICE" \
    --header 'Content-Type: application/json' --data-binary @- "$BASE/api/assist/plan"
unset PLAN
```

For planning, send 1–3,000 cues in chronological order without overlaps. Every cue must have nonblank text, `start >= 0`, `end > start` and `end <= 172800`. Limit combined text to 90,000 characters, the optional instruction to 900 characters and each request body to 2 MiB. Send only the documented fields. No detectable speech or no usable suggestions returns **422**.

## Optional direct object storage

When `storage.direct` is true in the configuration, Stillcut can issue a time-limited PUT URL. Treat this URL as private. Check that the signed URL points to the configured `storage.endpoint`. Send only the file bytes and the specified content type to the storage host. Keep Stillcut credentials and cookies on the Stillcut origin.

```sh
ENDPOINT=$(printf '%s' "$CONFIG" | jq -er '.storage | select(.direct) | .endpoint') &&
BYTES=$(wc -c <reviewed.png | tr -d '[:space:]') &&
TICKET=$(jq -cn --argjson bytes "$BYTES" '{purpose:"media",bytes:$bytes}' |
  curl --fail-with-body --silent --show-error \
    --header "Authorization: Bearer $UPLOAD_TOKEN" --header 'x-stillcut: 1' \
    --header 'Content-Type: application/json' --data-binary @- "$BASE/api/storage/tickets") &&
TICKET_ID=$(printf '%s' "$TICKET" | jq -er .ticket) &&
PUT_URL=$(printf '%s' "$TICKET" | jq -er --arg base "$ENDPOINT" '.url | select(startswith($base + "/"))') &&
curl --fail-with-body --silent --show-error --upload-file reviewed.png \
  --header 'Content-Type: application/octet-stream' "$PUT_URL" &&
curl --fail-with-body --silent --show-error --request POST \
  --header "Authorization: Bearer $UPLOAD_TOKEN" --header 'x-stillcut: 1' \
  "$BASE/api/uploads?kind=image&ticket=$TICKET_ID"
unset PUT_URL TICKET_ID TICKET
```

Use the **same credential** for issuance and finalization. Each ticket is tied to an exact byte count and purpose. Use `media` with the upload permission and `/api/uploads`, or `projects` with the projects permission and `/api/projects`. Six unclaimed tickets can be pending per library. Tickets expire after 15 minutes. A claimed ticket cannot be reused after a failed finalization.

## Limits and failure handling

Check `/api/config` for the live upload, duration and library limits. The `maxItems` count covers live shares and private projects together. Images are limited to 40 million pixels and 32,768 pixels on the longest edge. Videos are limited to 9,437,184 pixels and 7,680 pixels on the longest edge, with up to two audio tracks. Accepted video codecs are H.264, HEVC, VP8, VP9, AV1, MPEG-4 Part 2 and ProRes. The server checks input size and processed output separately. Ordinary JSON request bodies are limited to 16 KiB, with 2 MiB for project edits and provider requests.

Stillcut errors usually contain `{"error":"…"}`. Invalid JSON or query parameters can also produce plain text. Handle non-success status codes before decoding a successful response body.

| Status | Typical next step |
| --- | --- |
| 400, 413, 415, 422 | Check fields, Content-Type, quota, media dimensions, size and duration. |
| 401 | Use the correct permission or reconnect the intended device session. |
| 403 | Check the write header and same-origin rules. |
| 404 | Check the resource ID, ownership, expiry and feedback availability. |
| 409 | Recheck the intended device and current project revision. |
| 416 | Request a range inside the available file. |
| 429 | Wait for the next minute for a Stillcut limit. For a provider quota, check that service before retrying. |
| 500, 502, 503, 507 | Check the server, provider, worker availability and available storage. |
| 504 | Transcription exceeded the 850-second deadline. Try a shorter recording. |

Mutating requests have per-IP minute limits. Uploads and project creation share 30 requests. Tickets allow 30, linking 8, reports 5, key issuance 10, library changes 40, pairing 10, public feedback 25, transcription 6 and planning 12. Other writes share a limit of 120. After a lost response, check the library before retrying to avoid duplicate shares or projects.
