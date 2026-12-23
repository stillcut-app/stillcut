# Inspect screenshot pixels

Open an image in **Static** mode in the web or desktop editor. Choose the pipette beside the dimensions in the bottom toolbar. On smaller screens the tool shows just the pipette. The dialog works on the current composition and leaves the project unchanged.

## Pick a color

In **Color**, move the pointer over the image, then click to keep that pixel selected. Click or drag again to move the selection. On a touchscreen, tap or drag. Choose a nearby pixel directly in the magnified grid for a finer adjustment.

The two copy controls write the displayed color as HEX or CSS RGB. Partially transparent pixels include alpha, for example `#08108080` or `rgba(8, 16, 128, 0.502)`. The checkerboard behind transparency and the tool's markers never enter the sampled color. You can also select the value by hand.

## Measure distances and areas

- **Ruler** measures the straight-line distance from one pixel center to another. Drag between two points or tap the two ends in turn. The result uses at most two decimal places. The smaller figures show the signed horizontal and vertical differences.
- **Rectangle** shows the width and height in pixels, including both endpoints. A rectangle from (0, 0) to (3, 4) spans 4 × 5 pixels. The ruler measures 5 pixels between the same points.
- Switch between these two modes to keep the endpoints. Drag either handle to reposition it. Select **Start** or **End** to adjust one point with the grid or coordinate fields. Choose the copy button beside the result to copy the measurement.

## Keyboard and coordinates

Tab to the screenshot or the magnifier. Use the arrow keys to move one pixel at a time, or hold Shift to move ten. In a measurement mode, press Enter to set the current point as the start and move the endpoint with the arrows. The X and Y fields accept exact pixel coordinates. The upper left pixel is (0, 0). X increases to the right and Y increases down. Escape closes the dialog.

## Image quality and privacy

The inspector uses the same local compositor and original-resolution size limits as PNG export. It measures the rendered crop, background, frame, text, applied masks and other visible edits. The displayed project dimensions are the reference, independent of browser zoom, screen scaling or a resized editor. JPEG compression and resizing a later export can change colors and dimensions.

The inspector renders a single still image. Each move samples a 15 × 15 grid from that canvas. It never requests screen or camera access, reads the clipboard or sends pixel values to a server. Choosing a copy button writes to the system clipboard, where history or synchronization settings may apply. Close the dialog to release the image and selection. Existing saves and share links are unchanged.

## Verification

Run the focused checks from the repository root. The browser check uses a built frontend and the test server, a generated PNG, a mock clipboard and a simulated desktop bridge. It also checks [private text review](read-text.md) on the bundled sample.

```sh
node --test --test-concurrency=1 tests/pixels.test.mjs tests/private-text.test.mjs
node tests/pixels.mjs
```
