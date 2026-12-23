import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  checkSnapshot,
  browserBrand,
  flag,
  choice,
  duration,
  effects,
  integer,
  interval,
  length,
  list,
  real,
  requireThat,
  shape,
  time,
  unit,
} from './schema.mjs'

// The six Studio looks (web/src/studio/savedLooks.tsx). Only design
// properties change. A look cannot carry text, source paths or marks.
const ratios = { source: 0, '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '4:3': 4 / 3, '4:5': 4 / 5, '3:2': 1.5 }
const looks = {
  plain: look({}, { padding: 0, radius: 0, shadow: 0 }),
  paper: look({ type: 'color', color: '#f3f2ee', noise: 3 }, { padding: 9, radius: 16, shadow: 16 }),
  mist: look(
    { type: 'gradient', color: '#eaf5ff', end: '#9ab9e8', angle: 150 },
    { frame: 'mac', border: 2, shadow: 30 },
  ),
  clay: look(
    { type: 'gradient', color: '#ffeadb', end: '#de957e', angle: 125, noise: 5 },
    { radius: 45, padding: 12, shadow: 28 },
  ),
  slate: look(
    { type: 'gradient', color: '#414958', end: '#11131a', angle: 154 },
    { frame: 'browser', padding: 9, radius: 15, shadow: 32, border: 2, borderColor: '#687381' },
  ),
  summit: look(
    { type: 'image', image: '/summit.webp', blur: 4 },
    { padding: 13, radius: 30, border: 2, shadow: 42 },
  ),
}
function look(bg, style) {
  return {
    padding: 10,
    radius: 24,
    border: 0,
    borderColor: '#ffffff',
    frame: 'none',
    shadow: 24,
    background: { type: 'none', color: '#b5dbff', end: '#6651e5', angle: 135, blur: 0, noise: 0, ...bg },
    ...style,
  }
}

const rect = { x: unit, y: unit, width: real(0.000001, 1), height: real(0.000001, 1) }
const clip = { ...integer(1, 4096), description: 'One-based clip number in the current timeline.' }
const op = (name, required, optional) => shape({ op: choice(name), ...required }, optional)
export const edits = list(
  {
    anyOf: [
      op('look', { name: choice(...Object.keys(looks)) }),
      op('browser', { brand: browserBrand }, { dark: flag }),
      op(
        'canvas',
        {},
        {
          aspect: choice(...Object.keys(ratios)),
          padding: real(0, 45),
          radius: real(0, 500),
          border: real(0, 50),
          shadow: real(0, 100),
        },
      ),
      op('crop', rect),
      op('redact', rect),
      op('trim', interval),
      op('split', { at: time }),
      op('speed', { clip, rate: real(0.25, 4) }),
      op('mute', {}, { clip }),
      op('zoom', { ...interval, x: unit, y: unit, scale: real(1.05, 5) }, { ease: real(0, 2) }),
      op('motionBlur', { percent: real(0, 100) }),
      op('captionStyle', { effect: effects }, { size: real(12, 96) }),
    ],
  },
  16,
  1,
)

// API-created originals can still have an empty snapshot. Use the same
// defaults as createProject() without reading a source or thumbnail.
function defaults(media) {
  return {
    ...looks.plain,
    motionBlur: 0,
    crop: { x: 0, y: 0, width: 1, height: 1 },
    ratio: 0,
    frameTitle: '',
    watermark: '',
    rotate: 0,
    tiltX: 0,
    tiltY: 0,
    x: 0,
    y: 0,
    scale: 1,
    annotations: [],
    zooms: [],
    captions: [],
    clips: [
      { id: 'take-1', start: 0, end: media.video ? media.duration : 5, speed: 1, volume: 1, muted: false },
    ],
  }
}
const mode = media => media.snapshot.mode ?? (media.video ? 'motion' : 'static')
const epsilon = 1e-8
const min = 0.08
const spanMessage = 'Use a range of at least 0.08 seconds on the current composition timeline.'
function checkRange(start, end, total) {
  requireThat(end <= total + epsilon && end - start >= min - epsilon, spanMessage)
}

// Map edits in composition seconds. Source-relative cursor paths, click
// samples, transcripts, crops and permanent covers remain on the original.
function trim(doc, edit) {
  const { start, end } = edit
  const clips = []
  let offset = 0
  for (const clip of doc.clips) {
    const until = offset + length(clip)
    const a = Math.max(start, offset),
      b = Math.min(end, until)
    if (b - a > epsilon)
      clips.push({
        ...clip,
        start: a === offset ? clip.start : clip.start + (a - offset) * clip.speed,
        end: b === until ? clip.end : clip.start + (b - offset) * clip.speed,
      })
    offset = until
  }
  doc.clips = clips
  return t => Math.max(0, Math.min(t, end) - start)
}

function resize(doc, index, rate) {
  const c = doc.clips[index]
  requireThat(c, 'Inspect the project for the current one-based clip number.')
  const offset = doc.clips.slice(0, index).reduce((n, item) => n + length(item), 0)
  const old = length(c)
  c.speed = rate
  const next = length(c)
  requireThat(next >= min - epsilon, 'This speed would make the clip shorter than 0.08 seconds.')
  return t => (t <= offset ? t : t >= offset + old ? t + next - old : offset + ((t - offset) * next) / old)
}

function retime(value, map) {
  for (const track of ['zooms', 'captions']) {
    value.doc[track] = value.doc[track]
      .map(s => ({ ...s, start: map(s.start), end: map(s.end) }))
      .filter(s => s.end - s.start > epsilon)
  }
  if (value.cursor !== undefined) value.cursor = map(value.cursor)
}

function split(doc, t) {
  let offset = 0
  for (const [i, c] of doc.clips.entries()) {
    const until = offset + length(c)
    if (t >= offset + min - epsilon && t <= until - min + epsilon) {
      const source = c.start + (t - offset) * c.speed
      doc.clips.splice(i, 1, { ...c, end: source }, { ...c, start: source, id: randomUUID() })
      return
    }
    offset = until
  }
  requireThat(false, 'Split inside one clip, at least 0.08 seconds from both ends.')
}

function inside(crop, x, y, w = 0, h = 0) {
  requireThat(
    x >= crop.x &&
      y >= crop.y &&
      x + w <= Math.min(1, crop.x + crop.width) + epsilon &&
      y + h <= Math.min(1, crop.y + crop.height) + epsilon,
    'Choose coordinates inside the current crop.',
  )
}

function edit(media, value, e) {
  const d = value.doc
  if (e.op === 'look') {
    const preset = looks[e.name]
    requireThat(
      !d.frameTitle.trim() || d.frame !== 'none' || preset.frame === 'none',
      'A frame would expose a hidden frame title. Choose a frameless look or review the title in Studio.',
    )
    Object.assign(d, preset)
    delete d.browserBrand
    delete d.browserDark
    return
  }
  if (e.op === 'browser') {
    requireThat(
      !d.frameTitle.trim() || d.frame !== 'none',
      'This frame would expose a hidden title. Review it in Studio first.',
    )
    d.frame = 'browser'
    d.browserBrand = e.brand
    d.browserDark = e.dark ?? false
    return
  }
  if (e.op === 'canvas') {
    if (e.aspect !== undefined) d.ratio = ratios[e.aspect]
    for (const k of ['padding', 'radius', 'border', 'shadow']) if (e[k] !== undefined) d[k] = e[k]
    return
  }
  if (e.op === 'crop' || e.op === 'redact') {
    const { x, y, width, height } = e
    inside(d.crop, x, y, width, height)
    requireThat(width * media.width >= 1 && height * media.height >= 1, 'Choose at least one source pixel.')
    if (e.op === 'crop') {
      // The comparison tolerance above must never expand a prior crop.
      d.crop = {
        x,
        y,
        width: Math.min(width, 1 - x, d.crop.x + d.crop.width - x),
        height: Math.min(height, 1 - y, d.crop.y + d.crop.height - y),
      }
    } else
      d.annotations.push({
        id: randomUUID(),
        type: 'redact',
        color: '#000000',
        size: 2,
        x,
        y,
        x2: x + width,
        y2: y + height,
      })
    return
  }
  requireThat(mode(media) === 'motion', 'Use a motion project for timeline edits.')
  switch (e.op) {
    case 'trim':
      checkRange(e.start, e.end, duration(d))
      if (e.start === 0 && Math.abs(e.end - duration(d)) < epsilon) break
      retime(value, trim(d, e))
      break
    case 'split':
      split(d, e.at)
      break
    case 'speed':
      if (d.clips[e.clip - 1]?.speed === e.rate) break
      retime(value, resize(d, e.clip - 1, e.rate))
      break
    case 'mute':
      requireThat(media.video, 'This is a still image.')
      requireThat(e.clip === undefined || e.clip <= d.clips.length, 'Choose an existing clip.')
      for (const [i, c] of d.clips.entries()) if (!e.clip || i + 1 === e.clip) c.muted = true
      break
    case 'zoom': {
      const { x, y, start, end, scale } = e
      inside(d.crop, x, y)
      checkRange(start, end, duration(d))
      requireThat(!d.zooms.some(z => start < z.end && end > z.start), 'Choose a time with no other zoom.')
      const ease = e.ease ?? Math.min(0.3, (end - start) / 2)
      requireThat(ease <= (end - start) / 2 + epsilon, 'Zoom ease must fit within half of the duration.')
      d.zooms.push({ id: randomUUID(), x, y, start, end, scale, ease, auto: false })
      break
    }
    case 'motionBlur':
      d.motionBlur = e.percent
      break
    case 'captionStyle':
      requireThat(d.captions.length, 'This timeline has no captions.')
      for (const c of d.captions) {
        c.effect = e.effect
        if (e.size !== undefined) c.size = e.size
      }
      break
    default:
      requireThat(false, 'Unsupported edit.')
  }
}

export function prepare(media, changes) {
  const next = structuredClone(media.snapshot)
  next.version = 1
  next.doc ??= defaults(media)
  for (const e of changes) edit(media, next, e)
  requireThat(
    !isDeepStrictEqual(next.doc, media.snapshot.doc ?? defaults(media)),
    'These settings already match the project.',
  )
  // Never reuse a pre-mask or pre-crop thumbnail. Studio will generate
  // a new one the next time it saves a rendered preview.
  next.thumb = ''
  checkSnapshot(next, media)
  return next
}

// Every output field is explicitly selected. Even IDs inside the project,
// frame titles, tags, colors and file names are arbitrary untrusted text.
export function summary(media) {
  const d = media.snapshot.doc ?? defaults(media)
  return {
    projectId: media.id,
    revision: media.revision,
    media: media.video ? 'video' : 'image',
    width: media.width,
    height: media.height,
    mode: mode(media),
    seconds: duration(d),
    clips: d.clips.length,
    mutedClips: d.clips.filter(c => c.muted).length,
    captions: d.captions.length,
    zooms: d.zooms.length,
    marks: d.annotations.length,
    solidMasks: d.annotations.filter(a => a.type === 'redact').length,
    pixelatedMasks: d.annotations.filter(a => a.type === 'pixelate').length,
    crop: d.crop,
    aspectRatio: d.ratio,
    background: d.background.type,
    frame: d.frame,
    ...(d.frame === 'browser' && d.browserBrand
      ? { browserBrand: d.browserBrand, browserDark: d.browserDark ?? false }
      : {}),
    padding: d.padding,
    radius: d.radius,
    border: d.border,
    shadow: d.shadow,
    motionBlur: d.motionBlur ?? 0,
  }
}

export function inspect(media, offset = 0) {
  const d = media.snapshot.doc ?? defaults(media)
  const end = offset + 24
  let t = d.clips.slice(0, offset).reduce((n, c) => n + length(c), 0)
  const clipTimes = d.clips.slice(offset, end).map((c, i) => {
    const start = t
    t += length(c)
    return {
      clip: offset + i + 1,
      start,
      end: t,
      sourceStart: c.start,
      sourceEnd: c.end,
      speed: c.speed,
      muted: c.muted,
      volume: c.volume,
    }
  })
  return {
    ...summary(media),
    offset,
    clipTimes,
    zoomTimes: d.zooms
      .slice(offset, end)
      .map(({ start, end, x, y, scale, ease }) => ({ start, end, x, y, scale, ease })),
    captionTimes: d.captions
      .slice(offset, end)
      .map(({ start, end, effect, size }) => ({ start, end, effect, size })),
    nextOffset: Math.max(d.clips.length, d.zooms.length, d.captions.length) > end ? end : null,
  }
}
