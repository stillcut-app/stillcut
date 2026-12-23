# Stillcut launch film

**Four seconds** follows one recording from screen capture to the recipient’s player. The finished movie goes to [release/Stillcut-launch.mp4](../release/Stillcut-launch.mp4). It runs for 27 seconds at 1920 × 1080 and 60 progressive frames per second. It has a stereo instrumental score, with the entire story visible on mute.

The editable film is here. [Brief](BRIEF.md) · [Beat board and review](BEATS.md) · [Credits and limits](CREDITS.md)

## Rebuild

Start in the Stillcut repository root. Use the root project’s installed npm dependencies, current `web/dist`, the local Rust server in `target/debug/stillcut` or `STILLCUT_BIN`, FFmpeg with libx264 and AAC, ffprobe and a Chromium browser with H.264 playback. The capture defaults to installed Chrome on macOS. Build the web project and server as described in the [root guide](../README.md) if needed.

Install the two film-only dependencies in their own directory.

```sh
npm ci --prefix launch --ignore-scripts --no-audit --no-fund
```

Run each command from the project root and let each stage finish before starting the next one.

```sh
node launch/source.mjs
node launch/capture.mjs
node launch/music.mjs
node launch/render.mjs proof --verify
node launch/render.mjs preview --verify
node launch/render.mjs master --verify --poster 1329
```

1. The source generator makes an eight-second fictional Offtrail visit. Check `launch/.work/source-sheet.jpg`.
2. The capture starts a single headless browser, a temporary local server and a fresh library. It blocks other web origins and device capture. It imports the synthetic file, trims the range to 2–6 seconds, adds a zoom, sets the focus, applies a look and exports through Stillcut. It fetches the actual playback MP4 before closing the session. Check `plates.jpg` and `plates.json` in the same working folder.
3. The music script writes both original arrangements and separate music and contact mixes. Set `STILLCUT_SCORE=reed` when rendering to switch the arrangement. Rerun the music script after editing timing, notes or foley.
4. The proof covers six seconds across the trim, filmstrip and zoom. Compare `proof.mp4` and `proof-alternate.mp4` at matched loudness. The three `board-*.jpg` sheets show the full edit in miniature. Full-size stills are in `frames/`.
5. The preview makes both complete edits at 960 × 540 and 60 fps. Review the joins, muted story, ending and sound before running the full raster pass.
6. Master renders to a candidate file, runs the checks below and only then replaces the release MP4. All source media, plates, review frames and session-specific details stay under ignored `launch/.work/`. Keep that folder local.

The poster comes from the full-size compositor before H.264 compression. Use `node launch/render.mjs poster 1329` to recreate Stillcut-launch.webp separately, or add `--jpeg` for a JPEG. If a browser session has already completed and only its frame extraction needs to run again, use `node launch/prepare.mjs`.

## Check a change

```sh
node launch/render.mjs frame 0 30 220 522 744 997 1242 1560
node launch/review.mjs master
```

Choose any integer frame numbers from 0 to 1619. The review script decodes the final file and inspects every presentation timestamp, frame count, playback seeking, fast start, Rec. 709 tags, stereo AAC sync, loudness and black frames. It writes the report, contact sheets and a narrow-band mono listening copy in `launch/.work/review-master/`. The motion report highlights intervals for a person to judge. A small repeated movement can be deliberate.

## Edit

- [timing.mjs](timing.mjs) holds the shared picture and sound contacts and editorial lines.
- [source.mjs](source.mjs) builds the original Offtrail interaction and moves the two gondolas on their cable.
- [capture.mjs](capture.mjs) measures released controls and exports the example. Recapture after a product UI change. Inspect every measured crop before replacing the master.
- [film.mjs](film.mjs) directs the camera, focus and timeline. [camera.mjs](camera.mjs) and [stage.mjs](stage.mjs) handle native Skia rasterization, subframe exposure, optical text alignment, shadows and the FFmpeg pipe.
- [music.mjs](music.mjs) contains the instrument oscillators, notes, percussion, foley, mix and level checks.
- [render.mjs](render.mjs) and [review.mjs](review.mjs) build and inspect the chosen take.

The capture uses the release UI in a temporary environment. A new browser version or server build can change hint text, capture geometry, playback metadata and encoding. Hardware codecs and instrumented browser builds can differ between machines.
