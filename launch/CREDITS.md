# Sources and scope

## Picture

- Stillcut’s [S mark](../web/public/stillcut.svg), recorder, motion editor and share page come from this checkout. The film captures the real web interface in a clean, temporary browser context. Native window chrome, desktop permissions and actual screen contents are excluded.
- Offtrail is a fictional example based on [Stillcut’s sample project](../web/src/sample.ts). The film draws the site locally with a scripted pointer. Its [Dolomites photograph](https://unsplash.com/photos/wooden-huts-in-dolomites-meadow-kqwRj8HLTes) is by Karsten Winegeart. It is the bundled `valley.webp` used in the sample. See the [Unsplash License](https://unsplash.com/license).
- The destination comes from [Stillcut’s Summit illustrator](../scripts/summit.mjs). The film layers the original mountain, gondolas and foreground and moves the cars on their rails. The other artwork appears in the actual recorder and editor.
- [Geist Variable](https://github.com/vercel/geist-font) comes from Fontsource under [OFL 1.1](https://openfontlicense.org/open-font-license-official-text/). [Lucide](https://lucide.dev/) icons and other components appear in the captured app. See [Stillcut credits](../docs/credits.md) and [bundled notices](../web/public/third-party.txt).

## Staging

The recorder switch and controls are real. The click on Record screen cuts to the synthetic file in place of a system chooser. Trim handles, pointer paths, focus crosshair and selection expansion are directed animation registered to measured controls. The eight thumbnails represent the actual visit at eight sample times. The focus close-up uses the source frames and the editor’s 1.75× zoom settings. The editorial camera isolates controls, compresses setup and waiting, and rearranges the preview and gallery for readability.

All upload and playback requests use the disposable local Stillcut server. The URL shown is fictional and uses the reserved `.example` domain. The film never displays the server’s real address or clip ID. The four-second result comes from Stillcut’s own export and viewer MP4. The Mac window bar makes the selected appearance 1804 × 1080. The movie crops a small amount of surrounding wallpaper during playback and restores the complete image as the camera reveals the viewer. Every frame is re-encoded as part of this movie. No private files, messages or live feeds enter the recording.

## Music

“Transfer” is an original composition for this film. [Its source](music.mjs) defines both arrangements, the instruments, timing, dry mechanical sounds, dynamics and room response. Every sound starts with an oscillator or seeded noise. There are no sampled recordings, shared sound packs or generated-service assets. The Offtrail source itself is silent.

## Production tools

The film uses a native Skia compositor and the directing and review workflows in Cinetic Studio and Cinetic. The kit and its sample films are excluded from this source. [@napi-rs/canvas](https://github.com/Brooooooklyn/canvas) 1.2.1 and [fontkit](https://github.com/foliojs/fontkit) 3.1.1 are film-only MIT packages. [resvg-js](https://github.com/yisibl/resvg-js) 2.6.2 uses MPL 2.0. [Playwright](https://github.com/microsoft/playwright) drives the isolated browser. [FFmpeg and ffprobe](https://ffmpeg.org/) run as local external tools.

The delivery file is the rendered film. If distributing a renderer, dependency cache, fonts, browser, codec binaries or a separate source package, review the applicable source, license and attribution requirements for those materials before publication. This record identifies project inputs and production choices.
