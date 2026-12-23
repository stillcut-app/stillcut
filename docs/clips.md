# Clips and captions

Open a recording in **Motion** and choose **Clips**. The Range and Transcript tools work on this device. You can trim a recording, edit its captions and export subtitles without connecting a provider.

## Choose a range

1. Move the playhead to the part you want. Drag a blue handle to change the start or end. Holding Shift makes the handle move ten times more slowly. With a handle focused, the arrow keys move it by 0.1 seconds, or 0.01 seconds with Shift.
2. For an exact cut, enter seconds or a timestamp such as **01:24.500**. **Use playhead** copies the current time into that field. The crosshair button moves the preview to the corresponding edge.
3. Give the clip a name and choose **Save clip** to put a new editable project in the local library. The dialog stays open so you can save another range. **Trim project** instead changes the current timeline in one undoable edit.

The range uses the timeline you see, including its cuts and playback speeds. The new project keeps the applicable caption and zoom segments, audio levels, mute settings, framing, annotations and privacy masks. A cut through an animated segment shortens that segment, so its entrance or exit can move to the new edge.

**A saved project still has the original recording.** Trimming or masking a project does not erase its original media. Use **Export** for a rendered file or a share link. Saving a clip in the library never creates a public link.

## Edit timed text

The **Transcript** tab starts with the current caption track, or the available source transcript if the track is empty. You can switch between those sources, add a line near the playhead or import an SRT or WebVTT file. Use a file timed to the *current edit*. The importer reads plain text, removes formatting and links, and reports skipped or shortened lines. It accepts up to 8 MB and 3,000 lines.

Edit each line and its start and end times. The editor flags empty lines, overlaps and text longer than 512 characters. **Export SRT** writes a UTF-8 subtitle file at millisecond precision without changing the project. **Apply captions** updates the caption track in one undoable edit. Editing existing lines keeps their individual styling. Replacing the whole track requires confirmation.

The **Include transcript as captions** option also lets you attach a reviewed draft directly to a clip. With this option off, saving a clip keeps its existing captions. Unapplied changes stay in the open dialog.

## Optional transcription and editing

The controls depend on the services configured by the server operator. For transcription, save the original recording and project privately on the Stillcut server first. **Transcribe** processes original audio, including muted and trimmed sections. With Local Whisper the audio is processed on the Stillcut server. With OpenAI, the server sends the extracted audio to OpenAI.

Stillcut converts source timestamps to the current edit, accounting for trims, speed, splits and reordered clips. It drops lines that are entirely outside the retained footage. A line crossing a cut can include words from omitted audio. Review the text and remove private details before sending or sharing it.

**AI edit** can use existing captions, imported subtitles or a transcript. Enter an instruction and select **Find highlights** to send the timed text and your request to the displayed provider. This step uses text only. Review the proposed times and descriptions, then choose **Adjust range** or **Save clip** on an individual suggestion. **Join highlights** keeps the selected ranges in timeline order, combines overlapping ranges so footage plays once and applies the result to the current project. You can undo that edit. Suggestions never publish a recording.

If you connect a ChatGPT plan in the desktop app, **Using ChatGPT plan** appears beside the editing request. Choose **Manage usage** there to review limits in [ChatGPT usage settings](https://chatgpt.com/settings/usage). This option also appears when the provider reports a usage limit.

## Verification

The pure operations in `web/src/studio/clip-ops.ts` have coverage in `tests/clip-ops.test.mjs`. Run `node tests/clips.mjs` against a built web app and server for the generated-footage browser workflow. It exercises time entry, subtitle import and download, clip persistence, mobile layout and undo. Run `node tests/clip-provider.mjs` separately for transcription, cancellation, plan limits and review with a mock desktop connection. Neither test contacts an external provider.
