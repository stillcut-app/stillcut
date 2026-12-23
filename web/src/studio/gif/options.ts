import type { Size } from '../../engine/model'

export type GifSettings = Size & { fps: 15 | 24; colors: 64 | 128 | 256 }
export const gifEdges = [480, 720, 960] as const
export type GifEdge = (typeof gifEdges)[number]

export function gifSize(source: Size, longest: GifEdge): Size {
  const scale = Math.min(1, longest / Math.max(source.width, source.height))
  return {
    width: Math.max(1, Math.round(source.width * scale)),
    height: Math.max(1, Math.round(source.height * scale)),
  }
}

// GIF delays are integer centiseconds. Round the accumulated clock, not each
// frame separately. Keep even a final partial sample visible for two ticks.
export function gifTicks(frame: number, count: number, seconds: number, fps: number) {
  const total = Math.max(2, Math.round(seconds * 100))
  const boundary = (n: number) =>
    n === 0 ? 0 : n === count ? total : Math.min(total - 2, Math.round((n * 100) / fps))
  return boundary(frame + 1) - boundary(frame)
}
