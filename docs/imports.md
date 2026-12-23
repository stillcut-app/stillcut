# Import a library

Open **Import library** in Stillcut, or visit `/app?import=library` on your dashboard. Choose **Loom**, **Cap** or **Other**. Select individual files, a folder or a ZIP. You can also drop local files and ZIPs onto the dialog. For a folder with subfolders, use **Choose folder** where supported.

Stillcut reads the files you select. It does not sign in to a third-party account, fetch shared URLs or publish a batch. It can only bring across data included in your local export. Keep the original export until you have checked the imported projects.

## Import a ZIP without extracting it first

1. Select **Choose ZIP** or drop the archive onto **Import library**. Use an ordinary, unencrypted ZIP with stored or Deflate entries. You can include several separate ZIPs in a batch.
2. Keep each recording and its companion files in the same archive. Stillcut matches each ZIP separately, including subfolders. For files with repeated names like `Team A/Review.mp4` and `Team B/Review.mp4`, use a `Filepath` column with these relative paths in the CSV.
3. Check the names, archive paths and media sizes in the review. Uncheck any files to leave out. Stillcut reads the directory and matching metadata during review. It opens selected media one recording or image at a time after you choose **Import**.

The [ZIP reader](https://gildas-lormeau.github.io/zip.js/api/classes/ZipReader.html) runs locally. Stillcut checks the expanded size and CRC-32 of each file it reads before using the contents. A damaged companion appears under **Import notes**. A damaged recording is marked failed and other valid files can continue. Extracted paths are never used as filesystem destinations.

| Limit | When an export is larger |
| --- | --- |
| 10,000 ZIP entries per selection, including subfolders and hidden files | Choose fewer archives or split the export. |
| 8 GiB combined ZIP input and 8 GiB of declared expanded data | Import the export in smaller batches. |
| 512 MiB per archived recording or image | Extract the individual file locally and select the file directly. |
| 8 MiB per ZIP directory and up to 32 path components | Use a smaller archive or choose the extracted folder. |

Encrypted archives, symbolic links, unsafe paths and ambiguous names cause the affected archive to be skipped. Hidden files and macOS resource folders are ignored. ZIPs found inside a folder or another ZIP are never unpacked recursively. Select each ZIP directly. For a browser without native decompression, use the extracted folder. Choose a trusted local extraction tool for exports you know are safe. Stillcut never asks for an archive password.

## Prepare a Loom export

1. [Download your Loom videos as MP4s](https://support.atlassian.com/loom/docs/download-your-loom-video). Available downloads depend on your workspace and role.
2. Where available, [download SRT captions or copy a transcript](https://support.atlassian.com/loom/docs/loom-video-transcription-and-closed-captions). Save copied text in a UTF-8 TXT file. Give related files the same base name, such as `Welcome.mp4`, `Welcome.srt` and `Welcome.txt`.
3. If you have a [Loom engagement CSV](https://support.atlassian.com/loom/docs/engagement-insights-data-exports), include it alongside the files. Stillcut matches available rows by filename, video ID or unique title. When a Loom share URL is present it can supply the ID for matching, without opening the link. Titles and links can be missing from workspace reports.

The import keeps supported media and project metadata. View counts, comments, workspace members, sharing permissions, passwords and live Loom links do not transfer. A CSV on its own contains no video.

## Prepare Cap recordings

For the most reliable match, [export the finished video from Cap](https://cap.so/docs/recording/studio-mode) and include matching SRT or WebVTT. If your video already has visible subtitles, turn **Add captions to timeline** off to avoid rendering them twice.

When selecting a folder or ZIP of `.cap` projects, Stillcut looks for the [rendered Studio or Instant output](https://github.com/CapSoftware/Cap/blob/main/crates/project/src/meta.rs) at `output/result.mp4` or `content/output.mp4`. It can read the title in `recording-meta.json` and [edited caption timing](https://github.com/CapSoftware/Cap/blob/main/crates/project/src/configuration.rs) in `project-config.json`. An explicitly exported subtitle file takes precedence. For a plain transcript of the finished cut, put `transcript.txt` inside `output/`.

A render reflects the version last exported. For recent or sensitive edits, make a fresh export and check it before sharing. A project without a render appears in **Import notes**. Normal import skips the project's raw tracks, keystrokes, notes and source-time text. A folder containing `recording-meta.json` is treated as a Cap package even when the folder name has lost its `.cap` suffix.

### Recover an unedited screen take

**Originals can reveal private material you cut, covered or blurred in Cap.** Use this option only for local projects you trust and are allowed to recover. Choose a finished export whenever the edits matter.

1. Select **Cap** and choose a project folder or ZIP with its original subfolders. For a project without a rendered video, choose **Review unedited takes**. This checks recording metadata on this device. It leaves the normal import selection separate.
2. Check the project name, take number, path and size. Every original starts unchecked. Select individual takes, then choose **Import 1 original** or the corresponding count. **Back** clears these choices and restores the normal selection. If you also want rendered files, import them separately.
3. Each selected display MP4 becomes a separate local project labeled **Unedited**. Review it before sharing or saving to cloud. Cuts, masks, effects, overlays, captions and the Cap timeline do not transfer. Stillcut never opens separate camera, microphone, system audio, cursor or keyboard tracks for this recovery. It keeps the chosen MP4 intact, including any sound already in that file. Importing does not upload it.

Stillcut checks [Cap’s Studio recording metadata](https://github.com/CapSoftware/Cap/blob/main/crates/project/src/meta.rs#L1447-L1540) for a display entry that matches a selected `content/segments/segment-N/display.mp4` or the older single-take `content/display.mp4`. Take 1 corresponds to segment 0. [Cap can use the same display filename for a camera or an audio placeholder](https://github.com/CapSoftware/Cap/blob/main/crates/recording/src/studio_recording.rs#L4111-L4241). To distinguish screen recordings, Stillcut requires a matching reference and nonempty file for either the [separate camera](https://github.com/CapSoftware/Cap/blob/main/crates/recording/src/studio_recording.rs#L4339-L4415) or [cursor track](https://github.com/CapSoftware/Cap/blob/main/crates/recording/src/studio_recording.rs#L4516-L4536). Only the presence of that companion is checked.

This deliberately skips some real screen recordings, including those without either companion. Ambiguous paths, blank projects, camera-only and audio-only captures, unfinished writes, loose original files and fragmented media such as `.m4s` cannot be recovered here. Open these projects in Cap and export a playable MP4. For an original over the archived media limit, extract the whole project and choose its folder.

## Other exports and companion files

- Supported file extensions include MP4, MOV, M4V, WebM, PNG, JPEG, WebP, GIF, HEIC and AVIF. Playback depends on your device. Unsupported or corrupt files are reported separately.
- Put files with matching names together. Examples include `Demo.mp4`, `Demo.en.vtt`, `Demo.transcript.txt`, `Demo.chapters.txt` and `Demo.json`. A generic `captions.srt` or `transcript.txt` can match a single video in the same folder. Ambiguous or unmatched companions are reported. Text is retained with a media project.
- A CSV or TSV can use columns such as `Filename`, `Video ID`, `Video Title`, `Description`, `Tags`, `Created At`, `Updated At`, `Transcript` and `Starred`. Tags can be separated by commas, semicolons or vertical bars. Use ISO dates or epoch seconds or milliseconds. When no creation time is available, Stillcut uses the file's modification time.
- A same-name JSON file can provide title, description, transcript, chapters, tags and timed captions. A library JSON manifest such as `library.json` can contain an array of records under `videos`, `recordings`, `items`, `files`, `projects`, `media` or `data`. For example, save this alongside `Welcome.mp4` as `Welcome.json`.

```json
{
  "title": "Welcome",
  "createdAt": "2025-03-08T10:52:11Z",
  "tags": ["Support", "Getting started"],
  "chapters": [{ "time": 0, "title": "Introduction" }],
  "captions": [
    { "start": 0.4, "end": 2.6, "text": "Let’s get started." }
  ]
}
```

Caption times are seconds. Explicit `startMs` and `endMs` are milliseconds. SRT, WebVTT and timed JSON can become editable text on a single timeline. Overlapping cues may be shortened or combined and end times are trimmed to the recording. Turning off timeline captions keeps a transcript with the local source. Links and markup are stripped. One subtitle file is used per video.

## Review and import

Check **Import notes**, deselect unwanted files, and use **Add files** to include missing metadata for loose files or to add another ZIP. A loose transcript cannot attach to an archived video. To add a new companion to an archived recording, select both as loose files or include both in the same archive.

**Skip duplicate media** compares the original media bytes with prior library imports and files already saved in this batch. Renaming or compressing a file leaves its identity unchanged. Turn duplicate skipping off to keep a second copy, including when you need different companion files. Previously edited projects are never overwritten.

Choose **Import** and keep Stillcut open. It processes one file at a time, verifies the media, generates a thumbnail and saves a local project. **Stop import** cancels remaining files. A write already underway finishes first. To resume, select the folder or ZIP again with duplicate checks enabled. The summary distinguishes saved, skipped, failed and unprocessed items.

Importing is local. If you later choose **Save to cloud**, the original file, transcript and imported source details are included with the project. Review them before syncing. Publishing a rendered clip is a separate action.

Metadata is limited to 4 MiB per companion and 32 MiB per selection. CSV reports and JSON manifests support 50,000 rows per file. Project tags use the library limit of 14. Notes, transcripts and chapters retain up to 24,000 characters, 500,000 characters and 500 entries respectively. The editable timeline keeps up to 3,000 cues of at most 512 characters each. Check long or overlapping transcripts before exporting.

## Verify locally

With the production frontend and server built, Playwright and FFmpeg with H.264 support installed, run `node tests/imports.mjs`. Set `STILLCUT_SCREENSHOTS` to an output folder for visual checks. The test creates temporary MP4, PNG, CSV, JSON, SRT, VTT, TXT, Cap folder and ZIP fixtures. It checks matching, duplicate prevention, cancellation, archive bounds, paths, checksum failures and network isolation without private accounts or real captures. It also checks that normal imports leave unrendered projects unread, review checks only metadata, and returning to review clears original take selections.
