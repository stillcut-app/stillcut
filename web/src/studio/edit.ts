import {
  clipDuration,
  duration,
  locate,
  type Clip,
  type Project,
  type Span,
  type Zoom,
  type Annotation,
  type Point,
} from '../engine/model.ts'
const id = () => crypto.randomUUID()

export type Selection = { kind: 'clips' | 'zooms' | 'captions' | 'annotations'; id: string } | null
export type Section = 'background' | 'style' | 'transform' | 'draw' | 'layout' | 'selection' | 'pointer'
export type Edit = (next: Partial<Project>, group?: string) => void
export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
export const tidy = (n: number) => Math.round(n * 1000) / 1000
export const minSpan = 0.08

// Keep trim handles on the source. Increasing playback speed can make
// an existing clip shorter than the minimum. Allow it to grow without jumping.
export function trimLimits(clip: Clip, sourceDuration: number) {
  const minimum = minSpan * clip.speed
  return {
    maxStart: clamp(Math.max(clip.start, clip.end - minimum), 0, sourceDuration),
    minEnd: clamp(Math.min(clip.end, clip.start + minimum), 0, sourceDuration),
  }
}

export function updateIn<T extends { id: string }>(list: T[], key: string, value: Partial<T>): T[] {
  return list.map(x => (x.id === key ? { ...x, ...value } : x))
}
/** Once adjusted by hand a click zoom must survive the next automatic pass. */
export function changeZoom(zooms: Zoom[], key: string, patch: Partial<Zoom>) {
  const source = zooms.find(z => z.id === key)
  if (!source || !(Object.keys(patch) as (keyof Zoom)[]).some(k => k !== 'auto' && source[k] !== patch[k]))
    return zooms
  return updateIn(zooms, key, { ...patch, auto: false })
}
export function split(p: Project, t: number) {
  const at = locate(p, t)
  if (t - at.offset < minSpan - 1e-6 || at.offset + clipDuration(at.clip) - t < minSpan - 1e-6) return
  const clips = p.clips.slice()
  const next = { ...at.clip, start: at.sourceTime, id: id() }
  clips.splice(at.index, 1, { ...at.clip, end: at.sourceTime }, next)
  return { clips, selected: next.id }
}

// Map effects along with source frames when a clip changes length.
export function changeClip(doc: Project, key: string, next?: Partial<Clip>) {
  let offset = 0
  for (const c of doc.clips) {
    if (c.id === key) break
    offset += clipDuration(c)
  }
  const clip = doc.clips.find(x => x.id === key)
  if (!clip) return {}
  const replacement = next ? { ...clip, ...next } : null
  const clips = replacement ? updateIn(doc.clips, key, replacement) : doc.clips.filter(x => x !== clip)
  if (!clips.length) return {}
  if (
    replacement &&
    replacement.start === clip.start &&
    replacement.end === clip.end &&
    replacement.speed === clip.speed
  ) {
    // A drag can return to its original value after an intermediate trim
    // removed an effect. Restore both tracks from the gesture's start.
    if (next && ('start' in next || 'end' in next || 'speed' in next))
      return { clips, zooms: doc.zooms, captions: doc.captions }
    return { clips }
  }
  const old = clipDuration(clip),
    length = replacement ? clipDuration(replacement) : 0
  const map = (n: number) => {
    if (n <= offset) return n
    if (n >= offset + old - 0.000001) return n + length - old
    if (!replacement) return offset
    return (
      offset +
      clamp(((n - offset) * clip.speed + clip.start - replacement.start) / replacement.speed, 0, length)
    )
  }
  const shift = <T extends Span>(items: T[]) =>
    items
      .map(x => ({ ...x, start: map(x.start), end: map(x.end) }))
      .filter(x => x.end - x.start >= minSpan - 1e-6)
  return { clips, zooms: shift(doc.zooms), captions: shift(doc.captions) }
}

// A split screenshot inherits a nonzero synthetic start. Normalize that
// clock before changing its length so existing effects keep their local time.
export function changeStillLength(doc: Project, key: string, value: number): Partial<Project> {
  const clip = doc.clips.find(c => c.id === key)
  if (!clip || !Number.isFinite(value)) return {}
  const length = clipDuration(clip)
  const end = clamp(value, minSpan, 60)
  if (Math.abs(length - end) < 1e-8) return { clips: doc.clips, zooms: doc.zooms, captions: doc.captions }
  const clips = updateIn<Clip>(doc.clips, key, { start: 0, end: length, speed: 1 })
  return changeClip({ ...doc, clips }, key, { end })
}

// The overall preset retimes a split still as one composition. Only offer
// durations that keep every clip, caption and zoom individually editable.
export function minStillDuration(doc: Project) {
  if (doc.clips.length === 1) return minSpan
  let shortest = Infinity
  for (const clip of doc.clips) shortest = Math.min(shortest, clipDuration(clip))
  for (const spans of [doc.captions, doc.zooms])
    for (const s of spans) shortest = Math.min(shortest, s.end - s.start)
  return ((minSpan - 1e-6) * duration(doc)) / shortest
}

export function changeStillDuration(doc: Project, seconds: number): Partial<Project> {
  if (!Number.isFinite(seconds) || seconds < minStillDuration(doc) || seconds > 60) return {}
  if (doc.clips.length === 1) return changeStillLength(doc, doc.clips[0].id, seconds)
  const total = duration(doc)
  if (!(total > 0)) return {}
  const scale = seconds / total
  let offset = 0
  const clips = doc.clips.map((clip, i) => {
    const end = i === doc.clips.length - 1 ? seconds - offset : clipDuration(clip) * scale
    offset += end
    return { ...clip, start: 0, end, speed: 1 }
  })
  const retime = <T extends Span>(span: T) => ({
    ...span,
    start: span.start * scale,
    end: Math.min(seconds, span.end * scale),
  })
  return { clips, captions: doc.captions.map(retime), zooms: doc.zooms.map(retime) }
}

/** Swap adjacent clips. A span wholly inside either clip follows its
 * footage. Spans across cuts stay anchored to the composition timeline. */
export function reorderClip(doc: Project, key: string, direction: -1 | 1) {
  const index = doc.clips.findIndex(clip => clip.id === key)
  const target = index + direction
  if (index < 0 || target < 0 || target >= doc.clips.length) return {}
  const left = Math.min(index, target)
  let start = 0
  for (let i = 0; i < left; i++) start += clipDuration(doc.clips[i])
  const first = doc.clips[left]
  const second = doc.clips[left + 1]
  const firstLength = clipDuration(first)
  const secondLength = clipDuration(second)
  const cut = start + firstLength
  const end = cut + secondLength
  const nextCut = start + secondLength
  const nextEnd = nextCut + firstLength
  const epsilon = 1e-8
  const move = <T extends Span>(span: T, from: number, to: number, limit: number): T => {
    function at(t: number) {
      const local = t - from
      if (local <= epsilon) return to
      return to + local >= limit - epsilon ? limit : to + local
    }
    return { ...span, start: at(span.start), end: at(span.end) }
  }
  const relocate = <T extends Span>(span: T): T => {
    if (span.start >= start - epsilon && span.end <= cut + epsilon) return move(span, start, nextCut, nextEnd)
    if (span.start >= cut - epsilon && span.end <= end + epsilon) return move(span, cut, start, nextCut)
    return span
  }
  const clips = doc.clips.slice()
  clips.splice(left, 2, second, first)
  const zooms = doc.zooms.map(relocate)
  const captions = doc.captions.map(relocate)
  // An effect spanning a cut stays anchored. Never layer another effect
  // onto it, since that would hide the smaller one and change the render.
  const overlaps = (items: Span[]) => {
    const sorted = items.slice().sort((a, b) => a.start - b.start)
    return sorted.some((item, i) => i > 0 && item.start < sorted[i - 1].end - epsilon)
  }
  if (overlaps(zooms) || overlaps(captions)) return {}
  return { clips, zooms, captions }
}

export function emptyTime(spans: Span[], max: number, t: number, target: number) {
  const available: { start: number; end: number }[] = []
  let from = 0
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    if (s.start - from >= minSpan) available.push({ start: from, end: s.start })
    from = Math.max(from, s.end)
  }
  if (max - from >= minSpan) available.push({ start: from, end: max })
  const space =
    available.find(s => t >= s.start && t < s.end) || available.find(s => t < s.end) || available.at(-1)
  if (!space) return
  const size = Math.min(target, space.end - space.start)
  const start = clamp(t, space.start, space.end - size)
  return { id: id(), start, end: start + size }
}
export function spanLimits(items: Span[], s: Span, total: number) {
  let left = 0,
    right = total
  for (const other of items) {
    if (other.id === s.id) continue
    if (other.end <= s.start + 1e-6) left = Math.max(left, other.end)
    if (other.start >= s.end - 1e-6) right = Math.min(right, other.start)
  }
  return { left, right }
}

export function moveSpan(s: Span, bounds: { left: number; right: number }, delta: number, handle: string) {
  const { left, right } = bounds
  const length = s.end - s.start
  if (handle === 'in') return { ...s, start: clamp(s.start + delta, left, s.end - minSpan) }
  if (handle === 'out') return { ...s, end: clamp(s.end + delta, s.start + minSpan, right) }
  const start = clamp(s.start + delta, left, right - length)
  return { ...s, start, end: start + length }
}
export function autoZoom(
  p: Project,
  points: { time: number; x: number; y: number }[],
  options = { zoom: 1.75, hold: 1.6, ease: 0.3 },
) {
  const zooms: Project['zooms'] = []
  let offset = 0
  for (const clip of p.clips) {
    const clipEnd = offset + clipDuration(clip)
    let previousEnd = -Infinity
    for (const pos of points) {
      if (pos.time < clip.start || pos.time >= clip.end) continue
      const time = offset + (pos.time - clip.start) / clip.speed
      const lead = options.ease * 0.8
      if (previousEnd > time - lead - 0.01) continue
      const start = Math.max(offset, time - lead),
        end = Math.min(clipEnd, time + options.hold)
      if (end - start < 0.28) continue
      zooms.push({
        id: id(),
        start,
        end,
        scale: options.zoom,
        x: pos.x,
        y: pos.y,
        ease: Math.min(options.ease, (end - start) / 2),
        auto: true,
      })
      previousEnd = end
      if (zooms.length >= 80) return zooms
    }
    offset = clipEnd
  }
  return zooms
}
export function hit(a: Annotation, p: Point) {
  const extra = Math.max(0.016, a.size / 1000)
  if (a.type === 'pin') return Math.hypot(p.x - a.x, p.y - a.y) < extra * 1.5
  if (a.type === 'text')
    return (
      p.x >= a.x - extra &&
      p.x <= a.x + extra * Math.max(2, (a.text?.length || 1) * 0.52) &&
      p.y >= a.y - extra &&
      p.y <= a.y + extra * 1.6
    )
  if (a.points) return a.points.some(v => Math.hypot(p.x - v.x, p.y - v.y) <= extra * 1.5)
  const w = a.x2 ?? a.x,
    h = a.y2 ?? a.y
  return (
    p.x >= Math.min(a.x, w) - extra &&
    p.x <= Math.max(a.x, w) + extra &&
    p.y >= Math.min(a.y, h) - extra &&
    p.y <= Math.max(a.y, h) + extra
  )
}
export function translated(a: Annotation, dx: number, dy: number): Annotation {
  return {
    ...a,
    x: a.x + dx,
    y: a.y + dy,
    x2: a.x2 === undefined ? undefined : a.x2 + dx,
    y2: a.y2 === undefined ? undefined : a.y2 + dy,
    points: a.points?.map(p => ({ x: p.x + dx, y: p.y + dy })),
  }
}
