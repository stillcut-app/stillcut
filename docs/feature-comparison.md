# Capture tools and compatibility

These are workflows Stillcut supports today. The links describe the products that inspired them. The last column names differences that matter when moving a library or choosing a recorder.

| Workflow and reference | In Stillcut | Boundaries |
| --- | --- | --- |
| [Lightshot](https://app.prntscr.com/en/index.html) area selection, markup and links | Draw an area, move or resize it and annotate in place. Copy a PNG, save a file, edit or publish. From project details, Find similar ranks local thumbnails by their color and edges. | Similarity search stays on your device. It does not submit screenshots to a web image index. Public links need your server. |
| [Shotbase](https://shotbase.com/) design and motion | Switch a screenshot to Motion, add timed text, keyframed zoom, 3D perspective and blur, then publish as a short movie. Save a look or set a default style, name prefix, tags and watermark. The extension supports long pages and multiple viewport sizes. | Title and tag rules are deterministic. System wallpaper availability depends on your installed files. Web-page capture needs the browser extension. |
| [ShotX](https://shotx.app/) delivery presets and private text | Choose the next action before capture, then override it in the selection toolbar. Review possible private text on desktop and add solid masks. Use your own storage and domain. | Detection can miss private content. Check each region before sharing. Third-party Imgur accounts and saved service credentials are not transferred. |
| [ShotX on Linux](https://shotx.vedeshpadal.me/) measurement and capture | Start a timer, draw numbered steps, inspect individual pixel values, measure distance and export a GIF. Windows and Linux can use Tesseract for local text recognition. | Window selection and click effects depend on the display server. Wayland grants access through the compositor. |
| [ShotX for macOS](https://stelixxlabs.com/apps/shotx/faq) OCR and QR workflows | On Mac, use Apple Vision to copy screenshot text. Read a QR code from a rendered frame without following its destination. Create a QR code for a preview or a direct link. | Text recognition varies with language and image quality. A QR code for localhost works only on the host. Pairing codes stay separate from public links. |
| [Cap](https://cap.so/) and [Studio Mode](https://cap.so/docs/recording/studio-mode) | Record to local storage, keep an editable pointer path, adjust volume and motion, trim, split, make independent clips and apply subtitles. Publish a guide with reviewed chapters, a searchable transcript and timestamped feedback. | Optional auto-upload starts after capture finishes. The camera overlay is composited into the recording. It is not a separately movable track. Import rendered Cap media, not an entire proprietary edit graph. |

## Check a workflow

- [Desktop capture](desktop.md) covers macOS, Windows, Linux on X11 and Wayland. [Encoder setup](encoder.md) describes the external FFmpeg requirements. The browser asks for a source on each take. A phone can import its own system screen recordings.
- [Screenshot inspection](pixels.md), [text recognition](read-text.md), [wallpapers](native-wallpapers.md) and [the extension](extension.md) have separate platform notes.
- [Editor](editor.md), [clips](clips.md), [GIF](gif.md) and [codec fallbacks](codecs.md) describe which edits are saved in a project and which are baked into an export.
- [Import](imports.md) covers downloaded Loom media and captions, rendered Cap projects, opt-in recovery of unedited screen takes, folder and ZIP import, duplicate detection and skipped files. Permissions, comments, analytics and private service sessions are outside the transferable data.
- [Self-hosting](self-hosting.md), [API](api.md) and [updates](updates.md) describe storage, pairing, direct uploads and release distribution. Server transcription and edit suggestions start disabled. [Desktop provider access](desktop-ai.md) is optional.

Stillcut has its own interface, logo, illustrations and implementation. See [credits](credits.md) for third-party code and artwork.
