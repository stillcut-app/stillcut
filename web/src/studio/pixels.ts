import type { Point, Size } from '../engine/model'

export type Instrument = 'color' | 'ruler' | 'rectangle'
export type Endpoint = 'a' | 'b'
export const cells = 15
export const radius = (cells - 1) / 2

// Points are pixel indices in the flattened output. They never address the source file.
export function fitSheet(size: Size, area: Size): Size {
  const scale = Math.min(area.width / size.width, area.height / size.height)
  return { width: Math.max(1, size.width * scale), height: Math.max(1, size.height * scale) }
}

export function inside(point: Point, size: Size): Point {
  return {
    x: Math.max(0, Math.min(size.width - 1, Math.floor(point.x))),
    y: Math.max(0, Math.min(size.height - 1, Math.floor(point.y))),
  }
}

export function pixelAt(size: Size, view: Size, x: number, y: number) {
  return inside({ x: (x * size.width) / view.width, y: (y * size.height) / view.height }, size)
}

export function markerAt(point: Point, size: Size, view: Size) {
  return {
    x: ((point.x + 0.5) * view.width) / size.width,
    y: ((point.y + 0.5) * view.height) / size.height,
  }
}

export function loupePixel(point: Point, size: Size, position: Point) {
  return inside({ x: point.x + position.x - radius, y: point.y + position.y - radius }, size)
}

export function nudge(point: Point, size: Size, key: string, fast = false) {
  const by = fast ? 10 : 1
  const offsets: Record<string, Point> = {
    ArrowLeft: { x: -by, y: 0 },
    ArrowRight: { x: by, y: 0 },
    ArrowUp: { x: 0, y: -by },
    ArrowDown: { x: 0, y: by },
  }
  const offset = offsets[key]
  return offset ? inside({ x: point.x + offset.x, y: point.y + offset.y }, size) : null
}

// Distance is between centers. A selected rectangle includes both end pixels.
export function measure(a: Point, b: Point) {
  const dx = b.x - a.x,
    dy = b.y - a.y
  const width = Math.abs(dx) + 1,
    height = Math.abs(dy) + 1
  return {
    dx,
    dy,
    width,
    height,
    left: Math.min(a.x, b.x),
    top: Math.min(a.y, b.y),
    distance: Number(Math.hypot(dx, dy).toFixed(2)) + ' px',
    dimensions: width + ' × ' + height + ' px',
  }
}

export function pixelColor(rgba: Uint8ClampedArray) {
  const [red, green, blue, alpha] = rgba
  const channels = [red, green, blue]
  const translucent = alpha !== 255
  const opacity = Number((alpha / 255).toFixed(3))
  const hex =
    '#' +
    (translucent ? [...channels, alpha] : channels)
      .map(channel => channel.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  const values = channels.join(', ') + (translucent ? ', ' + opacity : '')
  const rgb = (translucent ? 'rgba(' : 'rgb(') + values + ')'
  return { hex, rgb, values, translucent }
}
