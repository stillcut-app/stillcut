import { clipDuration, duration, type Caption, type Project, type Span } from '../engine/model.ts'
import { readSubtitles, type Cue } from '../imports/sidecars.ts'
import { minSpan } from './edit.ts'

export type { Cue }
export type Interval = Pick<Span, 'start' | 'end'>
export type Highlight = Interval & { title: string; reason: string }
export type Line = Cue & { id: string }
const epsilon = 1e-8
export const maxLines = 3000
export const maxText = 512

const pad = (n: number) => String(n).padStart(2, '0')

/** Work in integer milliseconds so fractional seconds can carry into minutes. */
export function stamp(seconds: number, srt = false) {
  if (!Number.isFinite(seconds)) return ''
  const ms = Math.max(0, Math.round(seconds * 1000))
  const hours = Math.floor(ms / 3600000)
  const minutes = Math.floor(ms / 60000) % 60
  const whole = Math.floor(ms / 1000) % 60
  return (
    (srt || hours ? pad(hours) + ':' : '') +
    pad(minutes) +
    ':' +
    pad(whole) +
    (srt ? ',' : '.') +
    String(ms % 1000).padStart(3, '0')
  )
}

export function seconds(value: string) {
  const text = value.trim().replace(',', '.')
  if (/^(?:\d{1,9}(?:\.\d{0,6})?|\.\d{1,6})$/.test(text)) return Number(text)
  const m = /^(?:(\d{1,4}):)?(\d{1,3}):([0-5]?\d)(?:\.(\d{0,6}))?$/.exec(text)
  if (!m || (m[1] && Number(m[2]) > 59)) return NaN
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number('0.' + (m[4] || 0))
}

export function rangeIssue({ start, end }: Interval, total: number) {
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'Enter seconds or a time like 01:24.500.'
  if (start < 0 || end > total + epsilon) return 'Choose times between zero and ' + stamp(total) + '.'
  if (end - start < Math.min(total, minSpan) - epsilon)
    return 'End the clip at least 0.08 seconds after its start.'
  return ''
}

/** Join in timeline order. Overlapping suggestions should never repeat footage. */
export function rangesForCut(items: Interval[], total: number) {
  if (!items.length) throw new Error('Choose a range to keep.')
  const ranges: Interval[] = []
  for (const item of [...items].sort((a, b) => a.start - b.start)) {
    const error = rangeIssue(item, total)
    if (error) throw new Error(error)
    const prev = ranges.at(-1)
    if (prev && item.start < prev.end - epsilon) prev.end = Math.max(prev.end, item.end)
    else ranges.push({ start: item.start, end: Math.min(item.end, total) })
  }
  return ranges
}

/** All input ranges are on the edited timeline. Retain the original media
 * references, source-relative masks, framing and per-clip audio settings. */
export function makeCut(doc: Project, items: Interval[]): Project {
  const total = duration(doc)
  const ranges = rangesForCut(items, total)
  if (ranges.length === 1 && ranges[0].start === 0 && ranges[0].end === total) return doc
  const clips: Project['clips'] = []
  const zooms: Project['zooms'] = []
  const captions: Project['captions'] = []
  let outputTime = 0
  for (const range of ranges) {
    let offset = 0
    for (const source of doc.clips) {
      if (offset >= range.end - epsilon) break
      const until = offset + clipDuration(source)
      const lo = Math.max(offset, range.start)
      const hi = Math.min(until, range.end)
      if (hi - lo > epsilon) {
        clips.push({
          ...source,
          id: crypto.randomUUID(),
          start: lo === offset ? source.start : source.start + (lo - offset) * source.speed,
          end: hi === until ? source.end : source.start + (hi - offset) * source.speed,
        })
      }
      offset = until
    }
    // Effects can span source cuts or intersect multiple kept ranges. Give
    // each fragment a unique identity so edits affect only that fragment.
    const keep = <T extends Span>(all: T[], into: T[]) => {
      for (const item of all) {
        const lo = Math.max(item.start, range.start)
        const hi = Math.min(item.end, range.end)
        if (hi - lo <= epsilon) continue
        into.push({
          ...item,
          id: crypto.randomUUID(),
          start: outputTime + (lo - range.start),
          end: outputTime + (hi - range.start),
        })
      }
    }
    keep(doc.zooms, zooms)
    keep(doc.captions, captions)
    outputTime += range.end - range.start
  }
  if (!clips.length) throw new Error('Choose a range with visible footage.')
  return { ...doc, clips, zooms, captions }
}

const validCue = (c: Cue) =>
  Number.isFinite(c?.start) &&
  Number.isFinite(c?.end) &&
  c.start >= 0 &&
  c.end > c.start &&
  typeof c.text === 'string' &&
  !!c.text.trim()

/** Transcription timestamps refer to the unedited recording. A single spoken
 * line may survive at several distinct positions, or be removed entirely.
 * A simple split, even with a speed change, must not duplicate a caption. */
export function sourceTranscript(doc: Project, input: Cue[]) {
  const sorted = input.filter(validCue).sort((a, b) => a.start - b.start)
  let latest = 0
  const until = sorted.map(c => (latest = Math.max(latest, c.end)))
  const result: Cue[] = []
  const previous = new Map<number, { cue: Cue; sourceEnd: number }>()
  let offset = 0
  let clipped = sorted.length !== input.length
  for (const clip of doc.clips) {
    // Find the first possibly overlapping cue without rescanning a long
    // transcript for every split, even after reordering the clips.
    let low = 0
    let high = until.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (until[mid] <= clip.start) low = mid + 1
      else high = mid
    }
    for (let i = low; i < sorted.length && sorted[i].start < clip.end; i++) {
      const c = sorted[i]
      const from = Math.max(c.start, clip.start)
      const to = Math.min(c.end, clip.end)
      if (from >= to - epsilon) continue
      const start = offset + (from - clip.start) / clip.speed
      const end = offset + (to - clip.start) / clip.speed
      const old = previous.get(i)
      if (old && Math.abs(old.cue.end - start) < epsilon && Math.abs(old.sourceEnd - from) < epsilon) {
        old.cue.end = end
        old.sourceEnd = to
      } else {
        const cue = { start, end, text: c.text.trim() }
        result.push(cue)
        previous.set(i, { cue, sourceEnd: to })
      }
      if (from !== c.start || to !== c.end) clipped = true
      if (result.length > maxLines) throw new Error('Use a shorter transcript with up to 3,000 lines.')
    }
    offset += clipDuration(clip)
  }
  return { cues: result, clipped: clipped || sorted.length !== previous.size }
}

/** A subtitle sidecar is timed to the current composition, unlike a source transcript. */
export function importSubtitles(text: string, total: number) {
  const { cues, skipped } = readSubtitles(text.replace(/^\uFEFF/, ''))
  const result = cues.filter(c => validCue(c) && c.start < total).sort((a, b) => a.start - b.start)
  if (!result.length) throw new Error('Choose an SRT or VTT file with lines inside this timeline.')
  if (result.length > maxLines) throw new Error('Import up to 3,000 lines at a time.')
  return {
    cues: result.map(c => ({ ...c, end: Math.min(c.end, total) })),
    skipped: skipped + cues.length - result.length,
    shortened: result.some(c => c.end > total),
  }
}

export function cueIssue(lines: Cue[], total: number) {
  if (lines.length > maxLines) return { index: maxLines, message: 'Keep up to 3,000 lines.' }
  for (const [index, cue] of lines.entries()) {
    let issue = ''
    if (!cue.text.trim()) issue = 'needs text'
    else if (cue.text.length > maxText) issue = 'is longer than 512 characters'
    else if (!validCue(cue) || cue.end > total + epsilon) issue = 'needs valid times inside the video'
    else if (Math.round(cue.end * 1000) <= Math.round(cue.start * 1000))
      issue = 'is shorter than one millisecond'
    else if (index && cue.start < lines[index - 1].end - epsilon)
      issue = 'overlaps or precedes the previous line'
    if (issue) return { index, message: 'Line ' + (index + 1) + ' ' + issue + '.' }
  }
}

/** Whitelist just these three fields for an explicit highlight request. */
export function timedLines(lines: Cue[], total: number): Cue[] {
  if (!lines.length) throw new Error('Add a transcript first.')
  const issue = cueIssue(lines, total)
  if (issue) throw new Error(issue.message)
  return lines.map(({ start, end, text }) => ({ start, end, text: text.trim() }))
}

export function withCaptions(doc: Project, lines: Line[]): Project {
  const styles = new Map(doc.captions.map(c => [c.id, c]))
  const captions = timedLines(lines, duration(doc)).map((c, i): Caption => {
    const id = lines[i].id
    const existing = styles.get(id)
    if (existing) return { ...existing, ...c }
    return { ...c, id, x: 0.5, y: 0.85, background: '#13151b', color: '#ffffff', size: 40, effect: 'none' }
  })
  return { ...doc, captions }
}

export function toSrt(lines: Cue[], total: number) {
  return (
    timedLines(lines, total)
      .map(({ start, end, text }, i) =>
        [
          i + 1,
          stamp(start, true) + ' --> ' + stamp(end, true),
          text.replace(/\r\n?/g, '\n').replace(/\n(?:[ \t]*\n)+/g, '\n'),
        ].join('\n'),
      )
      .join('\n\n') + '\n'
  )
}

export function reviewHighlights(input: Highlight[], total: number) {
  const result: Highlight[] = []
  for (const h of input) {
    if (!h || typeof h.title !== 'string' || !h.title.trim() || rangeIssue(h, total)) continue
    const reason = typeof h.reason === 'string' ? h.reason.trim().slice(0, 500) : ''
    result.push({ start: h.start, end: h.end, title: h.title.trim().slice(0, 100), reason })
  }
  if (!result.length)
    throw new Error('No usable ranges were returned. Review your transcript or try another request.')
  return result.sort((a, b) => a.start - b.start)
}
