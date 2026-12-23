import type { Batch, Entry, Unrendered } from './catalog'
import { plain } from './sidecars'
import { archiveMediaLimit, ImportIssue, type Input } from './sources'

type RecordData = Record<string, unknown>
const object = (value: unknown): value is RecordData =>
  !!value && typeof value === 'object' && !Array.isArray(value)

const incomplete = 'No confirmed screen take. Export a finished MP4 in Cap.'
const unsupported = 'Use a completed Cap Studio project with its original folders and recording metadata.'
const normalize = (path: string) => path.normalize('NFKC').toLowerCase()

function conflicts() {
  const seen = new Set<string>()
  const duplicate = new Set<string>()
  return {
    add(path: string) {
      const key = normalize(path)
      if (seen.has(key)) duplicate.add(key)
      seen.add(key)
    },
    has: (path: string) => duplicate.has(normalize(path)),
  }
}

// Only selected siblings can satisfy references. Never dereference a path
// from a manifest on disk or search neighboring packages or archives.
function packageFiles(root: string, inputs: Input[]) {
  const members = new Map<string, Input | null>()
  for (const input of inputs) {
    const path = input.webkitRelativePath
    if (!path.startsWith(root + '/')) continue
    const relative = path.slice(root.length + 1)
    const key = normalize(relative)
    members.set(key, members.has(key) || key !== relative ? null : input)
  }
  return (key: string) => members.get(key)
}

function excluded(data: RecordData) {
  return (
    ['audioOnly', 'audio_only', 'cameraOnly', 'camera_only', 'blank'].some(
      key => key in data && data[key] !== false,
    ) ||
    data.device_id != null ||
    data.deviceId != null ||
    data.captureTarget != null ||
    data.capture_target != null ||
    data.source != null ||
    data.kind != null ||
    data.type != null ||
    data.mode != null ||
    (data.status != null && (!object(data.status) || data.status.status !== 'Complete'))
  )
}

function takes(meta: RecordData) {
  if (excluded(meta) || !plain(meta.pretty_name)) return
  const { segments } = meta
  if ('display' in meta) {
    // Older single-take projects also store an optional list of time ranges.
    if (
      segments != null &&
      (!Array.isArray(segments) ||
        !segments.every(
          row => object(row) && !('display' in row) && Number.isFinite(row.start) && Number.isFinite(row.end),
        ))
    )
      return
    return [meta]
  }
  if (!Array.isArray(segments) || !segments.length || segments.length > 10_000) return
  return segments
}

function screenTakes(
  raw: unknown,
  find: ReturnType<typeof packageFiles>,
  add: (entry: Entry) => void,
  note: (message: string) => void,
) {
  const rows = object(raw) && takes(raw)
  if (!object(raw) || !rows) return note(unsupported)
  const legacy = 'display' in raw
  const repeated = conflicts()
  for (const row of rows) {
    if (!object(row)) continue
    if (typeof row.cursor === 'string') repeated.add(row.cursor)
    for (const role of ['display', 'camera', 'audio', 'mic', 'system_audio']) {
      const track = row[role]
      if (!object(track) || typeof track.path !== 'string') continue
      repeated.add(track.path)
    }
  }

  let skipped = 0,
    tooLarge = 0
  for (const row of rows) {
    skipped++
    if (!object(row) || excluded(row) || !object(row.display) || excluded(row.display)) continue
    const path = row.display.path
    if (typeof path !== 'string' || repeated.has(path)) continue
    const match = legacy
      ? /^content\/display\.mp4$/.exec(path)
      : /^content\/segments\/segment-(0|[1-9]\d{0,5})\/display\.mp4$/.exec(path)
    if (!match) continue
    const file = find(path)
    if (!file?.size || file.name !== 'display.mp4') continue

    // Cap also calls a camera-only take and the audio-only placeholder
    // "display.mp4". Only a real screen gets its own cursor or separate
    // camera. Check the names and presence, never read either companion.
    const directory = path.slice(0, -'display.mp4'.length)
    const cursor = legacy ? 'cursor.json' : directory + 'cursor.json'
    const camera = directory + 'camera.mp4'
    if (row.cursor != null && (row.cursor !== cursor || repeated.has(cursor))) continue
    if (row.camera != null && (!object(row.camera) || row.camera.path !== camera || repeated.has(camera)))
      continue
    if (!(row.cursor && find(cursor)?.size) && !(row.camera && find(camera)?.size)) continue

    skipped--
    if ('archive' in file && file.size > archiveMediaLimit) {
      tooLarge++
      continue
    }
    const number = legacy ? 1 : Number(match[1]) + 1
    add({
      file,
      title: 'Unedited · Take ' + number + ' · ' + plain(raw.pretty_name, 72),
      name: 'display.mp4',
      video: true,
      provider: 'cap',
      original: true,
      extras: {
        description:
          'Original screen take without Cap edits or masks. Review the full recording before sharing.',
      },
    })
  }
  if (tooLarge) note('A screen take exceeds 512 MiB. Extract the ZIP and choose the project folder.')
  if (skipped === rows.length) note(incomplete)
  else if (skipped) note('Some segments could not be verified as original screen recordings.')
}

// Explicit review only. Cataloging a regular batch never enters this pass.
// The returned items have no shared selection or sidecar matching state.
export async function reviewOriginals(
  { projects, remaining }: Unrendered,
  signal: AbortSignal,
  report: (done: number, total: number) => void,
): Promise<Batch> {
  const batch: Batch = { items: [], notices: [] }
  // Two same-named ZIPs can expose indistinguishable paths to the user.
  const repeated = conflicts()
  const identities = projects.map(({ root, files }) => {
    const first = files[0]
    const path = ('archive' in first ? first.archive + '\0' : '') + root
    repeated.add(path)
    return path
  })
  let next = 0
  for (const [index, { root, files }] of projects.entries()) {
    signal.throwIfAborted()
    if (performance.now() >= next) {
      report(index, projects.length)
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      signal.throwIfAborted()
      next = performance.now() + 30
    }
    const first = files[0]
    const name =
      ('archive' in first ? first.archive + ' · ' : '') +
      (plain(root.split('/').at(-1), 150) || 'Cap project')
    const note = (note: string) => batch.notices.push({ name, note })
    if (repeated.has(identities[index])) {
      note('Multiple projects share this path. Choose one folder or ZIP at a time.')
      continue
    }
    const find = packageFiles(root, files)
    const meta = find('recording-meta.json')
    if (!meta?.size) {
      note(unsupported)
      continue
    }
    if (meta.size > 4 * 1024 ** 2 || meta.size > remaining) {
      note('Recording metadata exceeds the per-file or batch limit.')
      continue
    }
    remaining -= meta.size
    try {
      const file = 'archive' in meta ? await meta.open(signal) : meta
      const text = await file.text()
      signal.throwIfAborted()
      screenTakes(JSON.parse(text.replace(/^\ufeff/, '')), find, item => batch.items.push(item), note)
    } catch (error) {
      signal.throwIfAborted()
      note(error instanceof ImportIssue ? error.message : 'Could not read the Cap recording metadata.')
    }
  }
  return batch
}
