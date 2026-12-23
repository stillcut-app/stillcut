import { createCanvas, loadImage, Path2D } from '@napi-rs/canvas'
import { create } from 'fontkit'
import { readFileSync, mkdirSync, renameSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { spawn } from 'node:child_process'

export { createCanvas, loadImage, Path2D }
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const media = join(root, 'web/public')
export const work = join(root, 'launch/.work')
export const plates = join(work, 'plates')
export const sourceFile = join(work, 'Offtrail.mp4')
export const master = join(root, 'release/Stillcut-launch.mp4')
mkdirSync(plates, { recursive: true })
export const fps = 60
export const clamp = t => Math.max(0, Math.min(1, t))
export const span = (f, a, b) => clamp((f - a) / (b - a))
export const mix = (a, b, t) => a + (b - a) * t
export const logMix = (a, b, t) => a * (b / a) ** t
// A fast, continuous middle with near-flat tangents at each end.
export function step(f, a, b, power = 2.3) {
  const u = span(f, a, b)
  return u ** power / (u ** power + (1 - u) ** power)
}
export function settle(f, start, halfLife = 7) {
  const x = (Math.max(0, f - start) * 1.67834699) / halfLife
  return 1 - (1 + x) * Math.exp(-x)
}
export const arrive = (f, start, halfLife = 4) => 1 - 2 ** (-Math.max(0, f - start) / halfLife)
export const rect = (x, y, w, h) => ({ x, y, w, h })
export const middle = (x, y, w, h) => rect(x - w / 2, y - h / 2, w, h)
export const center = r => [r.x + r.w / 2, r.y + r.h / 2]
export function path(ctx, r, radius = 0) {
  ctx.beginPath()
  if (radius > 0) ctx.roundRect(r.x, r.y, r.w, r.h, Math.min(radius, r.w / 2, r.h / 2))
  else ctx.rect(r.x, r.y, r.w, r.h)
}
export function fill(ctx, r, color, radius = 0) {
  path(ctx, r, radius)
  ctx.fillStyle = color
  ctx.fill()
}
export function paint(ctx, img, r) {
  ctx.drawImage(img, r.x, r.y, r.w, r.h)
}
export function clip(ctx, r, radius, draw) {
  ctx.save()
  path(ctx, r, radius)
  ctx.clip()
  draw()
  ctx.restore()
}
export function surface(w, h) {
  const c = createCanvas(w, h)
  const g = c.getContext('2d')
  g.imageSmoothingEnabled = true
  g.imageSmoothingQuality = 'medium'
  return [c, g]
}

// Shape at the actual variable-font weight. The resulting outlines remain
// vector paths throughout the camera moves. No host font fallback.
const family = create(
  readFileSync(join(root, 'node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2')),
)
const runs = new Map()
const faces = new Map()
function outline(text, wt, tracking) {
  const id = [text, wt, tracking].join(':')
  if (runs.has(id)) return runs.get(id)
  if (!faces.has(wt)) faces.set(wt, family.getVariation({ wght: wt }))
  const run = faces.get(wt).layout(text)
  const shape = new Path2D()
  let x = 0
  run.glyphs.forEach((g, i) => {
    if (!g.id) throw Error('Missing glyph in ' + text)
    const p = run.positions[i]
    if (g.path.commands.length)
      shape.addPath(new Path2D(g.path.toSVG()), { a: 1, b: 0, c: 0, d: 1, e: x + p.xOffset, f: p.yOffset })
    x += p.xAdvance + tracking * family.unitsPerEm
  })
  const [l, b, r, t] = shape.computeTightBounds()
  const answer = { shape, l, b, r, t }
  runs.set(id, answer)
  return answer
}
export function ink(text, size, weight = 510, tracking = -0.035) {
  const { shape, l, b, r, t } = outline(text, weight, tracking)
  const k = size / family.unitsPerEm
  const w = (r - l) * k
  const h = (t - b) * k
  return {
    w,
    h,
    at(ctx, cx, cy, color = '#101826') {
      ctx.save()
      ctx.translate(cx - ((l + r) * k) / 2, cy + ((b + t) * k) / 2)
      ctx.scale(k, -k)
      ctx.fillStyle = color
      ctx.fill(shape)
      ctx.restore()
    },
  }
}
const arrow = new Path2D(
  'M0 0 L2.1 33.2 Q2.3 35.1 3.8 33.7 L10.8 26.1 L16.5 39.4 Q17 40.3 17.9 39.9 L23.2 37.5 Q24.2 37.1 23.8 36.1 L17.5 23.7 L28.3 23.1 Q30 22.9 28.7 21.7 Z',
)
export function pointer(ctx, x, y, scale = 1, pressed = 0, tilt = -0.06) {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(tilt)
  const k = scale * (1 - pressed * 0.14)
  ctx.scale(k, k)
  ctx.lineWidth = 4.4
  ctx.lineJoin = 'round'
  ctx.strokeStyle = '#fff'
  ctx.shadowBlur = 6 * k
  ctx.shadowOffsetY = 3 * k
  ctx.shadowColor = '#12233466'
  ctx.stroke(arrow)
  ctx.shadowColor = 'transparent'
  ctx.fillStyle = '#11161e'
  ctx.fill(arrow)
  ctx.restore()
}
export const press = (f, at) => step(f, at - 4, at) * 2 ** (-Math.max(f - at, 0) / 3)
export function arc(a, b, q, curve = 0) {
  const dx = b[0] - a[0],
    dy = b[1] - a[1],
    k = (4 * curve * q * (1 - q)) / (Math.hypot(dx, dy) || 1)
  return [mix(a[0], b[0], q) - dy * k, mix(a[1], b[1], q) + dx * k]
}

// Pipe one frame at a time into a two-thread encode. Awaiting the write
// protects the mutable backing store until FFmpeg has consumed the pixels.
export async function encode({
  canvas,
  start = 0,
  end,
  filename,
  music,
  crf = 15,
  preset = 'veryfast',
  draw,
}) {
  const next = filename + '.next.mp4'
  const { width: w, height: h } = canvas
  mkdirSync(dirname(filename), { recursive: true })
  const args = [
    '-hide_banner',
    '-v',
    'error',
    '-y',
    '-threads',
    '1',
    '-filter_threads',
    '1',
    '-f',
    'rawvideo',
    '-pixel_format',
    'rgba',
    '-video_size',
    w + 'x' + h,
    '-framerate',
    String(fps),
    '-i',
    'pipe:0',
    ...(music ? ['-ss', String(start / fps), '-t', String((end - start) / fps), '-i', music] : []),
    '-map',
    '0:v:0',
    ...(music ? ['-map', '1:a:0', '-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-ac', '2'] : ['-an']),
    '-vf',
    'scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p,setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
    '-color_range',
    'tv',
    '-colorspace',
    'bt709',
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709',
    '-c:v',
    'libx264',
    '-x264-params',
    'colorprim=bt709:transfer=bt709:colormatrix=bt709',
    '-preset',
    preset,
    '-crf',
    String(crf),
    '-threads',
    '2',
    '-g',
    '60',
    '-movflags',
    '+faststart+write_colr',
    '-map_metadata',
    '-1',
    next,
  ]
  const proc = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'inherit'] })
  const closed = once(proc, 'close')
  proc.stdin.on('error', () => {})
  const begun = performance.now()
  try {
    for (let f = start; f < end; f++) {
      await draw(f)
      const pixels = canvas.data()
      await new Promise((ok, no) => proc.stdin.write(pixels, e => (e ? no(e) : ok())))
      if ((f + 1 - start) % 180 === 0 || f === end - 1)
        console.log(
          f + 1 - start,
          '/',
          end - start,
          'frames',
          Math.round((performance.now() - begun) / 100) / 10 + ' s',
        )
    }
    proc.stdin.end()
    const [code] = await closed
    if (code !== 0) throw Error('FFmpeg stopped with code ' + code)
    renameSync(next, filename)
  } finally {
    if (proc.exitCode === null && !proc.killed) proc.kill('SIGTERM')
  }
}
