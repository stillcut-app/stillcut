import { levels, silence } from './levels'
import { clamp, geometry, outputSize, stillChanged } from './geometry'
import {
  clipDuration,
  createProject,
  duration,
  frameTime,
  locate,
  type Media,
  type Project,
  type Point,
} from './model'
import { Renderer } from './renderer'
import { liveScene } from './live-scene'

type AudioTrack = { enabled: boolean }
type VideoWithTracks = HTMLVideoElement & { audioTracks?: ArrayLike<AudioTrack> }

/**
 * A preview only schedules work while playing, loading a frame or editing.
 * The HTML decoder supplies the playback clock, so dropped frames do not
 * desynchronize annotations and audio on slower machines.
 */
export class Preview {
  private project: Project
  private positionSec = 0
  private active = false
  private renderer: Renderer
  private video?: HTMLVideoElement
  private frameId = 0
  private stillQueued = false
  private pendingSeek = false
  private clock = 0
  private lastDraw = -1
  private videoCallback?: number
  private presentedAt = -Infinity
  private frameDirty = true
  private decodedFrame = 0
  private lastFrameCount = -1
  private waiting = false
  private resize?: ResizeObserver
  private destroyed = false
  private imageTask?: Promise<void>
  private movieIndex = 0
  private errorReported = false
  private scene?: ReturnType<typeof liveScene>
  private triedScene = false

  constructor(
    private canvas: HTMLCanvasElement,
    private media: Media,
    private onTime: (time: number, playing: boolean, advancing?: boolean) => void = () => {},
    private onError: (error: Error) => void = () => {},
    private layers?: HTMLElement | null,
  ) {
    this.project = createProject(media)
    this.renderer = new Renderer(canvas, false, true)
    if (media.element instanceof HTMLVideoElement) {
      const video: VideoWithTracks = (this.video = media.element)
      video.addEventListener('seeked', this.decoded)
      video.addEventListener('loadeddata', this.decoded)
      video.addEventListener('waiting', this.buffering)
      video.addEventListener('playing', this.resumed)
      // Some ScreenCaptureKit recordings keep mic and computer sound separate.
      if (video.audioTracks) {
        for (const track of Array.from(video.audioTracks)) track.enabled = true
      }
    }
    document.addEventListener('visibilitychange', this.visibility)
    if (typeof ResizeObserver !== 'undefined') {
      this.resize = new ResizeObserver(this.resizeCanvas)
      this.resize.observe(canvas)
    }
    this.resizeCanvas()
    this.schedule()
  }

  get time() {
    return this.positionSec
  }
  get playing() {
    return this.active
  }

  update(project: Project) {
    if (this.destroyed) return
    this.clearScene()
    const before = locate(this.project, this.time)
    this.project = project
    const end = duration(project)
    if (this.time > end) {
      this.positionSec = end
      this.pause()
      this.onTime(end, false)
    }
    const now = locate(project, this.time)
    this.movieIndex = now.index
    if (Math.abs(frameTime(now) - frameTime(before)) > 1e-8) {
      this.pendingSeek = true
      this.clock = performance.now() - this.time * 1000
    }
    this.setLevels()
    const task = this.renderer.prepare(project)
    if (task !== this.imageTask) {
      this.imageTask = task
      task?.then(this.decoded, error => {
        if (!this.destroyed && task === this.imageTask && error?.name !== 'AbortError') {
          this.onError(new Error('The background image couldn’t be loaded. Choose another image.'))
        }
      })
    }
    this.resizeCanvas()
    this.decoded()
  }

  seek(time: number) {
    if (this.destroyed || !Number.isFinite(time)) return
    this.clearScene()
    this.positionSec = clamp(time, 0, duration(this.project))
    this.movieIndex = locate(this.project, this.time).index
    this.clock = performance.now() - this.time * 1000
    this.pendingSeek = true
    this.onTime(this.time, this.active, false)
    this.decoded()
  }

  play() {
    if (this.active || this.destroyed) return
    if (this.time >= duration(this.project) - 0.001) this.seek(0)
    this.active = true
    this.clock = performance.now() - this.time * 1000
    this.startVideo()
    this.onTime(this.time, true, this.advancing())
    this.schedule()
  }

  pause() {
    if (!this.active) return
    this.active = false
    this.clearScene()
    // A compositor animation may already be between the last two JS ticks.
    // Stop on the actual clock, including when a long frame delayed the UI.
    if (!this.video && !this.pendingSeek && this.time < duration(this.project)) {
      this.positionSec = clamp((performance.now() - this.clock) / 1000, 0, duration(this.project))
    }
    silence(this.video)
    if (this.video && !this.video.seeking && !this.pendingSeek && this.time < duration(this.project)) {
      // The decoder can move past the last painted frame between refreshes.
      // Match the paused playhead to it, but never show footage past a cut.
      const { clip, offset } = locate(this.project, this.time)
      const source = this.video.currentTime
      if (source < clip.start || source >= clip.end) this.pendingSeek = true
      else this.positionSec = offset + (source - clip.start) / clip.speed
    }
    this.onTime(this.time, false)
    this.decoded()
  }

  /** Synchronously include the latest edits in a thumbnail. Never hand a
   * caller the previous project's pixels or a frame outside a pending trim. */
  flush(project: Project) {
    if (this.destroyed || project !== this.project) return false
    if (this.video && (this.pendingSeek || this.video.seeking || this.video.readyState < 2)) return false
    if (!this.scene && this.lastDraw === this.time && !this.frameDirty) return true
    try {
      this.renderer.draw(this.media, this.media.element, project, this.time)
      this.lastDraw = this.time
      return true
    } catch {
      return false
    }
  }

  /** Pointer coordinates in canvas space, fractions of total composition. */
  canvasPoint(clientX: number, clientY: number) {
    const rect = this.canvas.getBoundingClientRect()
    return { x: (clientX - rect.left) / rect.width, y: (clientY - rect.top) / rect.height }
  }

  /** Convert a pointer to a point on the uncut source. Negative or >1 means outside. */
  point(clientX: number, clientY: number): Point {
    const p = this.canvasPoint(clientX, clientY)
    return geometry(this.media, this.project, this.canvas, this.time).canvasToSource({
      x: p.x * this.canvas.width,
      y: p.y * this.canvas.height,
    })
  }

  position(x: number, y: number): Point {
    const rect = this.canvas.getBoundingClientRect()
    const p = geometry(this.media, this.project, this.canvas, this.time).sourceToCanvas({ x, y })
    return {
      x: rect.left + (p.x / this.canvas.width) * rect.width,
      y: rect.top + (p.y / this.canvas.height) * rect.height,
    }
  }

  dispose() {
    this.destroyed = true
    this.clearScene()
    this.active = false
    cancelAnimationFrame(this.frameId)
    if (this.videoCallback !== undefined) this.video?.cancelVideoFrameCallback(this.videoCallback)
    this.resize?.disconnect()
    document.removeEventListener('visibilitychange', this.visibility)
    silence(this.video)
    this.video?.removeEventListener('seeked', this.decoded)
    this.video?.removeEventListener('loadeddata', this.decoded)
    this.video?.removeEventListener('waiting', this.buffering)
    this.video?.removeEventListener('playing', this.resumed)
    this.renderer.dispose()
  }

  private clearScene() {
    this.triedScene = false
    if (!this.scene) return
    this.scene.dispose()
    this.scene = undefined
    this.lastDraw = -1
    this.frameDirty = true
  }

  private resizeCanvas = () => {
    const { width, height } = outputSize(this.media, this.project)
    const box = this.canvas.getBoundingClientRect()
    const k = Math.min(
      1920 / Math.max(width, height),
      box.width > 0 && box.height > 0
        ? Math.max(box.width / width, box.height / height) * (window.devicePixelRatio || 1)
        : 1,
    )
    const w = Math.max(1, Math.round(width * k)),
      h = Math.max(1, Math.round(height * k))
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.clearScene()
      this.canvas.width = w
      this.canvas.height = h
      this.decoded()
    } else this.scene?.fit()
  }

  private setLevels() {
    if (!this.video) return
    const clip = this.project.clips[this.movieIndex]
    if (!clip) return
    levels(this.video, clip, this.active)
  }

  private applySeek() {
    this.pendingSeek = false
    if (!this.video) return
    this.setLevels()
    const next = frameTime(locate(this.project, this.time))
    if (Math.abs(next - this.video.currentTime) > 1e-8) this.video.currentTime = next
  }

  private startVideo() {
    if (!this.video) return
    if (this.pendingSeek) this.applySeek()
    this.setLevels()
    this.watchVideoFrame()
    this.waiting = this.video.paused || this.video.readyState < 3
    this.video
      .play()
      .then(this.resumed)
      .catch(error => {
        if (!this.destroyed && this.active && error.name !== 'AbortError') {
          this.pause()
          this.onError(new Error('Playback couldn’t start on this device.'))
        }
      })
  }

  private buffering = () => {
    this.waiting = true
    if (this.active) {
      this.clearScene()
      this.onTime(this.time, true, false)
    }
  }
  private resumed = () => {
    if (!this.active || this.video?.paused) return
    this.waiting = false
    this.schedule()
  }

  // Avoid repainting a 15 or 30 fps recording on every display refresh.
  // WebViews that do not report presentations keep using the media clock.
  private watchVideoFrame() {
    if (!this.video?.requestVideoFrameCallback || this.videoCallback !== undefined) return
    this.videoCallback = this.video.requestVideoFrameCallback((now, frame) => {
      this.videoCallback = undefined
      this.presentedAt = now
      this.lastFrameCount = frame.presentedFrames
      this.frameDirty = true
      if (this.active) this.watchVideoFrame()
    })
  }

  private advancing() {
    const v = this.video
    // A still has no decoder. Its playhead can start immediately, even
    // when the first canvas paint after opening or scrubbing is pending.
    return (
      !v || (!this.pendingSeek && !this.waiting && !v.seeking && !v.paused && !v.ended && v.readyState >= 2)
    )
  }

  private advance(now: number) {
    const total = duration(this.project)
    if (!this.video) {
      this.positionSec = clamp((now - this.clock) / 1000, this.positionSec, total)
    } else if (!this.video.seeking) {
      const { clip, offset } = locate(this.project, this.time)
      const elapsed = Math.max(0, this.video.currentTime - clip.start) / clip.speed
      // An ended event from a previous clip may arrive after a seek back
      // into the same file. Read the decoder's current state instead.
      if (this.video.ended || this.video.currentTime >= clip.end - 0.00001) {
        this.positionSec = Math.min(total, offset + clipDuration(clip))
        const next = this.project.clips[this.movieIndex + 1]
        if (next) {
          this.movieIndex++
          this.setLevels()
          if (Math.abs(next.start - clip.end) > 0.0001) this.video.currentTime = next.start
          if (this.video.paused) this.startVideo()
        }
      } else {
        this.positionSec = offset + elapsed
      }
    }
    if (this.positionSec >= total - 0.00001) {
      this.positionSec = total
      this.applySeek()
      this.pause()
    } else {
      // Transport progress follows the display, independently of whether
      // this particular frame needs to be drawn on the canvas.
      this.onTime(this.time, true, this.advancing())
    }
  }

  private visibility = () => {
    // A window can be hidden between requestAnimationFrame and presentation.
    // Drop that stale request. The last paused frame must still be available
    // to the library thumbnail and to a window reopened from the menu bar.
    if (this.frameId) cancelAnimationFrame(this.frameId)
    this.frameId = 0
    if (document.hidden) {
      this.pause()
      if (this.frameDirty || this.pendingSeek) this.schedule()
    } else {
      this.resizeCanvas()
      this.decoded()
    }
  }

  private decoded = () => {
    this.clearScene()
    this.lastDraw = -1
    this.frameDirty = true
    this.schedule()
  }

  private freshVideo(now: number) {
    const video = this.video
    if (!video) return false
    if (this.frameDirty || !this.active) return true
    if (now - this.presentedAt <= 150) return false
    // Some WebViews suspend presentation callbacks for offscreen players.
    // A held frame on a quiet desktop should not trigger fresh texture
    // uploads at the display rate just because the audio clock is running.
    const count = video.getVideoPlaybackQuality?.().totalVideoFrames
    if (!count) return true
    if (count === this.lastFrameCount) return false
    this.lastFrameCount = count
    return true
  }

  private schedule() {
    if (this.destroyed || this.frameId || this.stillQueued) return
    if (document.hidden && !this.active) {
      // WKWebView suspends animation frames for a hidden launcher during
      // Stop → editor. Coalesce each paused edit or decode into one paint.
      // Playback always stays on the display clock.
      this.stillQueued = true
      queueMicrotask(() => {
        this.stillQueued = false
        if (this.destroyed) return
        if (document.hidden && !this.active) this.tick(performance.now())
        else this.schedule()
      })
    } else this.frameId = requestAnimationFrame(this.tick)
  }

  private tick = (now: number) => {
    this.frameId = 0
    if (this.destroyed) return
    try {
      if (this.pendingSeek) this.applySeek()
      else if (this.active) this.advance(now)
      const live = !!this.layers && this.active && this.advancing()
      if (!live && this.scene) this.clearScene()
      // New decoder frames and animated layers can use the full refresh
      // rate. Static content and repeated frames skip rasterization entirely.
      if (
        (this.lastDraw !== this.time || this.frameDirty) &&
        (!this.video || (!this.video.seeking && this.video.readyState >= 2))
      ) {
        const fresh = this.freshVideo(now)
        if (fresh) this.decodedFrame++
        if (live && !this.triedScene) {
          this.triedScene = true
          this.scene = liveScene(
            this.layers!,
            this.canvas,
            this.renderer,
            this.media,
            this.project,
            this.time,
            this.decodedFrame,
          )
        }
        if (this.scene) {
          this.scene.update(this.time, this.decodedFrame)
          this.frameDirty = false
        } else if (fresh || stillChanged(this.project, this.lastDraw, this.time)) {
          this.renderer.draw(
            this.media,
            this.media.element,
            this.project,
            this.time,
            this.active ? this.decodedFrame : undefined,
          )
          this.frameDirty = false
        }
        this.lastDraw = this.time
        this.errorReported = false
      }
      if (this.active) this.schedule()
    } catch (error) {
      this.pause()
      if (!this.errorReported) {
        this.errorReported = true
        this.onError(error instanceof Error ? error : new Error('Unable to render the preview.'))
      }
    }
  }
}
