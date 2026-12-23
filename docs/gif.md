# Export a looping GIF

Open a recording in Stillcut or switch a screenshot to **Motion**. Choose **Export → Download → Format → GIF**. In the desktop app the first option is **Save file**. Choose the size, frame rate and color count, then select **Export GIF**.

The GIF follows your edited timeline, including trims, clip order, speed, crop, background, masks, annotations, captions, cursor effects and zooms. It loops continuously without audio. Any transparent canvas areas use a white background. Use a solid redaction over sensitive details and review the exported file before posting it.

| Control | Effect |
| --- | --- |
| Resolution | Fit the composition within 480, 720 or 960 pixels on its longest edge. The picker shows actual dimensions, keeps the aspect ratio and never enlarges a smaller source. |
| Frame rate | 15 fps keeps most screen demos compact. Choose 24 fps for smoother movement. |
| Colors | Use up to 64 colors for a small UI clip, 128 for a balanced result or 256 for detailed imagery. Smooth gradients may show visible bands. |

GIF export saves a file locally. **Share link** switches to the video sharing flow, which prepares an MP4. Selecting **Download** or **Save file** again restores the GIF settings. GIF encoding never uploads the capture.

Choose **Cancel** while processing to discard progress and keep your settings. The encoder stops at 96 MiB of compressed output. If that happens, trim the clip or reduce the dimensions, frame rate or color count. For long captures or full-screen video, MP4 will usually be smaller.

## Implementation

The desktop and browser editors share the same [compositor](../web/src/engine/renderer.ts). Only finished frames reach the [GIF encoder](../web/src/studio/gif/codec.ts). The original capture never enters a palette or a delta frame directly. On supported devices, MediaBunny decodes the retained frames at their source timestamps. Other devices use a second muted video element and seek without moving the editor playhead.

The editor bundles the MIT-licensed [gifenc](https://github.com/mattdesl/gifenc) library locally. A worker accepts one frame at a time. Webviews that restrict workers run the same codec in the editor and yield between batches. Identical frames extend the previous delay. Small changes use transparent pixels to retain the unchanged part of the previous edited frame. The first frame always covers the canvas. The [GIF89a delay field](https://www.w3.org/Graphics/GIF/spec-gif89a.txt) uses hundredths of a second, so the exporter rounds the cumulative clock to avoid accumulating timing error.

## Verification

With the production frontend and Rust server built, install Playwright's browser, FFmpeg and ffprobe, then run `node tests/gif.mjs`. The test uses synthetic local inputs. It checks cancel and retry, worker fallback, repeated frames, timing, looping, mobile layout and local downloads. FFmpeg decodes every exported frame to check a solid privacy mask. Set `STILLCUT_SCREENSHOTS` to capture the export dialogs.
