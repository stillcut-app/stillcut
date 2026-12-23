import type { Annotation, Project, Size } from './model'
import { context, cover, paint, type Context, type Picture } from './visuals'

type StillCache = Size & {
  source: HTMLImageElement
  src: string
  crop: Project['crop']
  masks: Pick<Annotation, 'x' | 'y' | 'x2' | 'y2' | 'color'>[]
}

// The prepared source contains only opaque masks. Pen samples, captions and
// mosaic adjustments are painted later and do not invalidate this surface.
// Compare the ordered paint inputs, including the dimensions of oriented media.
function matches(cache: StillCache, media: Size, { crop, annotations }: Project) {
  if (
    cache.width !== media.width ||
    cache.height !== media.height ||
    cache.src !== (cache.source.currentSrc || cache.source.src) ||
    cache.crop.x !== crop.x ||
    cache.crop.y !== crop.y ||
    cache.crop.width !== crop.width ||
    cache.crop.height !== crop.height
  )
    return false
  let i = 0
  for (const a of annotations) {
    if (a.type !== 'redact') continue
    const m = cache.masks[i++]
    if (!m || m.x !== a.x || m.y !== a.y || m.x2 !== a.x2 || m.y2 !== a.y2 || m.color !== a.color)
      return false
  }
  return i === cache.masks.length
}

/** Reusable, source-resolution surface. Remove hidden pixels before mosaic
 * sampling, downscaling or projecting the image. Drawing only a rectangle
 * on top of the composition can leave samples in adjacent mosaic cells. */
export class ProtectedSource {
  private surface = document.createElement('canvas')
  private cache?: StillCache
  private left = 0
  private top = 0
  private fx = 1
  private fy = 1

  prepare(media: Size, source: Picture, project: Project): Picture {
    const { annotations, crop } = project
    const { width, height } = media
    const trimmed = crop.x > 0 || crop.y > 0 || crop.width < 1 || crop.height < 1
    if (!annotations.some(a => a.type === 'redact' || (trimmed && a.type === 'pixelate'))) {
      if (this.surface.width) this.dispose()
      return source
    }
    if (this.cache && this.cache.source === source && matches(this.cache, media, project)) return this
    this.cache = undefined
    const x = (this.left = Math.floor(crop.x * width))
    const y = (this.top = Math.floor(crop.y * height))
    const w = Math.max(1, Math.ceil((crop.x + crop.width) * width) - x)
    const h = Math.max(1, Math.ceil((crop.y + crop.height) * height) - y)
    // Keep even very large source photos under the same 16 MP canvas limit
    // as still exports. Typical 4K video can be masked at native resolution.
    const scale = Math.min(1, 16384 / Math.max(w, h), Math.sqrt((4096 * 4096) / w / h))
    const ctx = context(this.surface, Math.max(1, Math.floor(w * scale)), Math.max(1, Math.floor(h * scale)))
    const { width: sw, height: sh } = this.surface
    const fx = (this.fx = sw / w),
      fy = (this.fy = sh / h)
    ctx.clearRect(0, 0, sw, sh)
    paint(ctx, source, x, y, w, h, 0, 0, sw, sh)
    for (const mask of annotations) {
      if (mask.type !== 'redact') continue
      const dx = (mask.x * width - x) * fx,
        dy = (mask.y * height - y) * fy
      const ex = ((mask.x2 ?? mask.x) * width - x) * fx
      const ey = ((mask.y2 ?? mask.y) * height - y) * fy
      cover(ctx, mask.color, dx, dy, ex, ey)
    }
    // A video element, decoder sample or canvas may change in place between
    // frames. Only a loaded still can own a cached copy.
    if (source instanceof HTMLImageElement && source.complete) {
      this.cache = {
        source,
        src: source.currentSrc || source.src,
        width,
        height,
        crop: { ...crop },
        masks: annotations
          .filter(a => a.type === 'redact')
          .map(({ x, y, x2, y2, color }) => ({ x, y, x2, y2, color })),
      }
    }
    return this
  }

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
  ) {
    ctx.drawImage(
      this.surface,
      (sx - this.left) * this.fx,
      (sy - this.top) * this.fy,
      sw * this.fx,
      sh * this.fy,
      dx,
      dy,
      dw,
      dh,
    )
  }

  dispose() {
    this.cache = undefined
    this.left = this.top = this.surface.width = this.surface.height = 0
  }
}
