# Editor and export engine

Stillcut draws edits on the device. Opening the editor and changing a project does not upload the source. Save the original when you want the unedited file. Export a still to flatten the visible frame and its annotations, or export motion to apply the selected cuts, camera movements, text and audio settings.

**For private content, use the opaque redaction tool.** Pixelation leaves a low resolution version of the original visible. The renderer masks sensitive pixels before downscaling or sampling a mosaic, then draws each cover over the other annotations. A redaction applies to the whole timeline at a fixed source position. Check the full video if the sensitive content moves. The local project retains the original so you can still undo edits. An earlier share link or an unedited auto-upload remains a separate copy.

## Camera motion blur

Set motion blur from 0 to 100%. The default is off, including on projects created before this control existed. Try 35% and scrub through the first half of a zoom. Increase the amount for a softer move, or shorten the easing time for a faster one. Pausing mid-move shows the effect at that instant. An instant cut, a held zoom or footage moving under a stationary camera stays sharp. Captions, watermarks and the backdrop stay separate from the moving image.

The amount is saved with the project. Preview, video exports and frame grabs use the same camera velocity at a given timeline position. Full strength corresponds to a shutter of up to 1/60 of a second, independent of the frame rate. A travel limit keeps short, fast moves readable. Stillcut samples the current cropped, masked image at nearby camera positions, so no pixels from a previous clip, a trimmed part of the recording or an earlier version of the edit contribute to the blur. Moving an opaque cover can soften its edges without recovering the hidden pixels.

## Renderer

- `web/src/engine/model.ts` defines the persisted project. Clip in and out points are seconds in the original file. Captions and zooms use seconds in the edited timeline. Crop and mark coordinates are fractions of the uncropped source. Captions are anchored to the finished composition.
- `geometry.ts` computes the dimensions and perspective transformation used for rendering and hit testing. The same projection and its inverse keep pointer placement aligned after cropping, tilt and zoom.
- `preview.ts` uses the HTML media decoder as the playback clock. The preview resizes to the viewport with a 1920-pixel long-edge cap. Idle previews stop scheduling frames. Scrubs are coalesced with the browser's paint cycle.
- `renderer.ts` composites the source and marks with Canvas 2D. Tilt or active motion blur can allocate a WebGL surface on demand. A software fallback projects smaller tiles if GPU compositing is disabled. Still-image textures and stationary backdrops are cached while the playhead moves.
- `camera-blur.ts` computes a per-pixel motion vector from the projected camera poses. A single WebGL pass samples the redacted plane more densely where travel is greater, with at most 13 taps for preview and 25 for export. The Canvas fallback blends a smaller number of poses. Preview and export share the motion path, with some difference in edge smoothness across backends. Both paths reuse their surfaces. A still camera bypasses this pass entirely.
- `motion.ts` loads [Mediabunny](https://mediabunny.dev/guide/writing-media-files) on demand for local [WebCodecs](https://developer.mozilla.org/en-US/docs/Web/API/WebCodecs_API) export. The compositor reuses unchanged frames at higher output rates. Frames are closed after drawing. Encoders apply backpressure. The output stream writes into replaceable 2 MiB blob pages to avoid a growing contiguous output buffer. The finished file still occupies browser-managed storage proportional to its encoded size until the save or upload releases it.
- `audio.ts` mixes up to eight decodable tracks to stereo at 48 kHz. A rolling buffer keeps one input packet per track and a 4096-frame output block. Speed changes also change pitch. Some platform players preview only the first audio track, even when both microphone and system audio are present in the exported mix.
- `decoder.ts` reads local desktop media with a length request and bounded byte ranges. This avoids treating a partial response from the Tauri asset protocol as the whole file.

## Playback timing

The playhead, camera and timed text use the browser animation timeline where possible. During playback the live scene keeps the protected source and background on separate surfaces. It animates the projected plane without re-decoding a video or repainting a large static screenshot on every display refresh. Time comes from the media clock. Seeking, buffering, speed changes, stopping and resizing resynchronize the presentation. Camera keyframes are refined until their interpolated corners follow the export projection within a subpixel error budget.

The editor uses the shared canvas renderer for motion blur and shots outside the live scene’s geometry, layer and memory budgets. The source refreshes when the decoder delivers new frames. A 24 fps movie still contains 24 source frames per second. Its zooms and playhead can move more frequently. The OS, WebView, display, foreground status and power settings can all limit refresh. No export or capture frame rate setting forces the compositor to run faster.

Run `npm run test:playback` to compare callback intervals with the same browser at rest. The test samples the actual playhead and projected layer in the website demo and standalone editor. Run `node --experimental-strip-types --test tests/live-camera.test.mjs` for geometry tests at a range of simulated refresh intervals. Those samples are separate from physical display measurements.

## Compatibility

The editor supports PNG, JPEG and WebP still export when available in the local browser. PNG and WebP can retain transparent backgrounds. JPEG and motion output use white under transparent regions. The renderer limits stills to roughly 16.8 megapixels and motion to 4K pixel count, fitting ultrawide captures within the same budget. Video dimensions align to an even pixel grid.

Motion formats depend on installed media codecs. MP4 uses AVC and AAC through WebCodecs. WebM uses VP9 or VP8 and Opus. Where a requested encoder is missing, Stillcut attempts a real-time [MediaRecorder](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder) export in that format. Keep the editor visible for real-time export. If that path is also unavailable, choose the other format or a smaller resolution. A failed export does not replace the original. Shared videos pass through the server's MP4 processing.

## Verification

Run the following from the Stillcut directory after installing dependencies. Browser checks use one browser per process and synthetic fixtures. They do not request the user's screen or microphone. FFmpeg and ffprobe must be in PATH.

```sh
node --test --test-concurrency=1 tests/engine.test.mjs
npx playwright install webkit chromium --only-shell
STILLCUT_ENGINE_BROWSER=webkit node tests/engine-browser.mjs
STILLCUT_ENGINE_BROWSER=chromium node tests/engine-browser.mjs
STILLCUT_ENGINE_BROWSER=chrome node tests/engine-browser.mjs
```

The Chrome case uses a locally installed Google Chrome and emulates the desktop byte-range cap with a media file larger than 2 MiB. The integration checks decode exported media using FFmpeg, test cuts and clip order by frame color, check the two mixed audio frequencies before and after a speed change, and check silence in a muted clip. A privacy check renders two inputs differing only under an opaque mask and compares every output pixel after an overlapping mosaic, crop, tilt and zoom with the shutter off and at full strength. Line patterns measure blur at the moving edges and stationary center. The test counts source reads and swaps the source in place to catch stale frames.

Set `STILLCUT_ENGINE_LIVE=1` to generate a real MediaRecorder capture from a synthetic canvas and exercise both encoding paths. Set `STILLCUT_ENGINE_BENCHMARK=1` for a timed 60-frame export at 720p. Set `STILLCUT_ENGINE_FRAME` to an output PNG path to keep a synthetic preview for visual inspection.

To check the desktop asset protocol and actual webview, run the following after desktop build prerequisites are installed. This creates a separate test profile, exports a masked PNG, cancels an active encoding job and decodes a new MP4 made from reordered source ranges.

```sh
fixture_dir="$(mktemp -d)"
export STILLCUT_RENDER_FIXTURE="$fixture_dir/engine.js"
node tests/engine-bridge.mjs
node desktop/tests/bridge.mjs
rm "$STILLCUT_RENDER_FIXTURE"
rmdir "$fixture_dir"
unset STILLCUT_RENDER_FIXTURE
```

For a long input, set `STILLCUT_RENDER_VIDEO` to an absolute path to a synthetic H.264/AAC MP4 in the system temporary directory. Files of at least ten minutes trigger a 12-second composition with cuts from the end, beginning and middle. The check counts requested ranges in the offline decoder separately from browser playback.
