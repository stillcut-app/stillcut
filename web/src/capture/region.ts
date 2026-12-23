import type { Region } from './types'
export type Point = { x: number; y: number }
export type Grip = 'n' | 'w' | 's' | 'e' | 'nw' | 'ne' | 'se' | 'sw'
export type Tool = 'move' | 'arrow' | 'box' | 'pen' | 'marker' | 'redact' | 'text'
export type Annotation = {
  tool: Exclude<Tool, 'move'>
  color: string
  thickness: number
  points: Point[]
  text?: string
}

export const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
export const full: Region = { x: 0, y: 0, width: 1, height: 1 }
export function normalizedPoint(x: number, y: number, rect: DOMRect): Point {
  return { x: clamp((x - rect.left) / rect.width, 0, 1), y: clamp((y - rect.top) / rect.height, 0, 1) }
}
export function box(a: Point, b: Point): Region {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  }
}
export function inBox(p: Point, r: Region) {
  return p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height
}
// Translate both corners together while Space is down. Clamp the offset
// instead of the two ends so dragging along an edge never shrinks the crop.
export function shiftCorners(a: Point, b: Point, from: Point, to: Point): [Point, Point] {
  const dx = clamp(to.x - from.x, -Math.min(a.x, b.x), 1 - Math.max(a.x, b.x))
  const dy = clamp(to.y - from.y, -Math.min(a.y, b.y), 1 - Math.max(a.y, b.y))
  return [
    { x: a.x + dx, y: a.y + dy },
    { x: b.x + dx, y: b.y + dy },
  ]
}
export function drag(a: Point, b: Point, r: Region): Region {
  return { ...r, x: clamp(r.x + b.x - a.x, 0, 1 - r.width), y: clamp(r.y + b.y - a.y, 0, 1 - r.height) }
}
export function resize(pt: Point, r: Region, dir: Grip): Region {
  const a = { x: dir.includes('w') ? pt.x : r.x, y: dir.includes('n') ? pt.y : r.y }
  const b = { x: dir.includes('e') ? pt.x : r.x + r.width, y: dir.includes('s') ? pt.y : r.y + r.height }
  return box(a, b)
}
export function pixelBox(r: Region, w: number, h: number): Region {
  const x = clamp(Math.round(r.x * w), 0, w - 1)
  const y = clamp(Math.round(r.y * h), 0, h - 1)
  return {
    x,
    y,
    width: clamp(Math.round((r.x + r.width) * w) - x, 1, w - x),
    height: clamp(Math.round((r.y + r.height) * h) - y, 1, h - y),
  }
}
export function paint(ctx: CanvasRenderingContext2D, mark: Annotation, w: number, h: number) {
  const first = mark.points[0]
  const last = mark.points[mark.points.length - 1]
  const ax = first.x * w,
    ay = first.y * h,
    bx = last.x * w,
    by = last.y * h
  ctx.save()
  ctx.strokeStyle = ctx.fillStyle = mark.color
  ctx.lineWidth = mark.thickness
  ctx.lineJoin = ctx.lineCap = 'round'
  ctx.beginPath()
  switch (mark.tool) {
    case 'arrow': {
      const angle = Math.atan2(by - ay, bx - ax)
      const length = Math.min(mark.thickness * 4.4, Math.hypot(by - ay, bx - ax) * 0.65)
      ctx.moveTo(ax, ay)
      ctx.lineTo(bx, by)
      ctx.moveTo(bx - length * Math.cos(angle - 0.57), by - length * Math.sin(angle - 0.57))
      ctx.lineTo(bx, by)
      ctx.lineTo(bx - length * Math.cos(angle + 0.57), by - length * Math.sin(angle + 0.57))
      ctx.stroke()
      break
    }
    case 'box':
      ctx.strokeRect(ax, ay, bx - ax, by - ay)
      break
    case 'pen':
      ctx.moveTo(ax, ay)
      if (mark.points.length === 1) ctx.lineTo(ax + 0.1, ay + 0.1)
      for (let i = 1; i < mark.points.length; i++) {
        const point = mark.points[i]
        ctx.lineTo(point.x * w, point.y * h)
      }
      ctx.stroke()
      break
    case 'marker':
      ctx.globalAlpha = 0.35
      ctx.fillRect(ax, ay, bx - ax, by - ay)
      break
    case 'redact': {
      // Round outwards. No semi-transparent edge pixels revealing a glyph.
      ctx.fillStyle = '#111318'
      const x = Math.floor(Math.min(ax, bx)),
        y = Math.floor(Math.min(ay, by))
      ctx.fillRect(x, y, Math.ceil(Math.max(ax, bx)) - x, Math.ceil(Math.max(ay, by)) - y)
      break
    }
    case 'text':
      if (mark.text) {
        ctx.font = '600 ' + mark.thickness * 5.2 + 'px system-ui, sans-serif'
        ctx.textBaseline = 'top'
        ctx.shadowBlur = mark.thickness
        ctx.shadowColor = 'rgba(0,0,0,.24)'
        ctx.fillText(mark.text, ax, ay)
      }
      break
  }
  ctx.restore()
}
