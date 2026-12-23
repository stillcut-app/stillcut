# Share a capture

## Send an image or a clip

1. Connect the desktop app to your server under **Settings → Server**, or open the web dashboard. Pair your devices if they should manage the same links.
2. In the editor, click **Share capture**. For a video, check the selected range, audio and output size. Review every part of the recording where private information might appear. A solid cover is safer than pixelation.
3. Give the upload a short title, select an expiry and check the server address. Comments, reactions and public transcripts are optional.
4. Choose **Upload and copy link**. If the clipboard is unavailable, the finished link stays in the dialog and in **Shared**.

An unlisted link is visible to anyone who has the address. It allows downloading the rendered file. It does not open the editable project. If you also choose to save a cloud project, the server holds a separate private copy with the original pixels and sound.

## Pick a destination

| Choice | What opens |
| --- | --- |
| Preview page | A player or image, the title and any public chapters, transcript or feedback. |
| Direct PNG or Direct MP4 | The rendered media itself. Useful in a chat that only shows a poster for a video page. |
| Show QR code | A scannable version of the selected address. Download the PNG for a screen or printed handout. |

QR codes keep the same access and expiry as the underlying link. To inspect a code in a screenshot or video, pause on a clear frame and choose **Export options → Read QR code**. Stillcut reads the rendered frame locally. It shows the decoded text without following it.

### Discord

The [Discordbot preview service](https://support.discord.com/hc/en-us/articles/42500550752919-About-Discord-Link-Previews-and-the-Discordbot) needs to fetch the URL itself. A link starting with `127.0.0.1` or `localhost` works only on the computer running the server. Use [public HTTPS](self-hosting.md#link-previews) and check the channel’s **Embed Links** permission. Leave embedded links enabled in the client. A clickable preview, playback controls and cached thumbnails depend on the chat service and device.

Stillcut puts Open Graph metadata in the first HTML response. An MP4 response supports byte ranges for seeking. Check the [media endpoints](api.md) if a proxy rewrites the response, sends a sign-in page to visitors, or blocks public thumbnails. Test with a disposable clip before distributing a link.

## Add chapters and captions

Expand **Chapters & transcript** while sharing a video, or edit the link from **Shared → Link settings**. Enter chapter times in the finished video’s timeline, one per line.

```text
0:00 Overview
0:12 Record an area
0:38 Add a caption
```

Use the reviewed text from the editor or load an SRT or VTT file for the final cut. Public text is separate from captions drawn on the video. Check names, links and sensitive values even when the image is covered or audio has been muted. Anyone with the link can search the published text, click a line to jump to it and download SRT subtitles. To remove the text, turn publishing off in Link settings and save.

## Automate or revoke

- **Auto-upload** publishes completed captures using the connected library and defaults. Check them before enabling it. Camera overlays, audio, pointer effects and marks you chose to include can appear in the shared file. Choose **Edit** in the area toolbar for a review first.
- To stop new access, delete the link in **Shared** or set an expiry. Editing or deleting a local project leaves its existing links intact. A recipient or chat service can keep an independent copy.
- Anyone can submit a report through the preview page. [Operators](self-hosting.md#moderation) can review reports and remove a link.
