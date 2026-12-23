# Read text from a screenshot

Open a screenshot in the Stillcut desktop editor. Finish cropping or redacting it, then choose **Read text** beside **Crop**. The editor renders the current static composition at its normal PNG export resolution, including applied masks, annotations and framing. Zooming the editor window does not reduce recognition quality.

- **macOS** uses [Apple Vision](https://developer.apple.com/documentation/vision/recognizing-text-in-images) with automatic language detection. No separate OCR package is required. If the accurate model fails and there is time left, Stillcut tries Vision’s [faster model](https://developer.apple.com/documentation/vision/vnrecognizetextrequest/recognitionlevel) once. This fallback supports fewer languages and can miss characters.
- **Windows and Linux** ask for confirmation each time before using a local [Tesseract](https://tesseract-ocr.github.io/tessdoc/Installation.html) executable. Install a trusted copy with English language data. Make `tesseract` available on the desktop app's PATH or use the standard `%ProgramFiles%\Tesseract-OCR\tesseract.exe` location on Windows. Restart Stillcut after installing it. On Debian, the packages are `tesseract-ocr` and `tesseract-ocr-eng`.

Check the result and correct any mistakes. Use **Copy text** for everything or select words and use **Copy selection**. The text is editable and keyboard shortcuts work in the text field. Close the dialog to discard the result. If text is small, angled or surrounded by unrelated elements, crop tightly and try again. Confirm numbers and punctuation against the image before relying on them.

## Find private text

1. In a static desktop screenshot, choose the shield beside **Read text**. Choose **Scan screenshot** on Mac or **Use Tesseract** on Windows and Linux. This starts one local scan of the current composition.
2. Review the proposed masks. Stillcut looks for email addresses, phone numbers and possible payment card numbers. It does not verify accounts. Hover over a suggestion or focus it with Tab to locate it. **Show text** reveals the image before the suggested masks. Existing edits remain in place.
3. Keep only the suggestions you want. Choose **Wider** for extra padding. Return to **Show masks** to check the result, then choose **Apply**. **Undo** reverses the batch in one step. Cancel leaves the image unchanged.
4. Inspect the exported image at full size before sharing. Recognition can miss text and flag unrelated numbers. Check rotated, small and partly hidden text especially. Cover omissions with **Hide permanently on export**.

The review uses [Vision word bounds](<https://developer.apple.com/documentation/vision/vnrecognizedtext/boundingbox(for:)>) or [Tesseract TSV word boxes](https://tesseract-ocr.github.io/tessdoc/Command-Line-Usage.html). These positions are approximate. Stillcut pads each suggestion, maps it through the current crop and transforms, then checks the rendered pixels in the detected box for opaque coverage before applying. If a box overlaps a frame, background or other layer that a mask cannot cover, edit the layer itself or crop the image. A successful check only covers the detected boxes. The scan accepts up to 2,048 words and shows up to 100 matches.

On Mac the review skips [automatic spelling corrections](https://developer.apple.com/documentation/vision/vnrecognizetextrequest/useslanguagecorrection) to preserve literal addresses and digit groups. Large images above 4,194,304 pixels use a [minimum text height](https://developer.apple.com/documentation/vision/vnrecognizetextrequest/minimumtextheight) of five pixels. Crop closely when checking dense pages or tiny labels.

Masks are editable project changes. **View original**, project backups and editable cloud copies can still reveal the original. Existing shared files stay as they were. To distribute a redacted image, check a new flattened export or a new share link. Review again after any changes, especially before using a still in a motion project.

## What stays local

Recognition starts only on request in the desktop screenshot editor. Stillcut never reads your clipboard, takes another screenshot or sends recognition input to a remote service. It passes the edited PNG to the native command in memory. Tesseract receives the bytes through [standard input](https://github.com/tesseract-ocr/tesseract/blob/main/doc/tesseract.1.asc) and returns text or tab-separated word boxes on standard output. Use a trusted local executable because it can see these pixels. The library stores applied masks as ordinary annotations and discards recognition results. Existing settings for saving and sharing captures still apply to the capture itself.

Use solid redaction to hide sensitive information before recognition. Text overlays, light blurring and pixelation may leave information readable. Explicitly copying text places it on the operating system clipboard, where clipboard history and device synchronization settings may apply.

The browser editor, original-file viewer and motion editor do not invoke OCR. The desktop bridge accepts one still PNG at a time, up to 16,777,216 pixels, a maximum side of 16,384 pixels and 68 MiB encoded. The result is capped at 64 KiB of UTF-8. Closing the dialog discards pending results. Native processing can finish in the background. The caller times out after 30 seconds.

## Verification

```sh
cargo test --locked --manifest-path desktop/Cargo.toml read_text
node --test --test-concurrency=1 tests/private-text.test.mjs
```

The tests synthesize the input in memory. They cover invalid input, dimensions and Unicode output bounds. On macOS they also send a blank image and a generated **HELLO** label through Vision. Test images use the same one-at-a-time processing and timeout as the editor. On a Windows or Linux machine with trusted Tesseract and English data installed, opt into that engine's test separately.

```sh
cargo test --locked --manifest-path desktop/Cargo.toml tesseract_reads_a_synthetic_label -- --ignored
```

For a manual check, create a synthetic image containing `demo@example.org` and an unrelated heading. Add a frame, rotate slightly, and run **Find private text**. Check cancellation, then apply one mask and use Undo and Redo. Confirm that **Read text** on the edited image recognizes only the visible heading. Copy a selection, close the dialog and verify the source remains unchanged.
