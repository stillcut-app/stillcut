import {
  frameTime,
  locate,
  type CursorSample,
  type PointerLayer,
  type Point,
  type Project,
  type Size,
} from './model.ts'

export function newPointer(path?: CursorSample[], clicks?: PointerLayer['clicks']): PointerLayer {
  return {
    enabled: true,
    x: 0.52,
    y: 0.46,
    style: 'classic',
    size: 100,
    color: '#167aff',
    halo: false,
    smooth: 35,
    follow: !!path?.length,
    pulse: !!clicks?.length,
    path,
    clicks,
  }
}
export const pointers: Record<
  PointerLayer['style'],
  { name: string; d: string; fill: string; stroke: string }
> = {
  classic: {
    name: 'Classic',
    fill: '#141518',
    stroke: '#fff',
    d: 'M0 0 L0 26 L6.4 20.5 L11.6 31.7 L17.4 28.9 L12.2 18 L21 18 Z',
  },
  light: {
    name: 'Light',
    fill: '#fff',
    stroke: '#141518',
    d: 'M0 0 L0 26.4 L6.2 20.5 L10.8 31 L16 28.8 L11.1 18.1 L19 18.1 Z',
  },
  breeze: {
    name: 'Breeze',
    fill: '#292e3a',
    stroke: '#f9fbff',
    d: 'M0 0 Q0 -1 1.4 0 L22.8 19 Q24.5 20.9 21 20.9 L12.2 21.3 L2 28.7 Q0 30.1 0 28 Z',
  },
  hand: {
    name: 'Hand',
    fill: '#fff',
    stroke: '#141518',
    d: 'M-2.7 16 L-2.7 2 C-2.7 -2.7 3 -2.7 3 2 L3 11 C3 7 8.3 7 8.3 11 L8.3 12.5 C8.3 8.7 13.5 9.1 13.5 13 L13.5 15 C14 11 18.9 12 18.9 16 L18.9 20 Q18.9 25 15 31 L0 31 C-1 26 -6.5 22 -10.3 17.8 C-13.1 14.6 -9.4 11.6 -6.2 14.2 L-2.7 17 Z',
  },
  spot: { name: 'Dot', fill: 'currentColor', stroke: '#fff', d: 'M-8 0 A8 8 0 1 1 8 0 A8 8 0 1 1 -8 0' },
  cross: {
    name: 'Crosshair',
    fill: '#fff',
    stroke: '#171717',
    d: 'M-2 -15 H2 V-2 H15 V2 H2 V15 H-2 V2 H-15 V-2 H-2Z',
  },
}

function atOrBefore(samples: CursorSample[], t: number) {
  let lo = 0,
    hi = samples.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (samples[mid].time <= t) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}
function visible(p?: CursorSample): p is CursorSample & Point {
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y)
}

export function pointerAt(pointer: PointerLayer, sourceTime: number): Point | undefined {
  if (!pointer.enabled || pointer.hidden) return
  const path = pointer.path
  if (!pointer.follow || !path?.length) return { x: pointer.x, y: pointer.y }
  const i = atOrBefore(path, sourceTime)
  const p = path[i],
    next = path[i + 1]
  if (!visible(p)) return
  if (!visible(next) || next.time <= p.time) return { x: p.x, y: p.y }
  const t = Math.max(0, Math.min(1, (sourceTime - p.time) / (next.time - p.time)))
  // Smooth a bend through nearby samples. Hidden sections are hard boundaries.
  const before = path[i - 1],
    after = path[i + 2]
  const interpolate = (axis: 'x' | 'y') => {
    const a = p[axis],
      b = next[axis],
      diff = b - a
    const smooth = pointer.smooth / 100
    const u =
      visible(before) && p.time > before.time
        ? ((b - before[axis]) * (next.time - p.time)) / (next.time - before.time)
        : 0
    const v =
      visible(after) && after.time > next.time
        ? ((after[axis] - a) * (next.time - p.time)) / (after.time - p.time)
        : 0
    const adjust = t * (1 - t) * ((1 - t) * (u - diff) + t * (diff - v))
    return Math.min(Math.max(a, b), Math.max(Math.min(a, b), a + diff * t + smooth * adjust))
  }
  return { x: interpolate('x'), y: interpolate('y') }
}

export function sourceSecond(doc: Project, time: number) {
  return frameTime(locate(doc, time))
}

const pulseDuration = 0.45
function clickAt(pointer: PointerLayer, source: number) {
  const { clicks } = pointer
  if (!pointer.pulse || !clicks?.length) return
  const click = clicks[atOrBefore(clicks, source)]
  if (click && source - click.time < pulseDuration) return click
}

// A recorded path can be idle or hidden for minutes. Only rasterize a
// repeated source frame when its visible pointer or click effect changes.
export function pointerChanged(doc: Project, before: number, after: number) {
  const pointer = doc.pointer
  if (!pointer?.enabled || before === after) return false
  const follow = !pointer.hidden && pointer.follow && pointer.path?.length
  if (!follow && !(pointer.pulse && pointer.clicks?.length)) return false
  const previous = sourceSecond(doc, before)
  const current = sourceSecond(doc, after)
  if (previous === current) return false
  // Check both ends, including the first frame after the ring disappears.
  // A hidden pointer can still have visible rings.
  if (clickAt(pointer, previous) || clickAt(pointer, current)) return true
  if (!follow) return false
  const a = pointerAt(pointer, previous)
  const b = pointerAt(pointer, current)
  return a?.x !== b?.x || a?.y !== b?.y
}

const paths = new Map<string, Path2D>()
export function drawPointer(ctx: CanvasRenderingContext2D, media: Size, doc: Project, time: number) {
  const pointer = doc.pointer
  if (!pointer?.enabled) return
  const source = sourceSecond(doc, time)
  const position = pointerAt(pointer, source)
  const unit = ((pointer.size / 100) * Math.min(media.width, media.height)) / 1000
  const click = clickAt(pointer, source)
  const age = click ? (source - click.time) / pulseDuration : 1
  const inCrop = (p: Point) =>
    p.x >= doc.crop.x &&
    p.x <= doc.crop.x + doc.crop.width &&
    p.y >= doc.crop.y &&
    p.y <= doc.crop.y + doc.crop.height
  if (click && age >= 0 && age < 1 && inCrop(click)) {
    ctx.save()
    ctx.translate(media.width * click.x, media.height * click.y)
    ctx.scale(unit, unit)
    ctx.beginPath()
    ctx.arc(0, 0, 9 + 37 * (1 - (1 - age) ** 3), 0, Math.PI * 2)
    ctx.strokeStyle = pointer.color
    ctx.lineWidth = 4
    ctx.globalAlpha = 0.92 * (1 - age)
    ctx.stroke()
    ctx.globalAlpha = 0.14 * (1 - age)
    ctx.fillStyle = pointer.color
    ctx.fill()
    ctx.restore()
  }
  if (!position || !inCrop(position)) return
  ctx.save()
  ctx.translate(position.x * media.width, position.y * media.height)
  const scale = unit * (1 - (age < 0.52 ? 0.12 * Math.sin((Math.PI * age) / 0.52) : 0))
  ctx.scale(scale, scale)
  if (pointer.halo) {
    ctx.save()
    ctx.globalAlpha = 0.26
    ctx.fillStyle = pointer.color
    ctx.beginPath()
    ctx.arc(0, 0, 38, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }
  const style = pointers[pointer.style]
  let shape = paths.get(pointer.style)
  if (!shape) {
    shape = new Path2D(style.d)
    paths.set(pointer.style, shape)
  }
  const transform = ctx.getTransform()
  const pixels = Math.max(0.15, Math.hypot(transform.a, transform.b))
  ctx.lineJoin = 'round'
  ctx.strokeStyle = style.stroke
  ctx.lineWidth = pointer.style === 'classic' ? 3.65 : 2.9
  ctx.fillStyle = style.fill === 'currentColor' ? pointer.color : style.fill
  ctx.shadowColor = 'rgba(0,0,0,.4)'
  ctx.shadowBlur = 3.1 * pixels
  ctx.shadowOffsetY = 2.2 * pixels
  ctx.stroke(shape)
  ctx.shadowColor = 'transparent'
  ctx.fill(shape)
  ctx.restore()
}
