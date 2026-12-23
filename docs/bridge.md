# Desktop integration contract

Stillcut shares its React and TypeScript interface between the browser and Tauri. Desktop production builds load the bundled interface locally. The recorder opens in a compact 420 × 536 window on desktop and a modal on the web. The application manages navigation, local drafts, imports, exports and uploads. Capture begins after a user action. For an area capture, only the cropped result is eligible for auto-upload.

## Recorder component

The [recorder](../web/src/capture/index.tsx) exports `Recorder` and its [input and result types](../web/src/capture/types.ts).

    export interface CaptureResult {
      source: Blob | string // a Blob or absolute native path for convertFileSrc
      kind: 'image' | 'video'
      title: string
      action?: 'edit' | 'share' | 'save' | 'copy' // absent follows autoUpload preference
      interrupted?: string // show the reason, open the editor and skip auto-upload
      duration?: number // seconds
      points?: {time:number, x:number, y:number}[] // optional click locations, normalized
      cursorPath?: ({time:number, x:number, y:number} | {time:number})[] // time alone means hidden
    }
    export interface RecorderProps {
      desktop: boolean
      autoUpload: boolean
      initial: 'image'|'video'|'camera'
      trigger?: {action:'screenshot'|'display'|'record'|'stop'|'replay',nonce:number} // shortcut or tray action
      maxBytes: number
      maxSeconds: number
      onAutoUpload:(enabled:boolean)=>void
      onCapture:(value:CaptureResult)=>void
      onImport:()=>void
      onSettings:()=>void
      onLibrary:()=>void
      onClose:()=>void
      onBusy:(active:boolean)=>void
    }
    export function Recorder(props: RecorderProps) { ... }

The recorder manages its top bar, region picker and recording overlay. It reports activity through `onBusy`. Global desktop shortcuts and tray actions reach the recorder through changes to `trigger.nonce`. The app uses `onCapture` to route a completed capture and `onClose` to leave the recorder.

## Desktop permission onboarding

    type Kind = 'screen' | 'microphone' | 'camera'
    type Access = 'granted' | 'unknown' | 'denied' | 'restricted' | 'prompt' | 'onUse'
    type PermissionReport = Record<Kind, Access>

* `permission_status()` returns a `PermissionReport` without requesting access, enumerating sources or starting a stream. Refresh the report on foreground and relaunch while the onboarding step is active.
* `request_permission({kind})` requests just the selected permission after an explicit click and returns a fresh report. Disable request buttons while one is pending. Save the current step before asking, since macOS may offer Quit & Reopen. A permission request holds no active recording claim. Never retry a prompt automatically or treat a stored permission result as authoritative.
* `open_permission_settings({kind})` returns `void` and opens one fixed system privacy panel after an explicit click. macOS supports Screen & System Audio Recording, Microphone and Camera. [Windows Settings](https://learn.microsoft.com/en-us/windows/apps/develop/launch/launch-settings) supports Microphone and Camera. The Windows GDI recorder has no corresponding screen privacy panel. Unsupported targets reject this command.
* `reveal_running_app()` reveals the current Mac bundle in Finder. It accepts no path. Offer `reopen_for_access()` only after a Settings visit in the idle Mac launcher. The command rejects requests during capture, replay, selection and editing. Neither command modifies privacy settings.
* On Mac, `primary`, `display:<nonzero ID>` and `window:<nonzero ID>` use direct capture. Reserve `picker:display` and `picker:window` for an explicit one-time selection. Never put them into saved source state or a shortcut. For a scoped area recording, pass the same ID from `screenshot` to `start_recording` so the native side reuses the exact filter.
* The Mac backend resolves `primary` once per take, before hiding the launcher or waiting for the countdown. A missing primary display fails the request. Area capture keeps the display from the selected frame even when the primary monitor changes.

On macOS a negative [screen preflight](https://developer.apple.com/documentation/coregraphics/cgpreflightscreencaptureaccess%28%29) is `unknown` until an explicit [screen request](https://developer.apple.com/documentation/coregraphics/cgrequestscreencaptureaccess%28%29) still finds access unavailable in this process. That condition reports `denied` so users can open Settings or relaunch. A positive preflight always takes precedence. [AVFoundation](https://developer.apple.com/documentation/avfoundation/requesting-authorization-to-capture-and-save-media) reports `prompt` for undecided microphone and camera access, `restricted` for system restrictions and `denied` for refused access. A webview can separately ask to use media when starting a camera session.

Windows and Linux return `onUse` for all three fields from both report commands. Actual access depends on backend, device and session at capture time. The isolated hidden debug fixture registers in-memory simulations of the first two commands only. Its initial screen status is `unknown`, its two device states are `prompt`, and simulated grants last until process exit.

## Native commands

Use `invoke` from `@tauri-apps/api/core` with camelCase arguments. The [capture adapter](../web/src/capture/native.ts) exposes the source picker, stills, microphone selection and recording controls.

* `capture_caps()` includes `maxFps:number`, `supportsQuality:boolean` and optional `refreshRate:number` in Hz for the primary display. `capture_sources()` includes optional rounded `refreshRate` on display and window entries. These are source properties, never a measured output frame rate.
* Direct FFmpeg capture adds `autoPixelBudget?:number` in source pixels per second and `primaryPixels?:number` for the default display. For a chosen source use its width times height. Auto divides the budget by the larger of that count and 1920 × 1080, rounds down to a 30 fps step and clamps to 30–120 before applying display and backend ceilings. An area uses the actual crop at start, so the launcher displays only an upper bound until selection.
* `capture_mics()` returns `{id:string,name:string,primary:boolean}[]` on macOS and Windows. Enumerate only with the microphone enabled. Pass the selected ID as `microphoneId` to `start_recording`, or null for automatic selection. Windows validates the ID against the current DirectShow list and preserves it across pauses. Linux returns an empty list and uses its configured PulseAudio input.
* `capture_caps().supportsCameraOverlay` enables a one-take camera choice on macOS, Windows and local X11. Invoke `capture_cameras()` only from a visible recorder on explicit opt-in. It returns `{id:string,name:string}[]`. Require a manual choice and send the returned opaque ID in `start_recording({overlayCameraId,...})`. Omit it or send null to disable. Never persist the ID, supply a path or include it on a shortcut or tray start. Clear the choice on completion, cancellation or error.
* A native camera overlay caps the screen at 60 fps and reads camera video only. Audio switches remain independent. macOS finishes compositing after the user stops recording. A failed overlay forces local review of any recovered screen video. A successful take contains one video with the camera pixels baked in.
* `supportsCursorToggle` controls availability of the embedded pointer. `supportsCursorPath`, `supportsClickPoints` and `supportsAutoZoom` apply only to display or area recording. Disable these options for windows, cameras, screenshots and Wayland.
* `start_recording` accepts independent `trackCursor?:boolean`, `trackClicks?:boolean` and `autoZoom?:boolean` options. All default to false. A supported `trackCursor` request hides the embedded pointer and returns editable movement. Either click option enables primary click points. Only create automatic zooms when `autoZoom` was selected.
* `system_wallpapers()` lists installed stock pictures. `system_wallpaper({id, thumbnail})` returns the selected JPEG data URL. See [native wallpapers](native-wallpapers.md) for sizing and storage limits.
* `start_recording` accepts `fps?:number` and `quality?:'compact'|'balanced'|'high'`. Omitted or zero fps selects Auto. Without display timing Auto tops out at 60 fps. Manual choices include 15, 24, 30, 60, 90 and 120 fps plus the exact high-refresh ceiling when it falls between presets. macOS, Windows and local X11 allow 120 through 1440p and 60 above it. Direct FFmpeg capture requires confirmed display timing and at most 2560 × 1440 input pixels to exceed 60. Remote X11 allows 60, Wayland 30. Manual requests bypass the CPU estimate only. Show recording quality when `supportsQuality` is true. Windows and Linux accept all three presets, defaulting to balanced if omitted. The macOS writer manages compression itself.
* `discard_recording()` returns `void`. Call it instead of `stop_recording()` when discarding a native recording. It closes the active capture, removes paused segments without joining them, and also removes any output already finalized by a concurrent automatic stop. Wait for the result before starting another recording. A deletion error is reported to the caller.
* `persist_work({path:string})` moves a completed work file into the private `projects` directory and returns its absolute path. Passing an existing pinned path returns that same path.
* `duplicate_work({path:string})` requires a pinned project original. It returns a new absolute path in `projects` with the same extension. The immutable files can share storage through a hard link. A filesystem without hard links gets a separate copy. Save the new path with the new project and remove that path if saving the new project fails.
* `work_remove({path:string})` returns `void` after removing one Stillcut-generated file in `work`, `projects` or `subtitles`. An already absent file at a valid path succeeds. Invalid paths, directories, symlinks and other filesystem failures are rejected.
* `stop_recording()` returns `{path:string, duration:number, points:{time:number, x:number, y:number}[], cursorPath?:({time:number, x:number, y:number}|{time:number})[], interrupted?:string}`. A normal stop omits `interrupted`. If the native recorder stops at the duration or size limit, or the capture source ends, it emits the same `stillcut-action` stop event so the UI can collect the completed file. The result carries a user-facing reason in `interrupted`. Preserve the recording, show that message and open it for review with `action: 'edit'`. Skip automatic sharing even when auto-upload is enabled. An encoder failure that prevents finalization still rejects the command.
* Times use the original recording’s seconds with pauses removed. The native recorder returns up to 2,000 clicks and 16,000 movement samples. Coordinates are fractions of the recorded rectangle from its upper-left corner. A time-only marker hides the cursor when it leaves the frame or a segment ends. Hide it before the first visible sample and never interpolate across a hidden marker. Long recordings use less frequent samples. An empty path is omitted.
* `layout({mode: 'launcher'|'workspace'|'editor'})` shows or focuses the main window and restores its saved placement for that mode. The window starts hidden until the interface requests its initial layout. Tray and shortcut actions reach the UI through `stillcut-action`. Possible values include `screenshot`, `display`, `record`, `stop`, `replay`, `toggle-replay`, `library`, `settings` and `show`. Native controls can handle an action directly while recording.
* `active_shortcuts()` returns a record keyed by `screenshot`, `display`, `record`, `replay` and `toggle-replay`. Each value is `{binding: string | null, global: boolean}`. A null binding is disabled. A non-null binding with `global: false` uses the focused window. Only the latter should be matched in the webview.
* `set_shortcuts({bindings})` takes all five keys together with string or null values and returns the updated map with registration status. Modifiers are optional in canonical order `CmdOrCtrl`, `Control` (Mac only), `Alt`, `Shift`, joined with `+`. The final key is a letter, digit, F1 through F24, or `PrintScreen` on Windows and Linux. Letters and digits need a modifier other than Shift. See [desktop shortcuts](shortcuts.md) for default assignments. Only the bindings are stored in the local app configuration directory in `shortcuts.json`. The app checks registration each launch.
* `shortcut_capture({active: true})` temporarily routes existing registered key combinations to the main editor as `stillcut-shortcut-input` strings. The editor reads other key presses from the focused webview. Pass `active: false` on completion, cancellation or loss of focus. Native forwarding expires after 30 seconds. The isolated test harness uses an in-memory profile with no global registration.
* `server()` returns configured origin string default http://127.0.0.1:4123. `connect({origin:string})` validates HTTPS origin incl custom port (allow HTTP localhost/loopback only), saves it and returns normalized origin, clear stored session on change or isolate by origin.
* `api({method:string,path:string,body:string|null,destination?:{origin:string,device:string}})` returns `{status:number,body:string}` with a raw JSON response or an empty body for 204. Rust scopes requests, session cookies and response updates to the configured origin. Pass the reviewed origin and 16-character device ID in `destination` for operations tied to a specific library, including cloud edits and server-assisted plans. Rust rejects a stale destination before sending the request. It sends `X-Stillcut: 1` and JSON content type when a body is provided. It refuses redirects. The normal JSON body limit is 16 KiB, raised to 2 MiB for project snapshots and plan requests. Responses are limited to 4 MiB.
* `work_new({extension:string})` returns an absolute private staging path. Send raw binary chunks of 1 byte to 4 MiB through `work_append` with the generated basename in the `x-file` header. Pinned files never accept appends. For a local SubRip export, stage UTF-8 text with `extension:'srt'` and call `save_file`, then `work_remove` even on cancellation. Subtitles are limited to 8 MiB and live outside the webview asset scope. Saving requires an `.srt` destination. Pinning, duplicating, uploading and copying as an image are unavailable for subtitle files.
* `upload({path:string,ttl?:number,name:string,video:boolean,destination?:{origin:string,device:string},project?:boolean})` returns the same response shape as `api`. Set `project:true` for a private original. This requires a reviewed destination and ignores `ttl`. A public render uses the default `project:false` and requires an expiry. Always pass the configured origin and current 16-character device ID in `destination`. Older callers without a destination can only send public renders directly to the connected server. Progress events use `upload-progress` with a number from 0 to 1.
* `download_project({id:string,origin:string,device:string})` returns an absolute path to a new private work file. Call `persist_work` when keeping the local original or `work_remove` when abandoning it. Rust requires a complete 200 response from `GET /api/projects/ID/source`, a 16-byte to 4 GiB content length and matching headers for PNG, JPEG, WebP, MP4, MOV or WebM. The name is generated locally. A cancelled or failed transfer removes its partial file.
* `cancel_upload()` cancels the active native upload or private source download. The two commands share one transfer slot. Finish or cancel the current transfer before reconnecting.
* `save_file({path:string,name:string})` native user save dialog, copy file from approved work dir to picked destination, return boolean false if dismissed. `copy_link({text:string})` copy plain string to clipboard, `copy_image({path:string})` copies PNG. `open_link({url:string})` open user requested http(s) links in browser. No shell access.
* `invoke<void>('pin_image', await png.arrayBuffer())` accepts only rendered PNG bytes from the main window. Each read-only pin gets a unique, memory-backed local URL. Its webview has no application commands or plugin capabilities and receives no project path. The limit is two pins, up to 24 MiB and 24 × 1024² pixels each, 32 MiB and 32 × 1024² pixels total. Closing the window releases its snapshot. The user must pin again to update the preview.
* Native previews use `convertFileSrc` within the allowed `work` and `projects` directories. Uncommitted work files older than seven days are eligible for cleanup. Pin the source before committing the project metadata to IndexedDB.

### Optional desktop ChatGPT connection

These commands use [local account storage and a direct connection to OpenAI](desktop-ai.md). They run separately from the server API and pairing session.

* `assistant_status()` reads local state. The result is `{available, connected, sharing, nickname?, selected?, profiles, usageUrl}`. The three flags are booleans. Each profile has a local string `id`, a display `nickname`, and the two flags `connected` and `sharing`. Check `sharing` before offering suggestions.
* `assistant_connect({profile?:string})` connects the active registration, selects a saved profile by its local ID or adds an account with `profile:'new'`. It returns the fresh status. Sign-in requires an explicit user action.
* `assistant_disconnect()` signs the selected profile out and returns the fresh status. If it reports a remote revocation warning, refresh local status because the local credentials have already been cleared.
* `assistant_plan({cues,instruction})` accepts up to 3,000 ordered lines of `{start:number,end:number,text:string}` and an instruction string. Times are seconds. Lines are limited to 512 characters and the instruction to 1,000. The combined serialized input limit is 512 KiB. It returns up to eight `{title:string,start:number,end:number,reason:string}` suggestions for review.
* `assistant_cancel()` stops a pending sign-in listener or suggestion stream. An in-progress refresh still completes to keep rotating credentials consistent. `assistant_manage_usage()` opens the fixed ChatGPT usage settings page.

### Project and storage routing

The JSON bridge allows specific methods on config, library, pairing, devices, reports, public feedback and upload management. Cloud UI routes also include `GET /api/projects`, `GET/PATCH/DELETE /api/projects/ID`, `GET /api/projects/ID/thumbnail`, `POST /api/projects/ID/transcript`, `POST /api/projects/ID/plan`, `POST /api/assist/plan`, `GET/POST /api/keys`, `DELETE /api/keys/ID` and `GET /api/uploads`. IDs use URL-safe letters, digits, hyphens and underscores. Device IDs have 16 characters, and project, key, upload and ticket IDs have 22. Binary source and storage ticket requests are available only inside the transfer handlers.

For a reviewed destination, Rust reads the connected server’s `GET /api/config`. If direct storage is missing or disabled it streams the original bytes to `POST /api/uploads?kind=image|video&ttl=SECONDS` or `POST /api/projects?kind=image|video`. Otherwise it requests a size-bound ticket from `POST /api/storage/tickets` with `{purpose:'media'|'projects',bytes:number}`. The resulting signed URL must match the configured storage origin. HTTPS is required except when both server and storage are on loopback.

The signed PUT sends `application/octet-stream` with the exact content length. It never uses the app session cookie, device ID, title or authorization headers. Neither redirects nor storage-issued cookies are followed. Once the object is staged, Rust appends `&ticket=ID` to the corresponding upload or project endpoint and sends a bodyless POST to Stillcut. The Stillcut API receives the reviewed device in `X-Stillcut-Device` and the base64url-encoded UTF-8 title in `X-Stillcut-Name`. File paths remain local.
