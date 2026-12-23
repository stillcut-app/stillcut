# Instant replay

Use the desktop recorder to keep a rolling history of **one display**. A saved replay becomes a local MP4 project in **Library → Clips**. The browser recorder only records after you start a regular capture.

## Save a moment

1. Open **Replay** on the desktop launcher. Choose a display, then choose 15 seconds, 30 seconds, 1 minute, 2 minutes or 5 minutes. Review the microphone and system audio controls. Each can include private conversations.
2. Open **Replay options** to choose the capture resolution and frame rate. Higher values can increase processor, battery and disk use. If you see dropped frames or a short buffer, start with 1080p at 30 fps.
3. Choose **Turn on replay**. If your OS presents a picker, approve just the intended display. The counter shows how much footage is currently available. Starting replay never recovers activity that happened before you turned it on.
4. Choose **Save replay** or press **⇧⌘7** on Mac or **Ctrl + Shift + 7** on Windows and Linux. You can [change these shortcuts](shortcuts.md). With replay off, the save shortcut opens its controls. An optional toggle shortcut can turn off an active replay.
5. Find the new clip under **Library → Clips**. Trim either end, cover private information and review the audio before sharing. Saving a replay keeps the recorder running. **Turn off replay** discards the unsaved history. Quit also stops replay.

## What gets kept

- Replay does not auto-upload clips. A saved clip stays on this device until you explicitly upload or sync it. Deleting a collection does not delete the clip. Delete a saved project through its project details.
- The active buffer uses temporary encoded files under the desktop app’s local data directory. They are subject to the permissions and disk encryption of your device. They are not encrypted separately by Stillcut. Unsaved segments are removed on stop. Interrupted sessions are cleaned up on a subsequent start.
- The target is the selected duration or **512 MiB** of retained segments, whichever comes first. The in-progress segment, saved projects and segments held for an ongoing save need additional space. The storage setting for the server does not control this local buffer.
- A clip can be shorter than requested while buffering, under disk pressure or at a segment boundary. The last part of a second or a partial segment can be omitted to avoid recording events after the save request. Wait for the save to finish before starting another.
- Completed clips have a local receipt until the library acknowledges them. Reopening the app can finish indexing an already saved clip after an interruption.

## Capture support

macOS uses ScreenCaptureKit and AVFoundation. Windows and Linux require a working [FFmpeg encoder](encoder.md). Source and audio options depend on the platform and permissions. Replay does not track individual clicks or record a camera layer. Turn replay off before starting a regular recording or changing its capture source. You can still take screenshots while it runs.

If the shortcut only works from the app window, see [shortcut scope](shortcuts.md#where-the-keys-work). On Wayland, a compositor may restrict global shortcuts or require a new display choice. A desktop portal with a working screen stream is necessary for screen recording there.
