# Stillcut interface

Stillcut takes its name from the two ways you can use the same capture. Save a still or edit a cut. The icon has two rounded blue strokes with a diagonal gap. Its outline remains recognizable in the single-color menu bar icon. Use [the vector mark](../web/public/stillcut.svg) as the master. Run `npm run icons` to regenerate the app icons after changing it.

## Work with the real controls

Run `npm run studio` and open [Storybook](http://127.0.0.1:6006) locally. Its theme selector switches between light and dark. Adjust the preview viewport to check controls at a particular size. The workshop uses the production recorder, studio, library and sharing components with sample data. Its callbacks discard captures. Starting an actual capture in the workshop can still trigger a browser permission prompt.

| Story | Try |
| --- | --- |
| Capture / Recorder | Switch Screenshot and Record, choose an input, adjust delay and open options. |
| Editor / Workspace | Scrub the sample, drag a zoom, change the frame, switch Static and Motion. |
| Library / Local and shared | Inspect the empty project library and a server requiring an upload key. |
| Controls / Sharing | Switch between the preview and direct file, change expiry, toggle feedback and review a link. |

Build the isolated workshop with `npm run studio:build`. `npm run test:studio` runs against that output, opening one hidden browser. Storybook is a development dependency. It is absent from both the app bundle and the public site.

## Interaction decisions

- The recorder starts at 420 × 536 logical pixels. Its main button describes the next step. A monitor or selection illustration stands in for the display until the user asks for a real preview. Opening the recorder alone never samples the screen.
- The editor puts the capture in the largest continuous area. Static and Motion keep a single document and undo history. Crop temporarily shows the source. Done commits the local project. Export creates a separate file or shareable render. View original is available under the export menu.
- Background, transform, frame, annotation and layout controls share a narrow inspector. Selecting a clip, caption or zoom opens its own controls. On phones the tabs sit under the preview. Panels expand above the timeline and can be collapsed.
- The timeline places timed text above zooms and clips. Blue identifies source clips, orange marks camera movement and magenta marks captions. Icons, labels, selected outlines and tooltips distinguish the tracks independently of color. Very short segments retain their handles. Enlarge the timeline to expose more detail.
- Projects shows editable originals that stay on this device. Shared shows links owned by the active server session. Deleting one leaves the other intact. Upload consent is off initially and switching servers turns it off again.
- Recovery matters. A failed automatic upload can be opened locally. Private WebKit profiles that reject Blob storage use native files on desktop and a chunked binary fallback on the web.

## Components and performance

[Base UI](https://base-ui.com/react/overview/about) supplies the switches and toggle groups. The shared [controls](../web/src/ui.tsx) use native dialogs, selects, inputs and buttons. [Base styles](../web/src/base.css) define the Geist variable font, colors, focus ring, spacing and transition curves. Recorder, studio and website styles are scoped separately.

Interaction feedback uses short opacity and transform transitions. Reduced-motion mode suppresses interface animations while preserving user-initiated video playback. Canvas renders are scheduled on input, frame delivery and explicit seeks. The playback clock updates the time display, playhead and split state independently of the inspector and document. Waveforms are optional for large media. The encoder and offline decoder load on demand.

Use the [visual checks](../tests/visual.mjs) when changing spacing or labels. Review the compact launcher in [the recorder check](../tests/capture-browser.mjs) as well. Keyboard shortcuts are listed in Help. Always retain a visible path for touch and keyboard use.
