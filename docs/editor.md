# Edit a capture

Open a project from **Library**, import a file, or choose **Try the sample project**. Rename it in the header. **Done** saves the editable project and returns to the library. Edits are saved on this device as you work. A project you opened from your private cloud library can also sync back to the server. [Learn how private projects work](self-hosting.md).

## A still image

1. Use **Static** to work on a screenshot or a frame of a movie. Choose **Crop**, adjust the edges, then apply the crop. To inspect the source, choose **Export options → View original**.
2. Select a tool along the bottom to draw an arrow, label a step, add text or highlight a detail. Drag on the image to draw. Use **Select** to reposition a mark. A numbered marker helps explain a sequence without covering the controls.
3. Use **Hide permanently on export** to cover sensitive details. Check the exported image at full size. The original, editable project and any private backup still contain the underlying pixels. Share the rendered version when you need the original to stay private.
4. Choose **Copy** or use the save shortcut for a PNG. The desktop app can also pin an image above other windows from **Export options**. Choose **Share** to review a link before publishing.

## Frame and background

In the inspector, choose **Window frame → Browser**. Pick a [browser style](browser-frames.md), enter an address and select light or dark controls. The address is display text. Stillcut never loads the displayed site. **Minimal** returns to the plain address bar. The frame, title, padding, corner radius and theme are editable. A narrow source crop uses compact controls, even in a large preview. A small preview preserves the controls of a wide source.

Use **Background → Wallpaper** for the [installed system gallery](native-wallpapers.md) or choose **Image** for a personal picture. To quickly apply a design to a screenshot, see [Templates](library.md).

## A recording or animated screenshot

Use **Motion** to animate a still or edit a recording. The bottom track contains the source clips. The other tracks control zooms and timed text.

1. Drag the playhead to scrub. Drag the edges of a clip to trim it. Split at the playhead to remove a middle section, then select that section and press Delete. Undo restores it.
2. Press **Z** to add a zoom. Choose a focus point in the preview and adjust the scale and easing. Drag the segment to move it, or drag an edge to change its duration. [Zoom on click](capture.md#zoom-to-a-click) can place moves while you record.
3. Press **T** to add timed text. For a spoken walkthrough, open [Clips](clips.md) to work from a transcript, select a range or add captions. Review spelling and sensitive information before sharing subtitles.
4. Use **Motion and audio** to adjust speed, volume and motion blur. Use **Cursor** for a pointer layer. A pointer already recorded into the original pixels cannot be removed by changing an overlay.
5. Play the result and check each cut. **Export** offers formats and quality settings for the current project and device. **Share** creates an unlisted link after you confirm. See [sharing and revocation](sharing.md) and [GIF exports](gif.md).

## Shortcuts

Press **/** or **⌘/Ctrl + K** to find a tool anywhere in the full editor. You can also choose **Export options → Find a tool**. Try “volume”, “wallpaper” or “redact”. Use the arrow keys to select a result and press Enter to open it.

Use ⌘ on macOS and Ctrl on Windows or Linux. Single-letter tools apply while the editor has focus outside a text field.

| Keys | Action |
| --- | --- |
| ⌘/Ctrl + S | Save a PNG in Static or open export in Motion |
| ⌘/Ctrl + Shift + S | Open export options |
| ⌘/Ctrl + C | Copy a still when no text is selected |
| ⌘/Ctrl + Z, then Shift with the same keys | Undo, redo |
| V, P, A, R, O | Select, pen, arrow, rectangle, ellipse |
| H, N, T | Highlighter, numbered marker, text or timed caption |
| Space | Play or pause when the canvas or timeline has focus |
| Left or Right, with Shift | Step by a frame, or jump one second with Shift |
| S, Z | Split, add zoom |
| Backspace or Delete | Remove the selected item |
| Escape | Exit the current tool or close a panel |

## Reusable looks

Open **Background** in the editor and select **Looks** beside its heading. Choose a tile to apply it immediately. You can try different looks while the gallery stays open. Use the back arrow to return to the individual controls. Undo restores the previous appearance in one step.

| Look | Appearance |
| --- | --- |
| Plain | No background, frame, padding, rounding, border or shadow |
| Paper | Warm white, subtle grain and a soft shadow |
| Mist | Pale blue gradient with a Mac window frame |
| Clay | Apricot gradient, rounded corners and a little grain |
| Slate | Graphite background and browser frame |
| Summit | Mountain wallpaper with a slight blur and a thin white border |

Looks work in both Static and Motion. They keep the project's crop, aspect ratio, position, tilt, frame title, watermark, annotations, privacy masks, sound and timeline intact. **Plain** clears styling while preserving these edits. To hide a sensitive frame title, clear the title under **Frame and shadow** before sharing.

### Save your own

1. Adjust the background, padding, corners, border, window frame and shadow.
2. Open **Looks**, select **Save**, give the look a unique name and choose **Save look**.
3. In another project, open **Looks** and choose the tile under **My looks**.

Use the three dots beside a saved look to rename it. Check **Replace with current settings** to overwrite its appearance with the current project's settings. The trash button asks for confirmation before deleting a look. Changing or deleting a saved look leaves previously styled projects as they were.

### Storage and privacy

The gallery stores your looks in the current browser profile or desktop app on this device. They stay available after restarting. Clearing site or app data removes them. Each thumbnail uses a bundled reference photo so recordings and screenshots stay out of the gallery.

When a custom background image is active, saving a look stores a copy of that image. Switching to a solid color or gradient before saving excludes the previous image. Applying a look copies the settings and any active background into the project. Syncing that project to your server includes the background. Public exports show the rendered result.
