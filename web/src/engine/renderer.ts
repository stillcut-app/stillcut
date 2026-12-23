import { cameraMotion, geometry, type Geometry } from './geometry'
import { loadImage } from './media'
import { browserIcon } from './browser-assets'
import type { Project, Size } from './model'
import { Perspective } from './perspective'
import { pointerChanged } from './pointer'
import { ProtectedSource } from './redaction'
import { context, drawBackground, drawOverlay, drawPlane, drawShadow, type Picture } from './visuals'

// Keep crop and ordered mask inputs by value. Even an in-place redaction
// edit on the same document must invalidate every pixel of a projected layer.
function coverage(media: Size, { crop, annotations }: Project) {
  let key = [media.width, media.height, crop.x, crop.y, crop.width, crop.height].join(',')
  for (const a of annotations) {
    if (a.type === 'redact' || a.type === 'pixelate')
      key += JSON.stringify([a.type, a.x, a.y, a.x2, a.y2, a.color, a.size])
  }
  return key
}

/** One compositor shared by the preview, still export and video encoder. */
export class Renderer {
  private assetUrl?: string
  private asset?: HTMLImageElement
  private loading?: Promise<void>
  private brand?: Project['browserBrand']
  private brandAsset?: HTMLImageElement
  private brandJob?: Promise<void>
  private wallpaperJob?: Promise<void>
  private abortImage?: AbortController
  private backdrop = document.createElement('canvas')
  private liveShadow?: HTMLCanvasElement
  private shadowKey = ''
  private mosaic = document.createElement('canvas')
  private protectedSource = new ProtectedSource()
  private protectedFrame?: {
    project: Project
    video: HTMLVideoElement
    src: string
    frame: number
    coverage: string
  }
  private key = ''
  private perspective?: Perspective
  private layer?: {
    project: Project
    image: HTMLImageElement | HTMLVideoElement
    src: string
    width: number
    height: number
    frame?: number
    time: number
    coverage: string
  }

  constructor(
    private canvas: HTMLCanvasElement,
    private opaque = false,
    private preview = false,
  ) {}

  prepare(project: Project): Promise<void> | undefined {
    this.layer = undefined
    this.protectedFrame = undefined
    if (this.liveShadow && (!project.shadow || !project.zooms.length)) {
      this.liveShadow.width = this.liveShadow.height = 0
      this.liveShadow = undefined
      this.shadowKey = ''
    }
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
    }
    if (this.key && project.background.type === 'none' && !project.shadow) {
      this.backdrop.width = this.backdrop.height = 0
      this.key = ''
    }
    if (this.mosaic.width && !project.annotations.some(a => a.type === 'pixelate')) {
      this.mosaic.width = this.mosaic.height = 0
    }
    const url = project.background.type === 'image' ? project.background.image : undefined
    const brand = project.frame === 'browser' ? project.browserBrand : undefined
    if (url === this.assetUrl && brand === this.brand) return this.loading
    if (brand !== this.brand) {
      this.brand = brand
      this.brandAsset = undefined
      this.brandJob = brand
        ? browserIcon(brand).then(icon => {
            if (this.brand === brand) {
              this.brandAsset = icon
              this.layer = undefined
            }
          })
        : undefined
    }
    if (url !== this.assetUrl) {
      this.abortImage?.abort()
      this.asset = undefined
      this.assetUrl = url
      this.key = ''
      this.wallpaperJob = undefined
      if (url) {
        const owner = (this.abortImage = new AbortController())
        this.wallpaperJob = loadImage(url, owner.signal).then(image => {
          if (!owner.signal.aborted) {
            this.asset = image
            this.key = ''
          }
        })
      }
    }
    this.loading =
      this.wallpaperJob && this.brandJob
        ? Promise.all([this.wallpaperJob, this.brandJob]).then(() => {})
        : this.wallpaperJob || this.brandJob
    return this.loading
  }

  /** Reuse the prepared assets. No raw image or video gets mounted in the
   * live scene, even for one frame during an edit. */
  stageBackground(target: HTMLCanvasElement, project: Project) {
    const b = project.background
    if (b.type === 'image' && b.image && !this.asset) return false
    const { width, height } = this.canvas
    const ctx = context(target, width, height)
    if (this.key === [width, height, b.type, b.color, b.end, b.angle, b.blur, b.noise, false].join(',')) {
      ctx.drawImage(this.backdrop, 0, 0)
    } else drawBackground(ctx, b, this.asset)
    return true
  }

  stagePicture(
    target: HTMLCanvasElement,
    g: Geometry,
    project: Project,
    media: Size,
    source: Picture,
    time: number,
    frame: number,
  ) {
    const layer = context(target, target.width, target.height)
    const video = source instanceof HTMLVideoElement
    const key = video && project.annotations.length ? coverage(media, project) : ''
    const picture = this.picture(media, source, project, key, video ? frame : undefined)
    layer.clearRect(0, 0, target.width, target.height)
    layer.save()
    try {
      layer.scale(target.width / g.width, target.height / g.height)
      drawPlane(
        layer,
        g,
        project,
        media,
        picture,
        this.mosaic,
        time,
        this.brand === project.browserBrand ? this.brandAsset : undefined,
      )
    } finally {
      layer.restore()
    }
  }

  // Keep the expensive image, grain and blur cached throughout live camera
  // moves. A soft shadow can use fewer pixels than the sharp source plane.
  private playbackShadow(ctx: CanvasRenderingContext2D, g: Geometry, project: Project) {
    const surface = (this.liveShadow ??= document.createElement('canvas'))
    const { width, height } = ctx.canvas
    const key = g.moving
      ? ''
      : [
          width,
          height,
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
        ].join(',')
    if (!key || this.shadowKey !== key) {
      const scale = Math.min(1, 960 / Math.max(width, height))
      const w = Math.max(1, Math.round(width * scale))
      const h = Math.max(1, Math.round(height * scale))
      const shadow = context(surface, w, h)
      shadow.clearRect(0, 0, w, h)
      shadow.save()
      shadow.scale(w / width, h / height)
      // Canvas shadowBlur and shadowOffset are independent of its transform.
      drawShadow(shadow, g, { ...project, shadow: project.shadow * scale })
      shadow.restore()
      this.shadowKey = key
    }
    ctx.drawImage(surface, 0, 0, width, height)
  }

  // Reuse only the already masked surface. A continuous cursor or zoom can
  // move four times per 30 fps source frame on a 120 Hz display.
  private picture(media: Size, source: Picture, project: Project, maskKey: string, frame?: number) {
    const previous = this.protectedFrame
    if (
      previous &&
      frame === previous.frame &&
      previous.project === project &&
      previous.video === source &&
      previous.src === (previous.video.currentSrc || previous.video.src) &&
      previous.coverage === maskKey
    )
      return this.protectedSource
    this.protectedFrame = undefined
    const picture = this.protectedSource.prepare(media, source, project)
    if (frame !== undefined && picture === this.protectedSource && source instanceof HTMLVideoElement) {
      this.protectedFrame = {
        project,
        video: source,
        src: source.currentSrc || source.src,
        frame,
        coverage: maskKey,
      }
    }
    return picture
  }

  /** While playing, pass a generation which changes on every new decoder
   * frame, seek or edit. Paused paints and exports omit the generation. */
  draw(media: Size, source: Picture, project: Project, time: number, frame?: number) {
    const live = this.preview && frame !== undefined && Number.isSafeInteger(frame)
    const video =
      live && source instanceof HTMLVideoElement && !source.seeking && source.readyState >= 2
        ? source
        : undefined
    const generation = video ? frame : undefined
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
    // Prime the wallpaper without a shadow even before Play. Otherwise the
    // first animated frame would also regenerate its image blur and grain.
    const splitShadow = this.preview && project.shadow > 0 && project.zooms.length > 0
    const cacheShadow = project.shadow > 0 && !g.moving && !splitShadow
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
    if (live && splitShadow) this.playbackShadow(ctx, g, project)
    else if (!cacheShadow) drawShadow(ctx, g, project)
    if (g.tilted || motion) {
      const perspective = (this.perspective ??= new Perspective())
      // Keep the plane dimensions fixed through animated zooms. Otherwise a
      // new GPU texture would be allocated for every step of the transition.
      const peak = project.zooms.reduce((scale, z) => Math.max(scale, z.scale), 1)
      const bounded = !!video || (this.preview && !!project.motionBlur)
      const k = Math.min(
        2,
        Math.max(1, project.scale * peak),
        (bounded ? 1920 : 4096) / Math.max(g.width, g.height),
        Math.sqrt((bounded ? 2_073_600 : 9_000_000) / g.width / g.height),
      )
      const w = Math.max(1, Math.ceil(g.width * k)),
        h = Math.max(1, Math.ceil(g.height * k))
      // Never reuse an opaque canvas, decoder sample or unversioned video.
      // During a zoom one decoded frame can cover several display refreshes.
      const image = video ?? (source instanceof HTMLImageElement && source.complete ? source : undefined)
      const maskKey = image ? coverage(media, project) : ''
      const previous = this.layer
      const cached =
        image &&
        previous &&
        previous.project === project &&
        previous.image === image &&
        previous.frame === generation &&
        previous.src === (image.currentSrc || image.src) &&
        previous.width === g.width &&
        previous.height === g.height &&
        perspective.plane.width === w &&
        perspective.plane.height === h &&
        (!project.pointer?.enabled || (live && !pointerChanged(project, previous.time, time))) &&
        previous.coverage === maskKey
      if (!cached) {
        this.layer = undefined
        const picture = this.picture(media, source, project, maskKey, generation)
        const layer = context(perspective.plane, w, h)
        layer.clearRect(0, 0, w, h)
        layer.save()
        layer.scale(w / g.width, h / g.height)
        drawPlane(
          layer,
          g,
          project,
          media,
          picture,
          this.mosaic,
          time,
          this.brand === project.browserBrand ? this.brandAsset : undefined,
        )
        layer.restore()
        if (image)
          this.layer = {
            project,
            image,
            src: image.currentSrc || image.src,
            width: g.width,
            height: g.height,
            frame: generation,
            time,
            coverage: maskKey,
          }
      }
      perspective.composite(ctx, g, !cached, motion, this.preview, live)
    } else {
      const maskKey = video && project.annotations.length ? coverage(media, project) : ''
      const picture = this.picture(media, source, project, maskKey, generation)
      ctx.save()
      ctx.translate(g.cx, g.cy)
      ctx.rotate(g.theta)
      ctx.scale(g.scale, g.scale)
      ctx.translate(-g.width / 2, -g.height / 2)
      drawPlane(
        ctx,
        g,
        project,
        media,
        picture,
        this.mosaic,
        time,
        this.brand === project.browserBrand ? this.brandAsset : undefined,
      )
      ctx.restore()
    }
    drawOverlay(ctx, project, time)
  }

  dispose() {
    this.abortImage?.abort()
    this.brand = undefined
    this.brandAsset = undefined
    this.asset = undefined
    this.layer = undefined
    this.protectedFrame = undefined
    if (this.liveShadow) this.liveShadow.width = this.liveShadow.height = 0
    this.liveShadow = undefined
    this.protectedSource.dispose()
    this.perspective?.dispose()
    this.perspective = undefined
    this.backdrop.width = this.backdrop.height = this.mosaic.width = this.mosaic.height = 0
  }
}
