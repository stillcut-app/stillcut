import { useEffect, useState } from 'react'
import { api } from './platform'
import { version } from './version.ts'
import './notes.css'

interface Note {
  title: string
  date: string
  version: string
  changes: string[]
}
const directCapture: Note = {
  version,
  date: '2026-12-23',
  title: 'Direct capture on Mac',
  changes: [
    'Select area goes straight to the crosshair when screen access is available. The window list opens inside Stillcut.',
    'If macOS remembers an older copy, open Screen access and choose Show this copy in Finder to locate the app you need to approve.',
    'Use macOS picker once applies to a single capture. Shortcuts and Instant replay keep your previous display.',
  ],
}
const windowFix: Note = {
  version: '1.0.3',
  date: '2026-12-23',
  title: 'A smoother start to editing',
  changes: [
    'On Mac, the editor uses the saved video’s duration and retries a stalled preview. Save the original while it loads or retry a failed preview without recording again.',
    'Reopen a project while the library is still resizing and the editor keeps its own window size. On Mac, the window controls stay aligned with the toolbar.',
  ],
}
const patch: Note = {
  version: '1.0.2',
  date: '2026-12-23',
  title: 'From Stop straight to editing',
  changes: [
    'Stop opens your recording in the motion editor. If auto-upload is on, sharing continues in the background.',
    'On Mac, choose a display and watch for the countdown. The menu bar timer lets you pause, resume or stop without putting controls in the video.',
    'Stillcut waits for the video writer to start and the first frame to be ready before showing the preview.',
    'The updated app checks for releases at stillcut-app on GitHub. Existing installations can update from Settings.',
  ],
}
const linuxFix: Note = {
  version: '1.0.1',
  date: '2026-12-23',
  title: 'Cleaner recordings on Linux',
  changes: [
    'On Wayland, the launcher hides before the first frame. Open Stillcut again to pause or stop.',
    'Use Stop recording from the Linux app icon menu or bind stillcut-desktop --stop-recording to finish without showing the controls.',
    'If screen sharing fails, Stillcut explains whether you canceled, the selected display changed or the desktop could not start a stream.',
  ],
}
const initial: Note = {
  version: '1.0.0',
  date: '2026-12-23',
  title: 'Capture, edit and share',
  changes: [
    'Select an area, draw on it and copy, save or upload the finished image from the same toolbar.',
    'Enable Zoom on click for supported desktop captures. Adjust cursor style, zoom timing, motion blur and volume before or after recording.',
    'Turn a still into a walkthrough, trim recordings and add timed captions. Press / in the editor to find a tool.',
    'Import Loom and Cap exports with supported caption files and metadata.',
    'Sync original media and edits privately, or share a rendered preview with timestamped feedback.',
    'Connect your own storage and enable optional transcription or suggested cuts.',
  ],
}
function valid(value: unknown): value is Note {
  const note = value as Note | undefined
  return (
    !!note &&
    typeof note.version === 'string' &&
    /^[a-zA-Z0-9._-]{1,32}$/.test(note.version) &&
    typeof note.title === 'string' &&
    note.title.length <= 192 &&
    typeof note.date === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(note.date) &&
    Array.isArray(note.changes) &&
    note.changes.length > 0 &&
    note.changes.length <= 16 &&
    note.changes.every(t => typeof t === 'string' && t.length <= 720)
  )
}
function Entry({ note, operator = false }: { note: Note; operator?: boolean }) {
  return (
    <section className="rn-entry">
      <div>
        <b>
          {operator ? 'From this server' : 'Stillcut'} · {note.version}
        </b>{' '}
        <time dateTime={note.date}>{note.date}</time>
      </div>
      <h3>{note.title}</h3>
      <ul>
        {note.changes.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </section>
  )
}
export function ReleaseNotes() {
  const [extra, set] = useState<Note[]>([])
  useEffect(() => {
    const abort = new AbortController()
    void api<unknown>('/api/changelog', 'GET', undefined, undefined, { signal: abort.signal })
      .then(rows => {
        if (!abort.signal.aborted && Array.isArray(rows) && rows.length <= 40 && rows.every(valid)) set(rows)
      })
      .catch(() => {})
    return () => abort.abort()
  }, [])
  return (
    <div className="release-notes">
      {extra.map((note, index) => (
        <Entry key={index} note={note} operator />
      ))}
      <Entry note={directCapture} />
      <Entry note={windowFix} />
      <Entry note={patch} />
      <Entry note={linuxFix} />
      <Entry note={initial} />
    </div>
  )
}
