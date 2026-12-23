// Only the JSON Schema subset we publish. No client-supplied schemas,
// references, dynamic evaluation or third-party validators.
export const real = (minimum, maximum) => ({ type: 'number', minimum, maximum })
export const integer = (minimum, maximum) => ({ ...real(minimum, maximum), type: 'integer' })
export const choice = (...values) => ({ type: 'string', enum: values })
export const browserBrand = choice('safari', 'chrome', 'brave', 'edge', 'arc', 'dia', 'helium', 'tor')
export const text = (maxLength, pattern) => ({ type: 'string', maxLength, ...(pattern && { pattern }) })
export const flag = { type: 'boolean' }
export const list = (items, maxItems = 4096, minItems = 0) => ({ type: 'array', items, minItems, maxItems })
export const shape = (required, optional = {}) => ({
  type: 'object',
  properties: { ...required, ...optional },
  required: Object.keys(required),
  additionalProperties: false,
})
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)

export function valid(schema, value) {
  if (schema.anyOf) return schema.anyOf.some(s => valid(s, value))
  if (schema.enum) return schema.enum.includes(value)
  switch (schema.type) {
    case 'number':
    case 'integer':
      return (
        (schema.type === 'number' ? Number.isFinite(value) : Number.isSafeInteger(value)) &&
        value >= schema.minimum &&
        value <= schema.maximum
      )
    case 'boolean':
      return typeof value === 'boolean'
    case 'string':
      return (
        typeof value === 'string' &&
        value.length <= schema.maxLength &&
        (!schema.pattern || new RegExp(schema.pattern).test(value))
      )
    case 'object':
      return (
        object(value) &&
        schema.required.every(k => Object.hasOwn(value, k)) &&
        Object.keys(value).every(
          k => Object.hasOwn(schema.properties, k) && valid(schema.properties[k], value[k]),
        )
      )
    case 'array':
      return (
        Array.isArray(value) &&
        value.length >= schema.minItems &&
        value.length <= schema.maxItems &&
        value.every(v => valid(schema.items, v))
      )
    default:
      return false
  }
}

// Detached from any web bundle. Mirror the v1 project fields in
// web/src/cloud/validate.ts, rejecting unknown versions and extra fields
// rather than silently dropping an edit that a newer studio understands.
export const time = real(0, 172800)
export const unit = real(0, 1)
export const id = text(22, '^[A-Za-z0-9_-]{22}$')
export const revision = integer(1, Number.MAX_SAFE_INTEGER)
export const interval = { start: time, end: time }
export const effects = choice('none', 'fade', 'rise', 'pop')
const span = { ...interval, id: text(128, '[\\s\\S]') }
const point = { x: real(-5, 5), y: real(-5, 5) }
const position = { x: unit, y: unit }
const color = text(96)
const percent = real(0, 100)
const degrees = real(-3600, 3600)
const angles = { rotate: degrees, tiltX: real(-80, 80), tiltY: real(-80, 80) }
const image = {
  anyOf: [
    choice(
      '',
      '/glacier.svg',
      '/iris.svg',
      '/ember.svg',
      '/tide.svg',
      '/valley.webp',
      '/summit.webp',
      '/wallpapers/altai.png',
      '/wallpapers/icecold.png',
      '/wallpapers/honeywave.jpg',
    ),
    text(1900000, '^data:image/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$'),
  ],
}
const pointer = shape(
  {
    ...position,
    enabled: flag,
    style: choice('classic', 'light', 'breeze', 'hand', 'spot', 'cross'),
    color,
    size: real(35, 320),
    halo: flag,
    smooth: percent,
    follow: flag,
    pulse: flag,
  },
  {
    hidden: flag,
    path: list(shape({ time }, position), 16000),
    clicks: list(shape({ time, ...position })),
  },
)
const project = shape(
  {
    ...point,
    ...angles,
    crop: shape({ ...point, width: real(0.000001, 1.001), height: real(0.000001, 1.001) }),
    ratio: real(0, 100),
    padding: real(0, 49),
    radius: real(0, 500),
    border: percent,
    borderColor: color,
    shadow: real(0, 150),
    scale: real(0.01, 20),
    background: shape(
      {
        type: choice('none', 'color', 'gradient', 'image'),
        color,
        end: color,
        angle: degrees,
        noise: percent,
        blur: percent,
      },
      { image },
    ),
    frame: choice('none', 'mac', 'browser'),
    frameTitle: text(1024),
    watermark: text(2048),
    clips: list(shape({ ...span, speed: real(0.05, 16), volume: real(0, 3), muted: flag }), 4096, 1),
    zooms: list(
      shape({ ...span, ...point, scale: real(1, 10), ease: real(0, 60) }, { ...angles, auto: flag }),
    ),
    captions: list(
      shape(
        { ...span, ...point, text: text(12000), color, background: color, size: real(1, 1000) },
        { effect: effects },
      ),
    ),
    annotations: list(
      shape(
        {
          id: span.id,
          ...point,
          type: choice('pen', 'arrow', 'box', 'ellipse', 'highlighter', 'pin', 'text', 'redact', 'pixelate'),
          size: real(0.01, 2000),
          color,
        },
        { fill: flag, text: text(12000), x2: point.x, y2: point.y, points: list(shape(point), 100000) },
      ),
    ),
  },
  { motionBlur: percent, pointer, browserBrand, browserDark: flag },
)
const snapshot = shape(
  {},
  {
    version: integer(1, 1),
    doc: project,
    cursor: time,
    mode: choice('static', 'motion'),
    thumb: text(420000, '^(?:data:image/jpeg;base64,[A-Za-z0-9+/=]+|)$'),
    tags: list(text(100), 128),
    star: flag,
    clip: flag,
    points: list(shape({ ...point, time }), 100000),
    transcript: list(shape({ ...interval, text: text(12000) })),
    importDetails: shape(
      { provider: choice('loom', 'cap', 'other'), fileName: text(4096) },
      {
        description: text(100000),
        transcript: text(800000),
        chapters: list(shape({ time, title: text(1024) }), 100000),
      },
    ),
  },
)

export const length = clip => (clip.end - clip.start) / clip.speed
export const duration = doc => doc.clips.reduce((total, c) => total + length(c), 0)
export class Issue extends Error {}
export function requireThat(condition, message) {
  if (!condition) throw new Issue(message)
}

export function checkSnapshot(value, source) {
  const incompatible = 'Unsupported project data. Open and save a current copy in Stillcut before editing.'
  requireThat(valid(snapshot, value), incompatible)
  const serialized = JSON.stringify(value)
  requireThat(Buffer.byteLength(serialized) <= 1900000, 'This edit exceeds Stillcut’s snapshot size limit.')
  // Never send a project back with an accidentally pasted Stillcut key.
  requireThat(!/sc_[A-Za-z0-9_-]{43}/.test(serialized), 'Remove the API key from the private project first.')
  const d = value.doc
  // Streamed WebM originals can lack a container duration. A timeline
  // already decoded and saved by Studio is usable, but never invent one.
  if (source.video && !source.duration && !d)
    throw new Issue('Open this recording in Studio and save its timeline before editing.')
  if (!d) return
  requireThat(
    duration(d) <= time.maximum &&
      d.clips.every(c => !source.video || !source.duration || c.end <= source.duration + 0.25),
    incompatible,
  )
  for (const track of [d.clips, d.zooms, d.captions, d.annotations]) {
    requireThat(new Set(track.map(t => t.id)).size === track.length, incompatible)
    if (track !== d.annotations)
      requireThat(
        track.every(s => s.end > s.start),
        incompatible,
      )
  }
  for (const m of d.annotations) {
    if (['pen', 'highlighter'].includes(m.type)) requireThat(m.points?.length, incompatible)
    if (['redact', 'pixelate'].includes(m.type)) {
      requireThat(m.x2 !== undefined && m.y2 !== undefined && m.x !== m.x2 && m.y !== m.y2, incompatible)
    }
  }
  for (const path of [d.pointer?.path, d.pointer?.clicks]) {
    requireThat(
      !path ||
        path.every(
          (p, i) => (p.x === undefined) === (p.y === undefined) && (i === 0 || path[i - 1].time <= p.time),
        ),
      incompatible,
    )
  }
}
