# Capture controls

Stillcut has a compact recorder for native desktop and a web version that uses the browser’s built-in permissions. Photos, videos and screen captures can also be imported from the library.

## First desktop launch

The welcome screen offers a sample project, a short setup or **Skip**. The permissions step reads existing access and requests a permission only when you choose **Allow**. Microphone and camera are optional. If macOS blocks a source, choose **Settings**, enable Stillcut and return to check access again. Reopen Stillcut if macOS asks. On Windows and Linux, **On use** means your system handles the source when you use it.

Open **Settings → General → Review setup** to revisit permissions and shortcuts. Web users go directly to the library.

Open **Settings → General → Keyboard shortcuts → Edit** to [change the keys](shortcuts.md) and see their scope. On Wayland, bring Stillcut to the front and move focus out of text fields before using a shortcut. Other desktops also use this fallback if the system cannot register a global shortcut.

## Take a screenshot

Choose **Screenshot**. In the desktop app, click the source name to select a display or window. The illustration changes with your selection. On macOS, opening the recorder never asks for a screen image. Choose a preview explicitly. If the switch is on but capture fails, [refresh access for this copy](desktop.md#macos-permissions). **Use macOS picker once** opens Apple’s sharing panel only for this take.

In a browser, **Preview screen** and **Preview window** open the system source chooser. The browser controls which surfaces appear there. Use **Stop preview** to end an active preview.

- **Area** freezes the display. Drag to select, move the selection by dragging inside it and resize it with the handles. The selection label shows the resulting image dimensions.
- **Display** and **Window** take the selected image straight to your chosen next action.
- **Camera** takes a photo. Camera access needs your permission and a compatible browser or webview.

On Wayland, use **Show preview** to request a still explicitly. Opening options and coming back keeps the display selection without prompting again. If several displays are connected and the compositor has no clear primary display, choose one before capture. The system may ask you to confirm that display in its own picker. Choose the same one there. If a picker cannot confirm the source, Stillcut stops instead of recording a different screen.

In **Options**, choose a delay and the action to take when auto-upload is off. Open the editor, copy an image, or pick a save destination. Selection guides and the pixel-size label can be hidden. The action and display preferences stay on this device. Microphone and capture-source permissions are not requested just by opening Stillcut.

For fast local copies, choose **Area → Options → Copy on release** while auto-upload is off. Drag once with a mouse to put the crop on your clipboard. Hold Shift to review it first. Touch input always keeps the review step. The pixel magnifier shows a small patch and its position in the source image, even on a scaled display.

### Area shortcuts

| Control | Action |
| --- | --- |
| ⌘/Ctrl + A | Select the full source |
| Space while dragging | Move the box without changing its size |
| M | Toggle the pixel magnifier |
| L before drawing | Review the last area on a fresh capture of the same size in this window |
| Arrows, with Shift for larger steps | Move the selection by 1 or 10 source pixels |
| Alt/Option + arrows | Resize the right and bottom edges. Hold Shift for larger steps. |
| V, A, R, P, H, B, T | Move, arrow, rectangle, pen, highlight, redact, text |
| ⌘/Ctrl + Z, then Shift with the same keys | Undo, redo |
| ⌘/Ctrl + C or S | Copy or save the cropped and annotated image |
| Enter | Use the primary action shown in the selection toolbar |
| Escape | Close the palette or cancel the capture |

The solid rectangle tool permanently covers pixels in the rasterized selection. Highlighter and pen marks are not privacy controls. Check the image before sending a link.

## Record video

For activity that already happened, turn on [Instant replay](replay.md) in advance and use your [save shortcut](shortcuts.md). Replay stays local. Use Record for longer takes, camera overlays and click effects.

Choose **Record**, then choose your source. Click the resolution and frame rate to open recording options. A fresh setup uses 1080p and **Auto**. A manual selection stays on this device. The selected frame rate is a target. Actual dimensions, smoothness and compression depend on the source, platform and hardware.

- **Auto** follows the selected display. macOS, Windows and local X11 can request up to 120 fps through 1440p on high-refresh screens. A 4K target, remote X11 or an unknown refresh rate limits Auto to at most 60 fps. Wayland tops out at 30 fps.
- On Windows and X11, Auto also leaves room for software encoding. Select a manual rate to override this estimate. If the full screen exceeds 2560 × 1440 pixels, choose a smaller area to unlock rates above 60 fps. The recorder checks the area size when you finish selecting it. If motion stutters, try 60 or 30 fps. A slower display temporarily limits your saved preference.
- Web and camera recordings request up to 120 fps. The browser and camera negotiate the available rate. The small camera overlay requests up to 30 fps independently of the screen recording.
- **Video quality** sets encoder targets in the browser, for camera recordings, and on Windows and Linux. Choose **High** for detail, **Balanced** for everyday clips, or **Compact** for smaller files. Browser targets scale with the frame rate and output dimensions, including the selected area. For macOS screen recording, ScreenCaptureKit manages H.264 compression. Choose a lower resolution before recording or adjust quality when exporting in the editor.

### Zoom to a click

<p>
  <img src="images/native-video.png" width="31%" alt="Recorder with Zoom on click disabled">
  <img src="images/record-motion.png" width="31%" alt="Motion controls with a 2.25× zoom and 35 percent motion blur">
  <img src="images/record-cursor.png" width="31%" alt="Cursor controls with six styles and click indicators">
</p>

1. On macOS, Windows or local Linux X11, choose **Display** or **Area**. Turn on **Zoom on click** to capture left-click locations. Leave auto-upload off to review the take first.
2. Select **Adjust** or the zoom amount beside the switch. In **Motion**, set the magnification, duration, ease time and motion blur. Use **Preview** to try the move on a sample scene before recording. Static frames stay sharp.
3. In **Cursor**, choose whether to save pointer movement and draw it as an editable layer. You can change its shape, size, smoothing, halo and accent color. **Highlight clicks** adds a ring at each saved press.
4. In **Audio**, select microphone and system sound where available. Output volume adjusts the combined track in your edit. It leaves the original audio intact.
5. After recording, click a zoom on the timeline to adjust its focus, timing or scale. Delete a move with Backspace, or press **Z** to place one by hand. Manual zooms work with imported recordings and browser captures too.

### Stop and edit

1. Choose **Record screen** or **Record window**. For an area, draw your rectangle and select **Record area**.
2. On Mac, direct capture uses the selected source. Only **Use macOS picker once** opens the sharing panel. For a one-time display selection, confirm the display and wait for the countdown. Press Escape during the countdown to cancel.
3. Wait for the timer. On Mac, use the menu bar timer to pause, resume or stop. On Windows, use the tray icon. On Linux, reopen Stillcut for controls. A separate [shortcut](shortcuts.md) can stop the recording without showing the controls.
4. Choose **Stop**. The recording opens in the motion editor. Drag the playhead to a cut and press **S** to split the clip. Use **Undo** to put it back.

### Source and audio controls

- The screen, a window or a selected region can be recorded. An area capture waits for **Record area**.
- Microphone audio and system audio have separate switches when supported. In browsers, enable sound in the sharing prompt too. Availability varies by platform and chosen source. Stillcut shows a warning when a selected source has no audio track.
- On macOS and Windows, turn on **Microphone** and open **Recording options → Microphone input** to pick a device. On Windows, **System audio** includes every app and notification on the default output, even for a single window. See [Windows and Linux recording](desktop.md#windows-and-linux-recording).
- **Camera overlay** adds a circle to the bottom right of the video. On macOS, Windows and local X11, turn it on, choose a camera, then use **Record screen + camera** or the matching window or area button. The camera starts with the recording and stops during a pause. It stays off on the next take. Tray commands and shortcuts always start without a camera. On a Mac, wait for Stillcut to finish adding the overlay after you stop.
- A desktop overlay is part of the finished video and uses up to 60 fps for the screen. Microphone and system sound remain separate choices. If auto-upload is on, a successful take shares the video including your camera. Turn off auto-upload to review it first.
- The web recorder also supports camera overlays. Camera-only recording is available on compatible devices.
- **Show cursor** includes the pointer in the original footage. Some browsers and compositors control cursor visibility themselves.
- **Editable cursor**, **Highlight clicks** and **Zoom on click** start off. They work independently. An editable cursor stays out of the original video so you can restyle it later.
- Stillcut samples the pointer only while actively recording. It hides the editable pointer outside your chosen area and across pauses. It saves relative positions and timing, with no keyboard input or absolute desktop coordinates.
- Pause, resume, stop or discard from the visible controls. Available controls vary by build and platform. The desktop defaults are **⌘/Ctrl + Shift + 2** for an area screenshot and **⌘/Ctrl + Shift + 6** to start or stop recording. Another application or the OS may reserve a shortcut. Use the tray or launcher if that happens.

Keep the browser tab open while recording. A busy device or background tab can throttle composition, especially a camera overlay. In browsers without screen-sharing support, take a screenshot or recording through the device’s own controls, then choose the file in Stillcut. The available camera controls still work independently.

## Share deliberately

Auto-upload is a separate, explicit preference. When enabled, finishing a capture creates an unlisted link. Anyone with that link can access the file. **Edit**, **Copy image** and **Save image** in the area toolbar remain local alternatives. For an area capture, Stillcut exports the selected pixels, including any marks you made. It never uses the full frozen source as the upload when you select a region.

For automatic sharing, Stillcut renders the cursor effects, click zooms and volume you chose before recording. This can take extra time. You can work in the editor during upload. Edits you make after stopping stay in your project and do not change that upload. Leave auto-upload off to review or redact a take before sharing it.

## Implementation and verification

The selected display’s native preview is a single on-demand thumbnail. Desktop capture commands, session lifetimes and cache paths are handled by the Rust app. The web recorder uses the original video track for unmodified captures. Area recording rasterizes the selected region into a new frame before encoding. On compatible Chromium builds it uses an incoming frame stream, with a timed canvas fallback elsewhere. The microphone and source audio are mixed into a single track when both are available. Captures are stopped on completion, cancellation or unmount.

To verify from the project directory, install dependencies, FFmpeg and the desired Playwright browser. Run `node tests/capture-browser.mjs` for Chromium or `STILLCUT_CAPTURE_BROWSER=webkit node tests/capture-browser.mjs` for WebKit. Set `STILLCUT_CAPTURE_PREVIEWS` to an output directory for optional screenshots. Tests use synthetic video and audio streams. They decode a cropped recording, verify redaction, inspect frame rate requests and compression targets, and simulate Tauri commands. With the production web and server builds available, `node tests/onboarding.mjs` checks setup and permission handling using simulated platform responses. Hardware permissions, actual frame rates and OS capture still require device testing.
