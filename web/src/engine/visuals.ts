import type { Annotation, Background, Caption, Project, Size } from './model'
import { drawPointer } from './pointer'
import { drawBrowserHeader } from './browser-frame'
import { captionWeight, radians, type Geometry } from './geometry'

export type Context = CanvasRenderingContext2D
export type Picture =
  | CanvasImageSource
  | {
      draw(
        ctx: Context,
        sx: number,
        sy: number,
        sw: number,
        sh: number,
        dx: number,
        dy: number,
        dw: number,
        dh: number,
      ): void
    }

export function paint(
  ctx: Context,
  source: Picture,
  ...box: [number, number, number, number, number, number, number, number]
) {
  if ('draw' in source && typeof source.draw === 'function') source.draw(ctx, ...box)
  else ctx.drawImage(source as CanvasImageSource, ...box)
}

export function context(canvas: HTMLCanvasElement, width: number, height: number) {
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('The canvas couldn’t open. Try a smaller export size.')
  return ctx
}

const font = '"Geist Variable", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
const rounded = (ctx: Context, x: number, y: number, width: number, height: number, radius: number) => {
  ctx.beginPath()
  ctx.roundRect(x, y, width, height, Math.max(0, radius))
}

// Deterministic grain. Never re-randomize grain during playback or export.
let grain: HTMLCanvasElement | undefined
function texture() {
  if (grain) return grain
  const tile = (grain = document.createElement('canvas'))
  const ctx = context(tile, 160, 160)
  const data = ctx.createImageData(160, 160)
  let seed = 215
  for (let i = 0; i < data.data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0
    data.data[i] = data.data[i + 1] = data.data[i + 2] = seed >>> 24
    data.data[i + 3] = 255
  }
  ctx.putImageData(data, 0, 0)
  return tile
}

export function drawBackground(ctx: Context, b: Background, image: HTMLImageElement | undefined) {
  const { width: w, height: h } = ctx.canvas
  ctx.clearRect(0, 0, w, h)
  if (b.type === 'none') return
  ctx.save()
  ctx.fillStyle = b.color
  if (b.type === 'gradient') {
    const a = radians(b.angle)
    const length = Math.abs(Math.sin(a)) * w + Math.abs(Math.cos(a)) * h
    const x = (Math.sin(a) * length) / 2,
      y = (-Math.cos(a) * length) / 2
    const fill = ctx.createLinearGradient(w / 2 - x, h / 2 - y, w / 2 + x, h / 2 + y)
    fill.addColorStop(0, b.color)
    fill.addColorStop(1, b.end)
    ctx.fillStyle = fill
  }
  ctx.fillRect(0, 0, w, h)
  if (b.type === 'image' && image) {
    ctx.save()
    const blur = (Math.max(0, b.blur) * Math.min(w, h)) / 1400
    const k = Math.max((w + 5 * blur) / image.naturalWidth, (h + 5 * blur) / image.naturalHeight)
    const dw = image.naturalWidth * k,
      dh = image.naturalHeight * k
    if (blur > 0.5 && !('filter' in (ctx as object))) {
      // Older WebViews don't implement CanvasFilter. Downsample and smooth.
      const small = document.createElement('canvas')
      context(
        small,
        Math.max(1, Math.round(dw / (2 * blur))),
        Math.max(1, Math.round(dh / (2 * blur))),
      ).drawImage(image, 0, 0, small.width, small.height)
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(small, (w - dw) / 2, (h - dh) / 2, dw, dh)
      small.width = small.height = 0
    } else {
      if (blur > 0) ctx.filter = 'blur(' + blur + 'px)'
      ctx.drawImage(image, (w - dw) / 2, (h - dh) / 2, dw, dh)
    }
    ctx.restore()
  }
  if (b.noise > 0) {
    const pattern = ctx.createPattern(texture(), 'repeat')
    if (pattern) {
      ctx.fillStyle = pattern
      ctx.globalAlpha = Math.min(1, b.noise / 100) * 0.6
      ctx.globalCompositeOperation = 'soft-light'
      ctx.fillRect(0, 0, w, h)
    }
  }
  ctx.restore()
}

/** Draw the shadow below the plane, using the same projected corners. */
export function drawShadow(ctx: Context, g: Geometry, project: Project) {
  if (project.shadow <= 0) return
  const { width: w, height: h, projectPoint: pt } = g
  const size = Math.min(w, h)
  const r = Math.min(size / 2, (project.radius * size) / 1000)
  const blur = size * g.scale * 0.001 * project.shadow
  const corner = (x: number, y: number, tx: number, ty: number) => {
    const c = pt(x, y),
      p = pt(tx, ty)
    ctx.quadraticCurveTo(c.x, c.y, p.x, p.y)
  }
  const line = (x: number, y: number) => {
    const p = pt(x, y)
    ctx.lineTo(p.x, p.y)
  }
  ctx.save()
  ctx.beginPath()
  line(r, 0)
  line(w - r, 0)
  corner(w, 0, w, r)
  line(w, h - r)
  corner(w, h, w - r, h)
  line(r, h)
  corner(0, h, 0, h - r)
  line(0, r)
  corner(0, 0, r, 0)
  ctx.closePath()
  ctx.shadowOffsetY = blur * 0.48
  ctx.shadowBlur = blur
  ctx.shadowColor = 'rgba(0, 8, 24, 0.64)'
  ctx.fillStyle = 'rgba(0, 8, 24, 0.54)'
  ctx.fill()
  ctx.restore()
}

function drawHeader(ctx: Context, g: Geometry, p: Project, sourceWidth: number, icon?: HTMLImageElement) {
  const { bar, width } = g
  if (!bar) return
  if (p.frame === 'browser' && p.browserBrand) {
    drawBrowserHeader(
      ctx,
      width,
      bar,
      p.browserBrand,
      p.frameTitle,
      !!p.browserDark,
      icon,
      (Math.min(g.width, g.height) * p.radius) / 1000,
      sourceWidth,
    )
    return
  }
  ctx.fillStyle = '#edeef1'
  ctx.fillRect(0, 0, width, bar + 0.5)
  const r = bar * (p.frame === 'mac' ? 0.159 : 0.11)
  for (const [i, color] of ['#ff5e57', '#ffbc2e', '#28c83e'].entries()) {
    ctx.beginPath()
    ctx.arc(r * (2.65 + i * 3.2), bar / 2, r, 0, Math.PI * 2)
    ctx.fillStyle = color
    ctx.fill()
  }
  if (p.frame === 'browser') {
    rounded(ctx, width * 0.184, bar * 0.19, width * 0.632, bar * 0.62, bar * 0.18)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
  }
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'center'
  ctx.fillStyle = '#434650'
  ctx.font = '500 ' + bar * (p.frame === 'mac' ? 0.36 : 0.265) + 'px ' + font
  ctx.fillText(p.frameTitle, width / 2, bar * 0.513, width * 0.58)
}

function drawPen(ctx: Context, a: Annotation, w: number, h: number, s: number) {
  const points = a.points ?? []
  const first = points[0] ?? a
  ctx.lineWidth = a.type === 'highlighter' ? s * 4 : s
  ctx.globalAlpha = a.type === 'highlighter' ? 0.4 : 1
  ctx.beginPath()
  ctx.moveTo(first.x * w, first.y * h)
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i],
      q = points[i + 1]
    ctx.quadraticCurveTo(p.x * w, p.y * h, ((p.x + q.x) * w) / 2, ((p.y + q.y) * h) / 2)
  }
  const end = points.at(-1)
  ctx.lineTo((end?.x ?? a.x2 ?? a.x) * w + 0.001, (end?.y ?? a.y2 ?? a.y) * h)
  ctx.stroke()
}

// A transparent or malformed swatch cannot make a redaction translucent.
export function cover(ctx: Context, color: string, x: number, y: number, ex: number, ey: number) {
  ctx.fillStyle = /^#[0-9a-f]{6}$/i.test(color) ? color : '#121318'
  ctx.fillRect(
    Math.floor(Math.min(x, ex)) - 1,
    Math.floor(Math.min(y, ey)) - 1,
    Math.ceil(Math.abs(ex - x)) + 3,
    Math.ceil(Math.abs(ey - y)) + 3,
  )
}

function drawAnnotation(
  ctx: Context,
  a: Annotation,
  source: Picture,
  media: Size,
  mosaic: HTMLCanvasElement,
) {
  const { width: w, height: h } = media
  const x = a.x * w,
    y = a.y * h
  const ex = (a.x2 ?? a.x) * w,
    ey = (a.y2 ?? a.y) * h
  const dx = ex - x,
    dy = ey - y
  const s = Math.max(0.1, (a.size * Math.min(w, h)) / 1000)
  ctx.save()
  ctx.fillStyle = ctx.strokeStyle = a.color
  ctx.lineCap = ctx.lineJoin = 'round'
  ctx.lineWidth = s
  switch (a.type) {
    case 'pen':
    case 'highlighter':
      drawPen(ctx, a, w, h, s)
      break
    case 'arrow': {
      const length = Math.hypot(dx, dy)
      const head = Math.min(length, 4.5 * s)
      ctx.translate(x, y)
      ctx.rotate(Math.atan2(dy, dx))
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(length, 0)
      ctx.moveTo(length - head, -head * 0.66)
      ctx.lineTo(length, 0)
      ctx.lineTo(length - head, head * 0.66)
      ctx.stroke()
      break
    }
    case 'box':
      if (a.fill) ctx.fillRect(x, y, dx, dy)
      else ctx.strokeRect(x, y, dx, dy)
      break
    case 'ellipse':
      ctx.beginPath()
      ctx.ellipse(x + dx / 2, y + dy / 2, Math.abs(dx / 2), Math.abs(dy / 2), 0, 0, Math.PI * 2)
      if (a.fill) ctx.fill()
      else ctx.stroke()
      break
    case 'redact':
      cover(ctx, a.color, x, y, ex, ey)
      break
    case 'pixelate': {
      if (!dx || !dy) break
      const length = Math.max(4, s * 2)
      const small = context(
        mosaic,
        Math.max(1, Math.ceil(Math.abs(dx) / length)),
        Math.max(1, Math.ceil(Math.abs(dy) / length)),
      )
      const left = Math.min(x, ex),
        top = Math.min(y, ey)
      small.clearRect(0, 0, mosaic.width, mosaic.height)
      paint(small, source, left, top, Math.abs(dx), Math.abs(dy), 0, 0, mosaic.width, mosaic.height)
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(mosaic, left, top, Math.abs(dx), Math.abs(dy))
      break
    }
    case 'pin': {
      ctx.beginPath()
      ctx.arc(x, y, s, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = s * 0.095
      ctx.stroke()
      ctx.fillStyle = a.color === '#ffffff' ? '#17191f' : 'white'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.font = '700 ' + s * 1.15 + 'px ' + font
      ctx.fillText(a.text || '1', x, y + 0.06 * s, s * 1.54)
      break
    }
    case 'text': {
      ctx.textBaseline = 'top'
      ctx.font = '600 ' + s + 'px ' + font
      for (const [i, line] of (a.text || '').split('\n').entries()) ctx.fillText(line, x, y + s * 1.18 * i)
      break
    }
  }
  ctx.restore()
}

export function drawPlane(
  ctx: Context,
  g: Geometry,
  p: Project,
  media: Size,
  source: Picture,
  mosaic: HTMLCanvasElement,
  time = 0,
  icon?: HTMLImageElement,
) {
  const { width, bar, height, imageHeight } = g
  const { x, y, width: cw, height: ch } = p.crop
  const sx = x * media.width,
    sy = y * media.height,
    sw = cw * media.width,
    sh = ch * media.height
  const unit = Math.min(width, height) / 1000
  ctx.save()
  if (p.radius > 0) {
    rounded(ctx, 0, 0, width, height, unit * p.radius)
    ctx.clip()
  }
  drawHeader(ctx, g, p, sw, icon)
  paint(ctx, source, sx, sy, sw, sh, 0, bar, width, imageHeight)
  if (p.annotations.length || p.pointer?.enabled) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, bar, width, imageHeight)
    ctx.clip()
    ctx.translate(0, bar)
    ctx.scale(width / sw, imageHeight / sh)
    ctx.translate(-sx, -sy)
    // Keep each mask fully opaque over all other annotations too.
    for (const a of p.annotations) if (a.type !== 'redact') drawAnnotation(ctx, a, source, media, mosaic)
    if (p.pointer?.enabled) drawPointer(ctx, media, p, time)
    for (const a of p.annotations) if (a.type === 'redact') drawAnnotation(ctx, a, source, media, mosaic)
    ctx.restore()
  }
  if (p.border > 0) {
    const thickness = unit * p.border
    ctx.lineWidth = thickness
    ctx.strokeStyle = p.borderColor
    rounded(
      ctx,
      thickness / 2,
      thickness / 2,
      width - thickness,
      height - thickness,
      unit * p.radius - thickness / 2,
    )
    ctx.stroke()
  }
  ctx.restore()
}

function caption(ctx: Context, c: Caption, time: number) {
  const f = captionWeight(c, time)
  if (f === 0 || !c.text.trim()) return
  const { width, height } = ctx.canvas
  const size = (height * c.size) / 1000
  const limit = width * 0.9
  ctx.save()
  ctx.translate(c.x * width, c.y * height + (c.effect === 'rise' ? (1 - f) * size : 0))
  if (c.effect === 'pop') {
    const scale = 0.66 + 0.34 * f + 0.125 * Math.sin(Math.PI * f)
    ctx.scale(scale, scale)
  }
  ctx.globalAlpha = f
  ctx.font = '600 ' + size + 'px ' + font
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const lines: string[] = []
  for (const line of c.text.split('\n')) {
    let part = ''
    for (const word of line.split(' ')) {
      if (part && ctx.measureText(part + ' ' + word).width > limit) {
        lines.push(part)
        part = ''
      }
      part = part ? part + ' ' + word : word
    }
    lines.push(part)
  }
  const w = Math.min(limit, Math.max(...lines.map(line => ctx.measureText(line).width))) + size * 0.9
  const h = size * (1.2 * lines.length + 0.45)
  ctx.fillStyle = c.background
  rounded(ctx, -w / 2, -h / 2, w, h, size * 0.28)
  ctx.fill()
  ctx.fillStyle = c.color
  for (const [i, line] of lines.entries())
    ctx.fillText(line, 0, (i - (lines.length - 1) / 2) * size * 1.2, limit)
  ctx.restore()
}

export function drawOverlay(ctx: Context, p: Project, time: number) {
  for (const c of p.captions) caption(ctx, c, time)
  if (!p.watermark.trim()) return
  const { width: w, height: h } = ctx.canvas
  const size = Math.min(w, h) * 0.027
  ctx.save()
  ctx.font = '600 ' + size + 'px ' + font
  ctx.textAlign = 'right'
  ctx.textBaseline = 'bottom'
  ctx.fillStyle = '#ffffffee'
  ctx.shadowColor = '#000000bf'
  ctx.shadowBlur = size * 0.25
  ctx.shadowOffsetY = size * 0.08
  ctx.fillText(p.watermark, w - size, h - size, w * 0.55)
  ctx.restore()
}
