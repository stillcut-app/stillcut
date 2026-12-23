import type { Caption, ExportOptions, Point, Project, Size, Zoom } from './model'
import { pointerChanged } from './pointer.ts'
import { browserHeight } from './browser-frame.ts'

export const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x))
export const radians = (d: number) => (d * Math.PI) / 180
export const smoothstep = (t: number) => t * t * (3 - 2 * t)

function content(media: Size, project: Project) {
  const width = Math.max(1, media.width * project.crop.width)
  const imageHeight = Math.max(1, media.height * project.crop.height)
  const bar =
    project.frame === 'none'
      ? 0
      : Math.min(
          width *
            (project.frame === 'mac'
              ? 0.036
              : project.browserBrand
                ? browserHeight(project.browserBrand)
                : 0.061),
          imageHeight * 0.19,
        )
  return { width, imageHeight, bar, height: imageHeight + bar }
}

/** At source resolution preserve the entire crop and expand to the requested aspect.
 * Motion is aligned to the encoder's chroma grid and bounded at 4K. */
export function outputSize(media: Size, project: Project, options: Partial<ExportOptions> = {}): Size {
  const natural = content(media, project)
  const ratio = project.ratio > 0 ? project.ratio : natural.width / natural.height
  const motion = options.format === 'mp4' || options.format === 'webm'
  let width = Math.max(natural.width, natural.height * ratio)
  let height = width / ratio
  if (typeof options.resolution === 'number') {
    const k = options.resolution / Math.min(width, height)
    width *= k
    height *= k
  }
  const maxArea = motion ? 3840 * 2160 : 4096 * 4096
  const maxSide = motion ? 4096 : options.format === 'webp' ? 16383 : 16384
  const k = Math.min(1, Math.sqrt(maxArea / width / height), maxSide / Math.max(width, height))
  const align = (n: number) =>
    motion ? Math.max(2, 2 * Math.round((n * k) / 2)) : Math.max(1, Math.round(n * k))
  const w = align(width),
    h = align(height)
  if (w * h <= maxArea) return { width: w, height: h }
  const step = motion ? 2 : 1
  // Rounding both axes up can leave a frame over the codec's area ceiling.
  const limit = (side: number) => step * Math.floor(maxArea / side / step)
  return w > h ? { width: limit(h), height: h } : { width: w, height: limit(w) }
}

export function zoomWeight(zoom: Zoom, time: number) {
  if (time < zoom.start || time >= zoom.end) return 0
  if (zoom.ease <= 0) return 1
  const ease = Math.min((zoom.end - zoom.start) / 2, zoom.ease)
  return smoothstep(Math.min(1, (time - zoom.start) / ease, (zoom.end - time) / ease))
}

// Velocity of smoothstep at the playhead, expressed in units of half a
// 1/60 s shutter. Do not let the exposure cross a hold or a hard cut.
function zoomTravel(zoom: Zoom, time: number, weight: number) {
  const ease = Math.min((zoom.end - zoom.start) / 2, zoom.ease)
  const enter = time - zoom.start
  const exit = zoom.end - time
  const p = Math.min(enter, exit) / ease
  const travel = Math.min(weight, 1 - weight, (6 * p * (1 - p)) / (120 * ease))
  return enter < exit ? travel : -travel
}

export function captionWeight(c: Caption, time: number) {
  if (time < c.start || time >= c.end) return 0
  if (!c.effect || c.effect === 'none') return 1
  const ease = Math.min(0.22, (c.end - c.start) * 0.25)
  return smoothstep(clamp(Math.min(time - c.start, c.end - time) / ease, 0, 1))
}

/** A still shot only changes while an effect is entering or leaving. */
export function stillChanged(project: Project, before: number, after: number) {
  if (before < 0) return true
  return (
    project.zooms.some(z => zoomWeight(z, before) !== zoomWeight(z, after)) ||
    project.captions.some(c => captionWeight(c, before) !== captionWeight(c, after)) ||
    pointerChanged(project, before, after)
  )
}

/**
 * A pinhole camera looking at a textured plane. Projection and unprojection
 * share a homography, so hit testing stays exact after crop, roll and tilt.
 * Plane space starts at the top left of the frame, including its title bar.
 */
export function geometry(media: Size, project: Project, size: Size, time: number, shutter = 0) {
  const raw = content(media, project)
  const margin = (Math.min(size.width, size.height) * clamp(project.padding, 0, 49)) / 100
  const fit = Math.min((size.width - 2 * margin) / raw.width, (size.height - 2 * margin) / raw.height)
  const width = raw.width * fit
  const bar = raw.bar * fit
  const height = raw.height * fit
  const imageHeight = raw.imageHeight * fit
  const crop = project.crop
  let panX = 0
  let panY = 0
  let magnification = 1
  let tx = project.tiltX
  let ty = project.tiltY
  let roll = project.rotate
  let moving = false
  for (const z of project.zooms) {
    let weight = zoomWeight(z, time)
    if (!weight) continue
    if (weight < 1) {
      moving = true
      if (shutter) weight += shutter * zoomTravel(z, time, weight)
    }
    const delta = Math.max(0, z.scale - 1)
    const fx = ((z.x - crop.x) / crop.width - 0.5) * width
    const fy = ((z.y - crop.y) / crop.height - 0.5) * imageHeight + bar / 2
    panX += weight * clamp(fx * z.scale, (-width * delta) / 2, (width * delta) / 2)
    panY += weight * clamp(fy * z.scale, (-height * delta) / 2, (height * delta) / 2)
    magnification *= 1 + weight * delta
    tx += weight * (z.tiltX ?? 0)
    ty += weight * (z.tiltY ?? 0)
    roll += weight * (z.rotate ?? 0)
  }

  const x = radians(clamp(tx, -76, 76)),
    y = radians(clamp(ty, -76, 76)),
    z = radians(roll)
  const sx = Math.sin(x),
    sy = Math.sin(y),
    sz = Math.sin(z)
  const ax = Math.cos(x),
    ay = Math.cos(y),
    az = Math.cos(z)
  const scale = project.scale * magnification
  const distance = Math.max(width, height) * 1.65
  // Rz * Ry * Rx projected into the XY plane.
  const a = scale * az * ay,
    b = scale * sz * ay
  const c = scale * (az * sy * sx - sz * ax),
    d = scale * (sz * sy * sx + az * ax)
  const g = sy / distance,
    h = (-ay * sx) / distance
  // The focus is a point on the source plane. Apply the same rotation and
  // perspective as the image before translating it to the composition center.
  const focusX = panX / magnification
  const focusY = panY / magnification
  const depth = 1 + g * focusX + h * focusY
  const cx = size.width * (0.5 + project.x) - (a * focusX + c * focusY) / depth
  const cy = size.height * (0.5 + project.y) - (b * focusX + d * focusY) / depth
  function projectPoint(u: number, v: number) {
    const px = u - width / 2,
      py = v - height / 2
    const w = 1 + g * px + h * py
    return { x: cx + (a * px + c * py) / w, y: cy + (b * px + d * py) / w, w }
  }
  function sourceToCanvas(p: Point) {
    return projectPoint(
      ((p.x - crop.x) * width) / crop.width,
      ((p.y - crop.y) * imageHeight) / crop.height + bar,
    )
  }
  // Inverse homography in texture coordinates, including the title bar.
  // Keep the denominator for perspective-correct interpolation in the GPU.
  function planePoint(x: number, y: number) {
    const px = x - cx,
      py = y - cy
    const w = a * d - b * c + px * (b * h - d * g) + py * (c * g - a * h)
    return { u: (px * d - py * c) / width + w / 2, v: (py * a - px * b) / height + w / 2, w }
  }
  function canvasToSource(p: Point): Point {
    const { u, v, w } = planePoint(p.x, p.y)
    if (Math.abs(w) < 1e-10) return { x: -1, y: -1 }
    return {
      x: crop.x + (u * crop.width) / w,
      y: crop.y + (((v * height) / w - bar) * crop.height) / imageHeight,
    }
  }
  return {
    width,
    height,
    imageHeight,
    bar,
    scale,
    tilted: !!(x || y),
    theta: z,
    cx,
    cy,
    tx,
    ty,
    moving,
    planePoint,
    projectPoint,
    sourceToCanvas,
    canvasToSource,
  }
}
export type Geometry = ReturnType<typeof geometry>

/** Spatial blur uses only the current frame. The shutter is measured in
 * composition seconds, independent of display refresh, decoder and export fps.
 * Sampling poses is cheap compared with sampling or retaining video frames. */
export function cameraMotion(media: Size, project: Project, size: Size, time: number, center: Geometry) {
  const amount = clamp(project.motionBlur ?? 0, 0, 100) / 100
  if (!center.moving || !(amount > 0)) return
  const pose = (offset: number) => geometry(media, project, size, time, offset)
  const from = pose(-1)
  const to = pose(1)
  let travel = 0
  let left = size.width,
    top = size.height,
    right = 0,
    bottom = 0
  for (const x of [0, center.width]) {
    for (const y of [0, center.height]) {
      const start = from.projectPoint(x, y)
      const end = to.projectPoint(x, y)
      const mid = center.projectPoint(x, y)
      travel = Math.max(travel, Math.hypot(end.x - start.x, end.y - start.y))
      left = Math.min(left, start.x, mid.x, end.x)
      right = Math.max(right, start.x, mid.x, end.x)
      top = Math.min(top, start.y, mid.y, end.y)
      bottom = Math.max(bottom, start.y, mid.y, end.y)
    }
  }
  // Limit extreme spins and very short transitions. Adjusting the shutter
  // globally preserves the focus point and the relative speed across the card.
  const limit = Math.min(96, Math.max(size.width, size.height) / 40)
  const span = amount * Math.min(limit, travel)
  if (!(span > 0.6) || !Number.isFinite(travel) || left >= right || top >= bottom) return
  const shutter = span / travel
  return {
    from,
    to,
    shutter,
    span,
    left,
    top,
    right,
    bottom,
    sample: (fraction: number) => (fraction === 0 ? center : pose(fraction * shutter)),
  }
}
export type CameraMotion = NonNullable<ReturnType<typeof cameraMotion>>
