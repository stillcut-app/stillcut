import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Resvg } from '@resvg/resvg-js'
import {
  loadImage,
  surface,
  work,
  plates,
  media,
  rect,
  middle,
  clip,
  path,
  fill,
  mix,
  center,
  logMix,
} from './stage.mjs'

export const W = 1920,
  H = 1080,
  scene = rect(0, 0, W, H)
export const paper = '#f6f7fa',
  blue = '#0879ee',
  dark = '#17191e'
export const lerp = (a, b, t) => rect(mix(a.x, b.x, t), mix(a.y, b.y, t), mix(a.w, b.w, t), mix(a.h, b.h, t))
export const flight = (a, b, t) => {
  const [x, y] = center(a),
    [v, w] = center(b)
  return middle(mix(x, v, t), mix(y, w, t), logMix(a.w, b.w, t), logMix(a.h, b.h, t))
}
export const pad = (r, p) => rect(r.x - p, r.y - p, r.w + 2 * p, r.h + 2 * p)
export const scale = (r, k) => middle(...center(r), r.w * k, r.h * k)
export const dest = (q, to, r) =>
  rect(
    to.x + ((r.x - q.x) * to.w) / q.w,
    to.y + ((r.y - q.y) * to.h) / q.h,
    (r.w * to.w) / q.w,
    (r.h * to.h) / q.h,
  )
export const registered = (r, x, y, k) => middle(x, y, r.w * k, r.h * k)
export const at = (p, anchor, x, y, k) => dest(anchor, registered(anchor, x, y, k), p)
export const point = (p, to, box) => center(dest(p, to, box))
export const upright = (r, y, h) => rect(r.x, y, r.w, h)
export const moved = (r, x, y) => rect(r.x + x, r.y + y, r.w, r.h)
export function region(g, image, from, to, whole = image) {
  if (from.w <= 0 || from.h <= 0 || to.w <= 0 || to.h <= 0) return
  const mx = image.width / (whole.w ?? whole.width),
    my = image.height / (whole.h ?? whole.height)
  g.drawImage(image, from.x * mx, from.y * my, from.w * mx, from.h * my, to.x, to.y, to.w, to.h)
}

// Shadows use one nine-slice per radius. The corners preserve real penumbra
// and offset while the sides can travel independently on the closing handles.
const caches = new Map()
function softEdge(g, r, radius) {
  if (r.w < 90 || r.h < 70) return
  const R = Math.max(6, Math.min(64, Math.round(radius / 4) * 4))
  const d = 114,
    edge = R + 24,
    side = edge * 2 + 10,
    total = side + 2 * d
  let body = caches.get(R)
  if (!body) {
    const [image, ctx] = surface(total, total)
    const shape = rect(d, d, side, side)
    for (const [color, y, spread] of [
      ['#17284419', 20, 39],
      ['#1825400c', 4, 9],
    ]) {
      ctx.shadowBlur = spread
      ctx.shadowColor = color
      ctx.shadowOffsetY = y
      fill(ctx, shape, '#fff', R)
    }
    ctx.shadowColor = 'transparent'
    ctx.globalCompositeOperation = 'destination-out'
    fill(ctx, shape, '#fff', R)
    body = image
    caches.set(R, body)
  }
  const capX = Math.min(r.w / 2 - 1, edge),
    capY = Math.min(r.h / 2 - 1, edge)
  const src = [0, d + edge, total - d - edge, total]
  const unit = g.getTransform().a
  const snap = v => Math.round(v * unit) / unit
  const xs = [r.x - d, r.x + capX, r.x + r.w - capX, r.x + r.w + d].map(snap)
  const ys = [r.y - d, r.y + capY, r.y + r.h - capY, r.y + r.h + d].map(snap)
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) {
      if (i === 1 && j === 1) continue
      g.drawImage(
        body,
        src[i],
        src[j],
        src[i + 1] - src[i],
        src[j + 1] - src[j],
        xs[i],
        ys[j],
        xs[i + 1] - xs[i],
        ys[j + 1] - ys[j],
      )
    }
}
export function card(g, r, radius, draw, { shadow = true, stroke = true, bg = '#fff' } = {}) {
  if (shadow) softEdge(g, r, radius)
  if (bg) fill(g, r, bg, radius)
  clip(g, r, radius, draw)
  if (stroke) {
    path(g, r, radius)
    g.lineWidth = 1.5
    g.strokeStyle = '#111f330e'
    g.stroke()
  }
}

export async function photography() {
  const metadata = JSON.parse(readFileSync(join(work, 'plates.json')))
  const platesByName = Object.fromEntries(
    Object.entries(metadata).map(([name, value]) => [
      name,
      {
        ...value,
        x: 0,
        y: 0,
        name,
        image: null,
        draw(g, to, source = this) {
          region(g, this.image, source, to, this)
        },
      },
    ]),
  )
  const raster = new Resvg(readFileSync(join(media, 'stillcut.svg')), {
    fitTo: { mode: 'width', value: 512 },
    font: { loadSystemFonts: false },
  }).render()
  const packed = raster.pixels
  let left = raster.width
  for (let i = 3; i < packed.length; i += 4)
    if (packed[i] > 127) left = Math.min(left, ((i - 3) / 4) % raster.width)
  const mark = await loadImage(raster.asPng())
  const margin = left / raster.width
  let prev = [],
    clipIndex = -1,
    frame = null
  async function get(names) {
    for (const name of prev) if (!names.includes(name)) platesByName[name].image = null
    for (const name of names) {
      const p = platesByName[name]
      if (!p) throw Error('Missing capture ' + name)
      if (!p.image) p.image = await loadImage(join(plates, name + '.png'))
    }
    prev = names
  }
  async function shot(i) {
    if (i !== clipIndex) {
      frame = await loadImage(join(work, 'playback', String(i).padStart(3, '0') + '.jpg'))
      clipIndex = i
    }
    return frame
  }
  return { p: platesByName, mark, margin, get, shot }
}

// An older high-resolution plate is never retained accidentally by closing
// over one of its scene's local variables.
export function paintCrop(g, p, from, to, r = 0, shadow = true) {
  card(g, to, r, () => p.draw(g, to, from), { shadow })
}
