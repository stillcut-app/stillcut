import type { Caption } from '../engine/model'
import type { Work } from '../projects'

export type Details = NonNullable<Work['importDetails']>
export type Provider = Details['provider']
export type Cue = Pick<Caption, 'start' | 'end' | 'text'>
export type Extras = Partial<Pick<Details, 'transcript' | 'description' | 'chapters'>> & {
  title?: string
  tags?: string[]
  created?: number
  updated?: number
  star?: boolean
  cues?: Cue[]
}
export type Fields = Map<string, unknown>

// Sidecars are data only. Never hand a file path, URL, HTML fragment or
// project setting from a manifest to the renderer or a network API.
export function plain(value: unknown, limit = 100, multiline = false): string {
  if (typeof value !== 'string') return ''
  return value
    .slice(0, limit * 2)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/<[^<>\n]{0,512}>/g, '')
    .replace(/\b(?:https?:\/\/|file:\/\/|javascript:|data:)\S+/gi, '')
    .replace(multiline ? /\r\n?/g : /\s+/g, multiline ? '\n' : ' ')
    .trim()
    .slice(0, limit)
}

export function fields(value: unknown): Fields {
  const values = new Map<string, unknown>()
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (k.length < 80) values.set(k.toLowerCase().replace(/[^a-z0-9]/g, ''), v)
    }
  }
  return values
}
export function lookup(data: Fields, ...keys: string[]) {
  for (const k of keys) {
    const v = data.get(k)
    if (v !== undefined && v !== null && v !== '') return v
  }
}

// Comma, semicolon and TSV reports. Rows can contain escaped quotes,
// delimiters and line breaks inside a quoted field.
export function* csvRows(text: string): Generator<Fields> {
  const first = text.split('\n', 1)[0].slice(0, 8192)
  const separator = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0]
  let header: string[] | undefined
  let row: string[] = [],
    cell = '',
    quoted = false
  let count = 0
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? '\n'
    if (ch === '"' && (quoted || !cell)) {
      if (quoted && text[i + 1] === '"') {
        cell += '"'
        i++
      } else quoted = !quoted
    } else if (!quoted && (ch === separator || ch === '\n' || ch === '\r')) {
      if (row.length >= 512) throw new Error('Too many CSV fields.')
      row.push(cell.trim())
      cell = ''
      if (ch === separator) continue
      if (ch === '\r' && text[i + 1] === '\n') i++
      if (row.some(Boolean)) {
        if (!header) header = row.map(k => k.toLowerCase().replace(/[^a-z0-9]/g, ''))
        else {
          if (++count > 50000) throw new Error('Too many CSV rows.')
          const values: Fields = new Map()
          for (let j = 0; j < row.length; j++) if (header[j] && row[j]) values.set(header[j], row[j])
          yield values
        }
      }
      row = []
    } else cell += ch
  }
  if (quoted) throw new Error('Unclosed quote in CSV.')
}

function seconds(value: unknown) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN
  if (typeof value !== 'string') return NaN
  const s = value.trim()
  if (/^\d{1,9}(?:\.\d+)?$/.test(s)) return Number(s)
  const t = /^(?:(\d{1,4}):)?(\d{1,2}):([0-5]\d)(?:[,.](\d{1,6}))?$/.exec(s)
  if (!t || (t[1] && +t[2] > 59)) return NaN
  return +(t[1] || 0) * 3600 + +t[2] * 60 + +t[3] + Number('0.' + (t[4] || 0))
}

function date(value: unknown) {
  if (typeof value !== 'string' && typeof value !== 'number') return
  const s = String(value).trim()
  const n = /^\d{9,13}(?:\.\d+)?$/.test(s)
    ? Number(s) / (Number(s) >= 1e11 ? 1000 : 1)
    : /^\d{4}-\d{2}-\d{2}/.test(s)
      ? Date.parse(s) / 1000
      : NaN
  if (Number.isFinite(n) && n > 0 && n < 32503680000) return n
}

function cue(start: number, end: number, raw: unknown): Cue | undefined {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return
  const text = plain(raw, 4096, true)
    .replace(
      /&(?:amp|lt|gt|nbsp|quot);/g,
      entity => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&nbsp;': ' ', '&quot;': '"' })[entity] || '',
    )
    .replace(/\n{2,}/g, '\n')
    .trim()
  if (text) return { start, end, text }
}

export function readSubtitles(input: string) {
  const cues: Cue[] = []
  let skipped = 0
  for (const block of input.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+/)) {
    const lines = block.trim().split('\n')
    if (!lines[0] || /^(NOTE|WEBVTT|STYLE|REGION)(?:\s|$)/.test(lines[0])) continue
    const index = lines[0].includes('-->') ? 0 : 1
    const m = /^(\S+)\s*-->\s*(\S+)/.exec(lines[index]?.trim() || '')
    const item = m && cue(seconds(m[1]), seconds(m[2]), lines.slice(index + 1).join('\n'))
    if (item) cues.push(item)
    else skipped++
  }
  return { cues, skipped }
}

export function readCues(raw: unknown) {
  const cues: Cue[] = []
  for (const value of Array.isArray(raw) ? raw : []) {
    const line = fields(value)
    const start = line.has('startms')
      ? seconds(line.get('startms')) / 1000
      : seconds(lookup(line, 'start', 'starttime', 'startseconds', 'from'))
    const end = line.has('endms')
      ? seconds(line.get('endms')) / 1000
      : seconds(lookup(line, 'end', 'endtime', 'endseconds', 'to'))
    const item = cue(start, end, lookup(line, 'text', 'caption', 'content', 'transcript', 'value'))
    if (item) cues.push(item)
  }
  return cues
}

function chapters(value: unknown) {
  const out: NonNullable<Details['chapters']> = []
  const rows = typeof value === 'string' ? value.split(/\r?\n/) : Array.isArray(value) ? value : []
  for (const row of rows) {
    const info = fields(row)
    const match = typeof row === 'string' && /^\s*(\d{1,4}:\d{2}(?::\d{2})?)\s+[-–—]?\s*(.+)/.exec(row)
    const time = seconds(match ? match[1] : lookup(info, 'time', 'start', 'timestamp', 'starttime'))
    const title = plain(match ? match[2] : lookup(info, 'title', 'name', 'text'), 160)
    if (time >= 0 && title) out.push({ time, title })
    if (out.length >= 500) break
  }
  return out.sort((a, b) => a.time - b.time)
}

export function titleOf(row: Fields) {
  return plain(lookup(row, 'prettyname', 'title', 'videotitle', 'recordingtitle', 'videoname', 'name'))
}

export function readExtras(row: Fields, config = false): Extras {
  const out: Extras = {}
  const title = titleOf(row)
  if (title && !config) out.title = title
  const description = plain(lookup(row, 'description', 'videodescription', 'summary', 'notes'), 24000, true)
  if (description) out.description = description
  const tags = lookup(row, 'tags', 'labels', 'keywords', 'videotags')
  const labels = (typeof tags === 'string' ? tags.split(/[,;|]/) : Array.isArray(tags) ? tags : [])
    .map(t => plain(typeof t === 'string' ? t : fields(t).get('name'), 40).replace(/^#/, ''))
    .filter(Boolean)
  if (labels.length) out.tags = [...new Set(labels)].slice(0, 14)
  const created = date(
    lookup(
      row,
      'createdat',
      'created',
      'datecreated',
      'creationdate',
      'videocreatedat',
      'videocreateddate',
      'videocreationdate',
      'recordedat',
      'recordedon',
      'date',
      'uploadedat',
    ),
  )
  const updated = date(lookup(row, 'updatedat', 'updated', 'modifiedat', 'lastmodified', 'dateupdated'))
  if (created) out.created = created
  if (updated) out.updated = updated
  if (
    ['true', 'yes', '1'].includes(
      String(lookup(row, 'starred', 'favorite', 'favourite', 'isfavorite')).toLowerCase(),
    )
  )
    out.star = true
  const markers = chapters(row.get('chapters') || description)
  if (markers.length) out.chapters = markers
  const transcript = row.get('transcript')
  const raw = lookup(row, 'captions', 'subtitles', 'cues', 'transcript')
  const block = fields(raw)
  const timeline = fields(row.get('timeline')).get('captionsegments')
  // Recent Cap sessions retain source-time words from deleted takes.
  // Import only the final timeline, or legacy edited-time caption segments.
  const sourceTimed = block.get('sourcetimed') === true
  const source = Array.isArray(timeline)
    ? timeline
    : sourceTimed
      ? undefined
      : Array.isArray(raw)
        ? raw
        : (lookup(block, 'segments', 'cues', 'captions') ?? (!config ? row.get('segments') : undefined))
  const timed = readCues(source)
  if (timed.length) out.cues = timed
  if (!config && typeof transcript === 'string') {
    const text = plain(transcript, 500000, true)
    if (text) out.transcript = text
  }
  return out
}

export function editableCaptions(cues: Cue[], duration: number) {
  const captions: Caption[] = []
  let changed = false
  for (const line of [...cues].sort((a, b) => a.start - b.start)) {
    if (line.start >= duration || captions.length >= 3000 || line.text.length > 512) {
      changed = true
      continue
    }
    const last = captions.at(-1)
    if (last && last.end > line.start) {
      changed = true
      if (last.start === line.start) {
        last.text = (last.text + '\n' + line.text).slice(0, 512)
        continue
      }
      last.end = line.start
    }
    const end = Math.min(duration, line.end)
    if (end !== line.end) changed = true
    captions.push({
      id: 'sub-' + captions.length,
      start: line.start,
      end,
      text: line.text,
      x: 0.5,
      y: 0.85,
      background: '#13151b',
      color: '#ffffff',
      size: 40,
      effect: 'none',
    })
  }
  return { captions, changed }
}
