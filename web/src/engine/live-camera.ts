import { clamp, geometry, type Geometry } from './geometry.ts'
import { duration, type Caption, type Project, type Size } from './model.ts'

// Transform the same *source plane* as the export renderer. The camera has a
// fixed focal distance. Keeping scale outside perspective leaves depth intact.
// Use a consistent list of functions so the compositor interpolates the
// individual rotations, rather than decomposing a series of matrix3d values.
export function planeTransform(g: Geometry) {
  return `translate3d(${g.cx - g.width / 2}px,${g.cy - g.height / 2}px,0px) scale(${g.scale}) perspective(${Math.max(g.width, g.height) * 1.65}px) rotateZ(${g.theta}rad) rotateY(${clamp(g.ty, -76, 76)}deg) rotateX(${clamp(g.tx, -76, 76)}deg)`
}

function midpointError(a: Geometry, b: Geometry, mid: Geometry) {
  const err = (x: number, y: number, z: number) => Math.abs((x + y) * 0.5 - z)
  const angle =
    ((err(a.tx, b.tx, mid.tx) + err(a.ty, b.ty, mid.ty)) * Math.PI) / 180 + err(a.theta, b.theta, mid.theta)
  return (
    Math.max(err(a.cx, b.cx, mid.cx), err(a.cy, b.cy, mid.cy)) +
    Math.max(mid.width, mid.height) * (err(a.scale, b.scale, mid.scale) + angle * mid.scale)
  )
}

// Knots are chosen by spatial error, not by a nominal frame rate. Each
// segment interpolates continuously on the display clock, including on
// high-refresh screens. Explicit ramp midpoints split smoothstep's inflection.
export function cameraKeys(media: Size, project: Project, viewport: Size): Keyframe[] | undefined {
  const total = duration(project)
  if (!(total > 0) || project.zooms.length > 32) return
  const stops = new Set([0, total])
  for (const z of project.zooms) {
    if (z.start >= total || z.end <= 0) continue
    const ramp = Math.min(z.ease, (z.end - z.start) / 2)
    if (!(ramp > 0)) return // use the exact renderer for instantaneous cuts
    for (const t of [z.start, z.start + ramp / 2, z.start + ramp, z.end - ramp, z.end - ramp / 2, z.end]) {
      if (t > 0 && t < total) stops.add(t)
    }
  }
  const times = [...stops].sort((a, b) => a - b)
  const pose = (t: number) => geometry(media, project, viewport, t)
  const keys: Keyframe[] = []
  const add = (t: number, g: Geometry) => keys.push({ offset: t / total, transform: planeTransform(g) })
  function between(start: number, end: number, a: Geometry, b: Geometry, level = 0): boolean {
    if (keys.length >= 1600) return false
    const t = (start + end) / 2
    const mid = pose(t)
    if (midpointError(a, b, mid) > 0.22 && level < 8) {
      return between(start, t, a, mid, level + 1) && between(t, end, mid, b, level + 1)
    }
    add(end, b)
    return true
  }
  let prev = pose(0)
  add(0, prev)
  for (let i = 1; i < times.length; i++) {
    const end = pose(times[i])
    if (!between(times[i - 1], times[i], prev, end)) return
    prev = end
  }
  return keys
}

// With x controls at one and two thirds the cubic Bézier's x(t)=t and
// y(t)=smoothstep(t). Rise and fade then match the canvas at every instant.
const smooth = 'cubic-bezier(0.3333333333,0,0.6666666667,1)'
export function captionKeys(c: Caption, size: Size): Keyframe[] {
  if (!c.effect || c.effect === 'none') return [{ opacity: 1 }, { opacity: 1 }]
  const ramp = Math.min(0.22 / (c.end - c.start), 0.25)
  const from = c.effect === 'rise' ? `translate3d(0,${(c.size * size.height) / 1000}px,0)` : 'none'
  const to = c.effect === 'rise' ? 'translate3d(0,0px,0)' : 'none'
  if (c.effect !== 'pop')
    return [
      { offset: 0, opacity: 0, transform: from, easing: smooth },
      { offset: ramp, opacity: 1, transform: to },
      { offset: 1 - ramp, opacity: 1, transform: to, easing: smooth },
      { offset: 1, opacity: 0, transform: from },
    ]
  const enter = Array.from({ length: 25 }, (_, i) => {
    const x = i / 24,
      f = x * x * (3 - 2 * x)
    return {
      offset: x * ramp,
      opacity: f,
      transform: `scale(${0.66 + 0.34 * f + 0.125 * Math.sin(Math.PI * f)})`,
    }
  })
  return [...enter, ...[...enter].reverse().map(k => ({ ...k, offset: 1 - k.offset }))]
}
