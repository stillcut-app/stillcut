// Public API clients can create snapshots too. Never pass arbitrary JSON to
// the renderer, follow a remote image URL or accept a local file reference.
import * as v from 'valibot'
import { browserBrands, type Project } from '../engine/model.ts'
import type { Work } from '../projects'

const real = (lo = -1e6, hi = 1e6) => v.pipe(v.number(), v.finite(), v.minValue(lo), v.maxValue(hi))
const text = (size: number) => v.pipe(v.string(), v.maxLength(size))
const color = text(96)
const time = real(0, 172800)
const id = v.pipe(text(128), v.nonEmpty())
const point = { x: real(-5, 5), y: real(-5, 5) }
const interval = { start: time, end: time }
const span = { id, ...interval }
const position = v.object(point)
const asset = v.pipe(
  v.string(),
  v.regex(
    /^(?:\/(?:glacier\.svg|iris\.svg|ember\.svg|tide\.svg|valley\.webp|summit\.webp|wallpapers\/(?:altai\.png|icecold\.png|honeywave\.jpg))|data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+|)$/,
  ),
)
const project = v.object({
  motionBlur: v.optional(real(0, 100)),
  pointer: v.optional(
    v.object({
      x: real(0, 1),
      y: real(0, 1),
      enabled: v.boolean(),
      hidden: v.optional(v.boolean()),
      style: v.picklist(['classic', 'light', 'breeze', 'hand', 'spot', 'cross']),
      color,
      size: real(35, 320),
      halo: v.boolean(),
      smooth: real(0, 100),
      follow: v.boolean(),
      pulse: v.boolean(),
      path: v.optional(
        v.pipe(
          v.array(v.object({ time, x: v.optional(real(0, 1)), y: v.optional(real(0, 1)) })),
          v.maxLength(16000),
        ),
      ),
      clicks: v.optional(
        v.pipe(v.array(v.object({ time, x: real(0, 1), y: real(0, 1) })), v.maxLength(4096)),
      ),
    }),
  ),
  crop: v.object({ ...point, width: real(0.000001, 1.001), height: real(0.000001, 1.001) }),
  ratio: real(0, 100),
  padding: real(0, 49),
  radius: real(0, 500),
  border: real(0, 100),
  borderColor: color,
  shadow: real(0, 150),
  background: v.object({
    type: v.picklist(['none', 'color', 'gradient', 'image']),
    color,
    end: color,
    angle: real(-3600, 3600),
    image: v.optional(asset),
    blur: real(0, 100),
    noise: real(0, 100),
  }),
  frame: v.picklist(['none', 'mac', 'browser']),
  browserBrand: v.optional(v.picklist(browserBrands)),
  browserDark: v.optional(v.boolean()),
  frameTitle: text(1024),
  watermark: text(2048),
  rotate: real(-3600, 3600),
  tiltX: real(-80, 80),
  tiltY: real(-80, 80),
  ...point,
  scale: real(0.01, 20),
  clips: v.pipe(
    v.array(v.object({ ...span, speed: real(0.05, 16), volume: real(0, 3), muted: v.boolean() })),
    v.minLength(1),
    v.maxLength(4096),
  ),
  captions: v.pipe(
    v.array(
      v.object({
        ...span,
        ...point,
        text: text(12000),
        color,
        background: color,
        size: real(1, 1000),
        effect: v.optional(v.picklist(['none', 'fade', 'rise', 'pop'])),
      }),
    ),
    v.maxLength(4096),
  ),
  zooms: v.pipe(
    v.array(
      v.object({
        ...span,
        ...point,
        scale: real(1, 10),
        ease: real(0, 60),
        tiltX: v.optional(real(-80, 80)),
        tiltY: v.optional(real(-80, 80)),
        rotate: v.optional(real(-3600, 3600)),
        auto: v.optional(v.boolean()),
      }),
    ),
    v.maxLength(4096),
  ),
  annotations: v.pipe(
    v.array(
      v.object({
        id,
        ...point,
        type: v.picklist([
          'pen',
          'arrow',
          'box',
          'ellipse',
          'highlighter',
          'pin',
          'text',
          'redact',
          'pixelate',
        ]),
        size: real(0.01, 2000),
        color,
        fill: v.optional(v.boolean()),
        text: v.optional(text(12000)),
        x2: v.optional(real(-5, 5)),
        y2: v.optional(real(-5, 5)),
        points: v.optional(v.array(position)),
      }),
    ),
    v.maxLength(4096),
  ),
})
export const cuesSchema = v.pipe(v.array(v.object({ ...interval, text: text(12000) })), v.maxLength(4096))
const schema = v.object({
  version: v.optional(v.literal(1)),
  doc: v.optional(project),
  thumb: v.optional(v.pipe(text(420000), v.regex(/^(?:data:image\/jpeg;base64,[A-Za-z0-9+/=]+|)$/))),
  cursor: v.optional(time),
  mode: v.optional(v.picklist(['static', 'motion'])),
  clip: v.optional(v.boolean()),
  tags: v.optional(v.pipe(v.array(text(100)), v.maxLength(128))),
  star: v.optional(v.boolean()),
  points: v.optional(v.array(v.object({ ...point, time }))),
  transcript: v.optional(cuesSchema),
  importDetails: v.optional(
    v.object({
      provider: v.picklist(['loom', 'cap', 'other']),
      fileName: text(4096),
      description: v.optional(text(100000)),
      transcript: v.optional(text(800000)),
      chapters: v.optional(v.array(v.object({ time, title: text(1024) }))),
    }),
  ),
})
export function validate(
  data: unknown,
): Partial<
  Pick<
    Work,
    'mode' | 'thumb' | 'clip' | 'star' | 'tags' | 'cursor' | 'points' | 'transcript' | 'importDetails'
  >
> & { doc?: Project } {
  const result = v.safeParse(schema, data)
  const message = 'These edits can’t be opened safely. Update Stillcut or open the original from the API.'
  if (!result.success) throw new Error(message)
  const { version: _version, ...value } = result.output
  const d = value.doc
  if (d) {
    if (
      d.pointer?.path?.some(
        (p, i, path) => (p.x === undefined) !== (p.y === undefined) || (i > 0 && path[i - 1].time > p.time),
      ) ||
      d.pointer?.clicks?.some((p, i, clicks) => i > 0 && clicks[i - 1].time > p.time)
    )
      throw new Error(message)
    if (
      d.clips.some(c => c.end <= c.start) ||
      d.clips.reduce((n, c) => n + (c.end - c.start) / c.speed, 0) > 172800
    )
      throw new Error(message)
    for (const track of [d.clips, d.annotations, d.captions, d.zooms])
      if (new Set(track.map(t => t.id)).size !== track.length) throw new Error(message)
    if (d.annotations.some(a => ['pen', 'highlighter'].includes(a.type) && !a.points?.length))
      throw new Error(message)
  }
  return value
}
export function validateCues(input: unknown) {
  const result = v.safeParse(cuesSchema, input)
  if (!result.success || result.output.some(cue => cue.end <= cue.start))
    throw new Error('The transcript is incomplete. Try again.')
  return result.output
}
