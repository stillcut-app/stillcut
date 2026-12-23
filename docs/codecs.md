# Editing and exporting on devices with limited codecs

Open the recording in the editor and try **Export → WebM** if MP4 is unavailable. WebM keeps the edits and sound. For a link, use **Share link**. The server accepts either edited transfer format and prepares an MP4 for playback. The download stays on the device. Preparing a link does not upload the file until the share is confirmed.

| Destination | Preferred output | Additional routes |
| --- | --- | --- |
| WebM file | VP9 or VP8 video with Opus audio | Local VP8 keyframes and software Opus, then the platform recorder if needed |
| MP4 file in a browser | H.264 and AAC | Platform MP4 recorder when supported. If unavailable, choose WebM. |
| MP4 file in the Windows or Linux app | H.264 and AAC | Desktop FFmpeg can transcode a locally edited WebM to MP4 |
| Shared video | An edited MP4 or WebM | The server prepares a fast-start MP4 and a preview image |
| WebP screenshot or frame | Browser WebP writer | Bundled libwebp keeps the transparent background on devices that return PNG for WebP requests |
| Original file | Source bytes | Available for an untouched recording at its original size, frame rate and quality |

Choosing MP4 for a local file never saves a WebM under an MP4 filename. Only a caller that can finish transcoding can request a WebM intermediate. The engine exposes this explicitly through `forNativeMP4` and `forShare`. If a recording has no audio or every clip is muted, the offline exporter omits the audio track.

## What the device needs

The recording must play in the system media element. A browser may support playback while lacking the corresponding [WebCodecs encoders or decoders](https://mediabunny.dev/guide/supported-formats-and-codecs). The editor can use a separate, muted player to seek each requested frame in that case. Its playback clock and the editor's playhead are independent. If the source itself cannot open, install the platform's media playback components or import a compatible copy. On Linux, check the GStreamer codecs available to WebKitGTK. The system AAC decoder is still required for AAC input.

Camera moves, framing, crops, permanent redactions, annotations, captions and the cursor go through the same renderer as the main export path. The software encoder receives only the flattened canvas. No raw source frame or original audio track is sent to a worker, a transcoder or a server during local encoding. The local project retains the source so edits can be undone. An earlier unedited upload remains separate.

Use **720p** and **24 or 30 fps** for long edits on modest hardware. The compatibility routes support up to 60 fps. Higher rates require a complete supported WebCodecs path. A software WebM can be larger than the bitrate estimate because each frame is independently decodable. Compression changes its per-frame quality. A recorder-based export needs the editor to stay visible and its actual frame rate depends on playback performance.

## How the offline path works

- The engine chooses video and audio codecs independently. Working native components remain available even if a different component is missing.
- WebM video can use a lossy WebP writer. Each such image contains a VP8 keyframe. The writer validates its dimensions and frame header, drops the image container and metadata, and writes the frame into WebM at the timeline timestamp. If the platform cannot produce lossy WebP, a local module worker runs the bundled [libwebp encoder](https://www.npmjs.com/package/@jsquash/webp/v/1.5.0). Restricted WebViews can run the same code on the main thread.
- Audio uses the normal 48 kHz stereo mix, including clip order, time ranges, speed, volume and mute. Without a matching AudioDecoder, mono or stereo Opus is decoded packet by packet. AAC packets go through Web Audio in windows of about four seconds with a short overlap for decoder priming. The mixer can combine up to eight tracks. It does not allocate an audio buffer for the full recording.
- Without an Opus AudioEncoder the local [libopus binding](https://www.npmjs.com/package/libopus-wasm/v/0.4.1) writes 20 ms packets and accounts for encoder delay. If the system recorder is used, Stillcut checks that an expected soundtrack actually has an output track.
- Only one raw frame is sent to the VP8 worker at a time. Canceling an export stops the worker, releases the isolated player and discards incomplete output. The output itself still needs storage proportional to its encoded size.

The software modules ship with the application. No network codec service or cross-origin worker is required. Vite emits the codec worker and its WebAssembly file under the hashed asset directory. The service worker caches these with the installed shell. A self-hosted reverse proxy should preserve the application's content security policy, including `'wasm-unsafe-eval'` for local WebAssembly compilation, and serve `.wasm` as `application/wasm`. JavaScript `'unsafe-eval'` is unnecessary. The generated third-party notices include the wrapper and native codec licenses.

## Verification

Run the following sequentially from the repository root with FFmpeg, ffprobe and the corresponding Playwright browser installed.

```sh
npm run check:web
STILLCUT_ENGINE_BROWSER=chrome node tests/weak-codecs.mjs
STILLCUT_ENGINE_BROWSER=firefox node tests/weak-codecs.mjs
STILLCUT_ENGINE_BROWSER=webkit node tests/weak-codecs.mjs
```

Each check builds a temporary production engine bundle and serves it locally with a restrictive content security policy. It disables WebCodecs, MediaRecorder, canvas stream capture and platform WebP writing. The inputs are synthetic clips with two audio frequencies. FFmpeg independently checks frame count, duration, crop, reordered cuts, mask color, caption timing, speed, relative volume and silence. It also checks transparency and mask color in an extracted WebP still. The test covers cancellation, native and share transport, explicit format errors, the worker and the inline writer. The WebKit test uses Playwright's runtime and does not stand in for every distribution's WebKitGTK plugins.

After rebuilding the server and production web bundle, run `node tests/offline.mjs` in Chrome or Chromium. It tests a real MP4 export, forces the software path for an audible WebM download while offline and checks that a waiting app update leaves the original shell available.
