# Edit Stillcut cloud projects over MCP

The local [Stillcut MCP server](../tools/mcp/server.mjs) lets an MCP client inspect and preview edits to selected private cloud projects. It starts in **read-only mode**. With writing enabled, a reviewed edit updates the project's editable settings on your Stillcut server. The original recording or screenshot stays intact.

Try asking your client to “Preview a 16:9 Summit layout, keep the first 12 seconds and mute the last clip. Show me what changes before saving.” A preview reports timing, counts and appearance settings. Open the project in Stillcut to judge the rendered image, check redactions and export.

## Connect a client

1. Save a project to your Stillcut cloud. Copy its private **project ID** from Cloud projects or the authenticated [project API](api.md). A share ID or local library ID will not work.
2. In **Settings → Integrations → API keys → New key**, choose **Manage private projects**. Give the key a short lifetime and save its value in your client’s secret store. Use a separate key for this integration.
3. Keep all four files in `tools/mcp/` together. With Node.js 22.12 or newer, set the client's local stdio command to `node` and give it the absolute path to `server.mjs` as its only argument. There is no package installation step or listening port.
4. Configure the child process environment below. Restart that MCP server in the client after any profile change. Try `stillcut_list_projects` and check its IDs before enabling writes.

| Operator environment | Value |
| --- | --- |
| `STILLCUT_MCP_ORIGIN` | Stillcut API origin such as `https://capture.example.org`. HTTP is limited to loopback. Paths, user info and redirects are rejected. |
| `STILLCUT_MCP_PROJECTS` | One to 64 distinct 22-character private project IDs, separated by commas. Wildcards are rejected. |
| `STILLCUT_MCP_KEY` | The dedicated projects key. Inject this secret directly into the child process environment. |
| `STILLCUT_MCP_WRITE` | Omit or set to `0` for inspection and previews. Only `1` enables apply and undo. |

For a client with an `mcpServers` settings object, replace the example path, server and ID. This example deliberately leaves the secret out. Use the client's secret environment feature to pass `STILLCUT_MCP_KEY` to this process.

```json
{
  "mcpServers": {
    "stillcut": {
      "command": "node",
      "args": ["/path/to/stillcut/tools/mcp/server.mjs"],
      "env": {
        "STILLCUT_MCP_ORIGIN": "https://capture.example.org",
        "STILLCUT_MCP_PROJECTS": "AAAAAAAAAAAAAAAAAAAAAA",
        "STILLCUT_MCP_WRITE": "0"
      }
    }
  }
}
```

On Windows use an absolute path such as `C:/Stillcut/tools/mcp/server.mjs`. For a desktop client without Node on its search path, set `command` to the absolute path of the Node executable.

**Keep the key out of prompts, tool arguments, project text, screenshots, command-line flags and checked-in files.** The underlying [projects key](api.md#create-and-revoke-api-keys) can manage the library's private projects. This local server enforces the narrower ID list and read-only mode. Run it from a trusted copy under a dedicated client profile. Avoid granting that client independent access to the key or a shell with the same environment. Revoke the key in Settings to disconnect.

## Review and apply

- `stillcut_list_projects` shows up to four configured IDs with dimensions, media kind and revision. Pass `nextOffset` as `offset` for another page.
- `stillcut_inspect_project` accepts `projectId` and an optional `offset`. It returns composition length, active crop, counts and up to 24 entries per timeline track. Clip numbers start at one.
- `stillcut_preview_edit` takes `projectId`, the inspected `expectedRevision` and 1–16 ordered `edits`. It returns a before/after summary without writing. In write mode it also returns a single-use `previewToken` good for up to five minutes.
- `stillcut_apply_edit` takes the same `projectId` and `expectedRevision`, the reviewed `previewToken` and `confirm: true`. The client must get user approval for this specific preview. Keep interactive approval enabled for both write tools. A flag supplied by software cannot itself prove someone reviewed an edit.
- `stillcut_undo_edit` takes `projectId`, the **new** revision as `expectedRevision`, the apply result's `undoToken` and `confirm: true`. Get separate approval. This restores the prior document and thumbnail, including its **previous redactions**. Undo can reveal content you just covered.

An example preview for a motion project at least 12 seconds long, with no overlapping zooms, uses these tool arguments.

```json
{
  "projectId": "AAAAAAAAAAAAAAAAAAAAAA",
  "expectedRevision": 3,
  "edits": [
    { "op": "trim", "start": 2, "end": 12 },
    { "op": "look", "name": "summit" },
    { "op": "canvas", "aspect": "16:9" },
    { "op": "zoom", "start": 0.8, "end": 2.8, "x": 0.5, "y": 0.42, "scale": 1.8 },
    { "op": "mute" }
  ]
}
```

All times use seconds on the composition **after** earlier edits in the same request. Coordinates are fractions of the original source, measured from its top left. The zoom above starts 0.8 seconds into the newly trimmed cut.

| Operation | Behavior |
| --- | --- |
| `browser` | Set `brand` to `safari`, `brave`, `chrome`, `tor`, `helium`, `edge`, `arc` or `dia`. Set `dark` to `true` for the dark version. The original address stays private. |
| `look` | Choose `plain`, `paper`, `mist`, `clay`, `slate` or `summit` by `name`. Replaces the current background and frame styling, including a custom background. A look cannot reveal a hidden frame title. |
| `canvas` | Set any of `aspect`, `padding`, `radius`, `border`, `shadow`. Aspect options are `source`, `16:9`, `9:16`, `1:1`, `4:3`, `4:5` and `3:2`. |
| `crop`, `redact` | Use `x`, `y`, `width` and `height` inside the current crop. Crop can only narrow. Redact adds an opaque source cover across the entire composition. |
| `trim`, `split` | Keep `start` through `end` or cut at `at`. Trim drops out-of-range effects and retimes remaining zooms and captions. |
| `speed`, `mute` | Change `clip` playback `rate` from 0.25 to 4, or mute a clip. Omit `clip` from mute to silence all clips. |
| `zoom` | Add a non-overlapping zoom using `start`, `end`, `x`, `y`, `scale` and optionally `ease` in seconds. |
| `motionBlur`, `captionStyle` | Set motion blur `percent` from 0 to 100 or style existing captions with `effect` (`none`, `fade`, `rise`, `pop`) and optional `size`. |

Static projects support looks, canvas, crops and solid covers. Timeline operations require motion mode. Mute also requires video. A solid cover hides source pixels in the rendered composition. Review captions, annotations and audio separately before sharing. The private source and transcript remain available to the project owner.

## Privacy and recovery

The adapter reads only `GET /api/projects/{id}` for configured IDs and writes only `PATCH` on that route. It sends the revision and the full edited snapshot back to that same Stillcut instance. Private text, thumbnails and embedded images may be present in that snapshot. The MCP client receives selected numeric and categorical fields, project IDs, edit receipts and tool status. The server never returns titles, annotations' text, transcripts, filenames, original media, thumbnail data, API error bodies or credentials. There are no tools for uploads, publishing, deletion, code execution or arbitrary paths.

Applying a change clears the stale preview image so it cannot show a pre-crop or pre-redaction frame. Reopen the cloud revision in Stillcut and save a rendered preview to refresh it. An already-open local copy stays separate. If the cloud revision changes, inspect it again and preview the desired changes anew. If a connection drops during a write, check the cloud revision before retrying.

Undo is short-lived recovery. The process keeps at most 16 pending previews and four prior documents in memory. An undo expires after ten minutes, on eviction or when the process exits, and fails if anything else changed the revision. Keep a separate private copy for changes you may want to revisit later.

## Protocol and verification

The server uses the MCP [stdio transport](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio), [per-request discovery](https://modelcontextprotocol.io/specification/2026-07-28/server/discover), and [tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools). It also accepts clients using the [2025 initialization handshake](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle). A request may be up to 64 KiB. Each server process accepts up to eight in-flight requests and 60 tool calls per minute.

From a source checkout with test dependencies, FFmpeg and the debug Stillcut server built, run the disposable integration suite with `node --experimental-strip-types --test --test-concurrency=1 tests/mcp.mjs`. It starts the CLI and an isolated Stillcut instance, compares timeline edits to Studio and verifies that the private originals stay byte-for-byte unchanged.
