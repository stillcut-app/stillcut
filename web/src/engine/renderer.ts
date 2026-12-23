import { cameraMotion, geometry } from './geometry'
import { loadImage } from './media'
import type { Project, Size } from './model'
import { Perspective } from './perspective'
import { ProtectedSource } from './redaction'
import { context, drawBackground, drawOverlay, drawPlane, drawShadow, type Picture } from './visuals'

/** One compositor shared by the preview, still export and video encoder. */
export class Renderer {
  private assetUrl?: string
  private asset?: HTMLImageElement
  private loading?: Promise<void>
  private abortImage?: AbortController
  private backdrop = document.createElement('canvas')
  private mosaic = document.createElement('canvas')
  private protectedSource = new ProtectedSource()
  private key = ''
  private perspective?: Perspective
  private layer?: { project: Project; image: HTMLImageElement; src: string; width: number; height: number }

  constructor(
    private canvas: HTMLCanvasElement,
    private opaque = false,
    private preview = false,
  ) {}

  prepare(project: Project): Promise<void> | undefined {
    // Drop large backing surfaces when the edit no longer uses them.
    // Retain a tilted plane between animation segments to avoid reallocating.
    if (
      this.perspective &&
      !project.tiltX &&
      !project.tiltY &&
      !project.zooms.some(z => z.tiltX || z.tiltY || (project.motionBlur && z.ease > 0))
    ) {
      this.perspective.dispose()
      this.perspective = undefined
      this.layer = undefined
    }
    if (this.key && project.background.type === 'none' && !project.shadow) {
      this.backdrop.width = this.backdrop.height = 0
      this.key = ''
    }
    if (this.mosaic.width && !project.annotations.some(a => a.type === 'pixelate')) {
      this.mosaic.width = this.mosaic.height = 0
    }
    const url = project.background.type === 'image' ? project.background.image : undefined
    if (url === this.assetUrl) return this.loading
    this.abortImage?.abort()
    this.asset = undefined
    this.assetUrl = url
    this.key = ''
    this.loading = undefined
    if (!url) return
    const owner = (this.abortImage = new AbortController())
    return (this.loading = loadImage(url, owner.signal).then(image => {
      if (!owner.signal.aborted) {
        this.asset = image
        this.key = ''
      }
    }))
  }

  draw(media: Size, source: Picture, project: Project, time: number) {
    const picture = this.protectedSource.prepare(media, source, project)
    const g = geometry(media, project, this.canvas, time)
    const motion = project.motionBlur ? cameraMotion(media, project, this.canvas, time, g) : undefined
    const { width, height } = this.canvas
    const ctx = context(this.canvas, width, height)
    ctx.clearRect(0, 0, width, height)
    if (this.opaque) {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, width, height)
    }
    const b = project.background
    // Cache the shadow with the backdrop when the camera is steady.
    // While moving, composite just the changing shadow on top of it.
    const cacheShadow = project.shadow > 0 && !g.moving
    if (b.type !== 'none' || cacheShadow) {
      const key = [
        width,
        height,
        b.type,
        b.color,
        b.end,
        b.angle,
        b.blur,
        b.noise,
        cacheShadow && [
          g.width,
          g.height,
          g.cx,
          g.cy,
          g.theta,
          g.tx,
          g.ty,
          g.scale,
          project.radius,
          project.shadow,
        ],
      ].join(',')
      if (this.key !== key) {
        const back = context(this.backdrop, width, height)
        drawBackground(back, b, this.asset)
        if (cacheShadow) drawShadow(back, g, project)
        this.key = key
      }
      ctx.drawImage(this.backdrop, 0, 0)
    }
    if (!cacheShadow) drawShadow(ctx, g, project)
    if (g.tilted || motion) {
      const perspective = (this.perspective ??= new Perspective())
      // Keep the plane dimensions fixed through animated zooms. Otherwise a
      // new GPU texture would be allocated for every step of the transition.
      const peak = project.zooms.reduce((scale, z) => Math.max(scale, z.scale), 1)
      const live = this.preview && project.motionBlur
      const k = Math.min(
        2,
        Math.max(1, project.scale * peak),
        (live ? 1920 : 4096) / Math.max(g.width, g.height),
        Math.sqrt((live ? 2_073_600 : 9_000_000) / g.width / g.height),
      )
      const w = Math.max(1, Math.ceil(g.width * k)),
        h = Math.max(1, Math.ceil(g.height * k))
      const cached =
        this.layer &&
        !project.pointer?.enabled &&
        this.layer.project === project &&
        this.layer.image === source &&
        this.layer.src === (this.layer.image.currentSrc || this.layer.image.src) &&
        this.layer.width === g.width &&
        this.layer.height === g.height
      if (!cached) {
        const layer = context(perspective.plane, w, h)
        layer.clearRect(0, 0, w, h)
        layer.save()
        layer.scale(w / g.width, h / g.height)
        drawPlane(layer, g, project, media, picture, this.mosaic, time)
        layer.restore()
        this.layer =
          source instanceof HTMLImageElement && source.complete
            ? {
                project,
                image: source,
                src: source.currentSrc || source.src,
                width: g.width,
                height: g.height,
              }
            : undefined
      }
      perspective.composite(ctx, g, !cached, motion, this.preview)
    } else {
      ctx.save()
      ctx.translate(g.cx, g.cy)
      ctx.rotate(g.theta)
      ctx.scale(g.scale, g.scale)
      ctx.translate(-g.width / 2, -g.height / 2)
      drawPlane(ctx, g, project, media, picture, this.mosaic, time)
      ctx.restore()
    }
    drawOverlay(ctx, project, time)
  }

  dispose() {
    this.abortImage?.abort()
    this.asset = undefined
    this.layer = undefined
    this.protectedSource.dispose()
    this.perspective?.dispose()
    this.perspective = undefined
    this.backdrop.width = this.backdrop.height = this.mosaic.width = this.mosaic.height = 0
  }
}
