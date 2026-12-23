import type { CaptureOptions, Region, VideoControls } from './types'
import { full, pixelBox } from './region'
import { recordingBudget, webMaxFps } from './recording'

export const cancelled = () => new DOMException('Capture cancelled', 'AbortError')
export const supportsDisplay = () => Boolean(navigator.mediaDevices?.getDisplayMedia)
export const supportsCamera = () => Boolean(navigator.mediaDevices?.getUserMedia)
export const canRecord = () => typeof MediaRecorder !== 'undefined'

// Also recognize the localized bridge's old fallback on upgrades. A generic
// audio error or a disappearing window should never send users to Settings.
export const screenAccessError = 'Screen access is unavailable for this copy of Stillcut.'
export function describeError(error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error ?? '')
  if (reason === 'Capture cancelled') return ''
  if (
    reason.includes(screenAccessError) ||
    /TCCs? (?:for|denied)|No shareable content available|user declined TCC/i.test(reason)
  ) {
    return screenAccessError
  }
  if (error instanceof DOMException) {
    switch (error.name) {
      case 'AbortError':
        return ''
      case 'NotAllowedError':
      case 'SecurityError':
        return /Mac/.test(navigator.platform) && !navigator.maxTouchPoints
          ? 'Capture cancelled or blocked. For screen sharing, allow this browser in System Settings → Privacy & Security → Screen & System Audio Recording. Relaunch the browser if asked, then choose a source.'
          : 'Capture cancelled or blocked. Check the browser’s site permissions and system access, then choose a source again.'
      case 'NotFoundError':
        return 'No source found. Connect a device or choose another source.'
      case 'NotReadableError':
        return 'That source is unavailable. Check your system permissions and close any other app using it.'
      case 'OverconstrainedError':
        return 'That device is unavailable. Choose the default input and try again.'
      case 'InvalidStateError':
        return 'Return to this window and start the capture again.'
      case 'NotSupportedError':
        return 'This browser can’t record that source. Try a different source or import a file.'
    }
  }
  return (
    (error instanceof Error ? error.message : String(error ?? '')) ||
    'Couldn’t start a capture. Try another source.'
  )
}

function stop(stream: MediaStream) {
  stream.getTracks().forEach(track => track.stop())
}

// Every acquired source (including permission prompts that finish after a cancellation)
// belongs to exactly one scope, torn down on success, error or unmount.
export class Session {
  readonly controller = new AbortController()
  readonly signal = this.controller.signal
  private cleanups: (() => void)[] = []
  add(cleanup: () => void) {
    if (this.signal.aborted) cleanup()
    else this.cleanups.push(cleanup)
  }
  release = () => {
    this.controller.abort()
    for (const cleanup of this.cleanups.splice(0).reverse()) {
      try {
        cleanup()
      } catch {
        /* Continue tearing down the remaining devices. */
      }
    }
  }
  async stream(result: Promise<MediaStream>) {
    const stream = await result
    this.add(() => stop(stream))
    this.signal.throwIfAborted()
    return stream
  }
  async player(stream: MediaStream) {
    this.signal.throwIfAborted()
    const video = document.createElement('video')
    video.playsInline = true
    video.muted = true
    video.srcObject = stream
    this.add(() => {
      video.pause()
      video.srcObject = null
    })
    await video.play()
    this.signal.throwIfAborted()
    if (!video.videoWidth || !video.videoHeight || !stream.active) {
      throw new Error('No video frame received. Select a different source.')
    }
    return video
  }
}

export function asPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(b => {
      if (b) resolve(b)
      else reject(new Error('This image is too large to copy. Try a smaller region.'))
    }, 'image/png'),
  )
}

export function freeze(video: HTMLVideoElement) {
  const canvas = document.createElement('canvas')
  canvas.width = video.videoWidth
  canvas.height = video.videoHeight
  const ctx = canvas.getContext('2d')
  if (!ctx || !canvas.width || !canvas.height) throw new Error('No frame received. Try a different source.')
  ctx.drawImage(video, 0, 0)
  return asPng(canvas).finally(() => {
    canvas.width = canvas.height = 0
  })
}

function cameraOptions(prefs: CaptureOptions, bubble = false): MediaTrackConstraints {
  const fps = prefs.fps || webMaxFps
  return {
    height: { ideal: bubble ? 360 : prefs.height },
    ...(prefs.mode === 'video' ? { frameRate: { ideal: bubble ? Math.min(fps, 30) : fps } } : {}),
    ...(prefs.cameraId ? { deviceId: { exact: prefs.cameraId } } : { facingMode: { ideal: prefs.facing } }),
  }
}

export interface WebSource {
  input: MediaStream
  player: HTMLVideoElement
  track: MediaStreamTrack
}

/** Must be started directly from the click handler for getDisplayMedia's user activation. */
export async function openWebSource(scope: Session, prefs: CaptureOptions): Promise<WebSource> {
  let input: MediaStream
  if (prefs.source === 'camera') {
    if (!supportsCamera())
      throw new Error('Camera access requires HTTPS or localhost. You can still import a file.')
    input = await scope.stream(
      navigator.mediaDevices.getUserMedia({ video: cameraOptions(prefs), audio: false }),
    )
  } else {
    if (!supportsDisplay())
      throw new Error(
        'Screen sharing is unavailable here. Use your device’s screen recorder, then import the file.',
      )
    const recording = prefs.mode === 'video'
    const systemAudio = recording && prefs.systemAudio
    const fps = prefs.fps || webMaxFps
    const options = {
      video: {
        displaySurface: prefs.source === 'window' ? 'window' : 'monitor',
        cursor: recording && prefs.cursor ? 'always' : 'never',
        ...(recording
          ? {
              frameRate: { ideal: fps, max: fps },
              ...(prefs.source === 'area' ? {} : { height: { ideal: prefs.height, max: prefs.height } }),
            }
          : {}),
      },
      audio: systemAudio,
      systemAudio: systemAudio ? 'include' : 'exclude',
      selfBrowserSurface: 'exclude',
      surfaceSwitching: prefs.source === 'area' ? 'exclude' : 'include',
    }
    input = await scope.stream(navigator.mediaDevices.getDisplayMedia(options))
  }
  const track = input.getVideoTracks()[0]
  if (!track || track.readyState === 'ended') throw cancelled()
  // Some webcams have a fixed mode. Keep that mode if the driver declines
  // a manual frame cap, instead of failing after the permission prompt.
  if (
    prefs.source === 'camera' &&
    prefs.mode === 'video' &&
    prefs.fps &&
    (track.getSettings?.().frameRate || 0) > prefs.fps
  ) {
    await track
      .applyConstraints?.({ frameRate: { max: prefs.fps }, height: { ideal: prefs.height } })
      .catch(() => undefined)
    scope.signal.throwIfAborted()
  }
  track.contentHint = prefs.source === 'camera' ? 'motion' : 'detail'
  return { input, player: await scope.player(input), track }
}

function even(n: number) {
  return Math.max(2, Math.floor(n / 2) * 2)
}
export function captureGeometry(width: number, height: number, region: Region | null, heightLimit: number) {
  // Match exactly the pixel edges shown in the selection overlay.
  const { x, y, width: w, height: h } = pixelBox(region ?? full, width, height)
  const scale = Math.min(1, heightLimit / h, 3840 / w)
  return { x, y, w, h, outWidth: even(w * scale), outHeight: even(h * scale) }
}

// Drive region capture from incoming frames so a background tab never
// depends on requestAnimationFrame. Rasterize just the selected pixels.
// VideoFrame.visibleRect metadata alone can leave the original pixels encoded.
type ProcessorConstructor = new (opts: { track: MediaStreamTrack; maxBufferSize: number }) => {
  readable: ReadableStream<VideoFrame>
}
type GeneratorConstructor = new (opts: {
  kind: 'video'
}) => MediaStreamTrack & { writable: WritableStream<VideoFrame> }

function croppedTrack(
  scope: Session,
  track: MediaStreamTrack,
  region: Region,
  height: number,
  fail: (reason: string) => void,
  suspended: () => boolean,
): MediaStreamTrack | undefined {
  const { MediaStreamTrackProcessor: Processor, MediaStreamTrackGenerator: Generator } =
    globalThis as unknown as {
      MediaStreamTrackProcessor?: ProcessorConstructor
      MediaStreamTrackGenerator?: GeneratorConstructor
    }
  if (!Processor || !Generator || typeof VideoFrame === 'undefined' || typeof OffscreenCanvas === 'undefined')
    return
  try {
    const buffer = new OffscreenCanvas(2, 2)
    const context = buffer.getContext('2d', { alpha: false })
    if (!context) return
    const source = new Processor({ track, maxBufferSize: 1 })
    const output = new Generator({ kind: 'video' })
    scope.add(() => output.stop())
    source.readable
      .pipeThrough(
        new TransformStream<VideoFrame, VideoFrame>({
          transform(frame, sink) {
            try {
              if (suspended()) return
              const { x, y, w, h, outWidth, outHeight } = captureGeometry(
                frame.displayWidth,
                frame.displayHeight,
                region,
                height,
              )
              if (buffer.width !== outWidth || buffer.height !== outHeight) {
                buffer.width = outWidth
                buffer.height = outHeight
              }
              context.drawImage(frame, x, y, w, h, 0, 0, outWidth, outHeight)
              sink.enqueue(new VideoFrame(buffer, { timestamp: frame.timestamp }))
            } finally {
              frame.close()
            }
          },
        }),
      )
      .pipeTo(output.writable, { signal: scope.signal })
      .catch(() => {
        if (!scope.signal.aborted && track.readyState === 'live')
          fail('The capture source changed size. Choose the area again.')
      })
    return output
  } catch {
    return
  }
}

function composite(
  scope: Session,
  screen: HTMLVideoElement,
  cam: HTMLVideoElement | undefined,
  region: Region | null,
  height: number,
  fps: number,
  suspended: () => boolean,
): MediaStreamTrack {
  const canvas = document.createElement('canvas')
  const crop = captureGeometry(screen.videoWidth, screen.videoHeight, region, height)
  canvas.width = crop.outWidth
  canvas.height = crop.outHeight
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx || !canvas.captureStream)
    throw new Error('This browser can’t record an area or camera overlay. Try a display without the camera.')
  const { width: w, height: h } = canvas
  const radius = Math.min(w, h) * 0.109
  const cx = w - radius * 1.25,
    cy = h - radius * 1.25
  let lastScreen = -1,
    lastCam = -1
  const draw = () => {
    if (suspended() || !screen.videoWidth || screen.readyState < 2) return
    // On static screens the timer may tick much faster than the source.
    // Skip a redraw only when both inputs expose usable frame counters.
    const screenFrame = screen.getVideoPlaybackQuality?.().totalVideoFrames
    const camFrame = cam?.getVideoPlaybackQuality?.().totalVideoFrames
    if (screenFrame && screenFrame === lastScreen && (!cam || (camFrame && camFrame === lastCam))) return
    lastScreen = screenFrame || 0
    lastCam = camFrame || 0
    const r = captureGeometry(screen.videoWidth, screen.videoHeight, region, height)
    ctx.drawImage(screen, r.x, r.y, r.w, r.h, 0, 0, w, h)
    if (cam && cam.readyState >= 2 && cam.videoWidth > 0) {
      const size = Math.min(cam.videoWidth, cam.videoHeight)
      ctx.save()
      ctx.beginPath()
      ctx.arc(cx, cy, radius, 0, Math.PI * 2)
      ctx.lineWidth = Math.max(2, radius * 0.055)
      ctx.strokeStyle = '#fff'
      ctx.stroke()
      ctx.clip()
      ctx.drawImage(
        cam,
        (cam.videoWidth - size) * 0.5,
        (cam.videoHeight - size) * 0.5,
        size,
        size,
        cx - radius,
        cy - radius,
        radius * 2,
        radius * 2,
      )
      ctx.restore()
    }
  }
  draw()
  const capture = canvas.captureStream(fps)
  // Work is limited to the requested FPS. A timer lets a speaking camera
  // advance even if the screen is static and frame callbacks stop arriving.
  const tick = window.setInterval(draw, 1000 / fps)
  scope.add(() => {
    clearInterval(tick)
    stop(capture)
    canvas.width = canvas.height = 0
  })
  return capture.getVideoTracks()[0]
}

async function mixAudio(scope: Session, tracks: MediaStreamTrack[]) {
  if (tracks.length < 2) return tracks[0]
  const context = new AudioContext()
  scope.add(() => {
    void context.close().catch(() => undefined)
  })
  const out = context.createMediaStreamDestination()
  const compressor = context.createDynamicsCompressor()
  compressor.threshold.value = -6
  compressor.connect(out)
  for (const track of tracks) {
    context.createMediaStreamSource(new MediaStream([track])).connect(compressor)
  }
  await context.resume()
  scope.signal.throwIfAborted()
  scope.add(() => stop(out.stream))
  return out.stream.getAudioTracks()[0]
}

function newRecorder(stream: MediaStream, budget: ReturnType<typeof recordingBudget>) {
  const hasAudio = stream.getAudioTracks().length > 0
  // A maximized window or rotated device can change dimensions mid-take.
  // AVC3 can carry updated H.264 parameter sets in-band when supported.
  const aac = hasAudio ? ',mp4a.40.2' : ''
  const options = [
    'video/mp4;codecs=avc3.42003E' + aac,
    'video/mp4;codecs=avc1.42003E' + aac,
    hasAudio ? 'video/webm;codecs=vp8,opus' : 'video/webm;codecs=vp8',
    'video/mp4',
    'video/webm',
  ]
  const bits = {
    videoBitsPerSecond: budget.video,
    ...(hasAudio ? { audioBitsPerSecond: budget.audio } : {}),
  }
  for (const mimeType of options) {
    if (!MediaRecorder.isTypeSupported?.(mimeType)) continue
    try {
      return new MediaRecorder(stream, { mimeType, ...bits })
    } catch {
      /* Try the user's next supported container. */
    }
  }
  return new MediaRecorder(stream, bits)
}

export async function recordWeb(
  scope: Session,
  source: WebSource,
  prefs: CaptureOptions,
  region: Region | null,
  maxBytes: number,
  onStop: (reason?: string) => void,
  onWarning: (message: string) => void,
): Promise<VideoControls> {
  if (!canRecord()) throw new Error('Use your device’s recorder and import the finished video here.')
  const wantBubble = prefs.bubble && prefs.source !== 'camera'
  let extra: MediaStream | undefined
  if (prefs.mic || wantBubble) {
    extra = await scope.stream(
      navigator.mediaDevices.getUserMedia({
        audio: prefs.mic
          ? { echoCancellation: true, deviceId: prefs.micId ? { exact: prefs.micId } : undefined }
          : false,
        video: wantBubble ? cameraOptions(prefs, true) : false,
      }),
    )
  }
  for (const track of extra?.getTracks() ?? []) {
    track.addEventListener(
      'ended',
      () =>
        onWarning(
          track.kind === 'audio'
            ? 'Microphone disconnected. Recording continues without it.'
            : 'Camera disconnected. Recording continues without it.',
        ),
      { once: true, signal: scope.signal },
    )
  }
  const cam = wantBubble && extra ? await scope.player(extra) : undefined
  const audio = await mixAudio(scope, [...source.input.getAudioTracks(), ...(extra?.getAudioTracks() ?? [])])
  scope.signal.throwIfAborted()
  if (prefs.source !== 'camera' && prefs.systemAudio && !source.input.getAudioTracks().length) {
    onWarning('This source didn’t share system audio.')
  }
  if (source.track.readyState === 'ended') throw cancelled()
  const sourceRate = source.track.getSettings?.().frameRate
  const cameraRate = extra?.getVideoTracks()[0]?.getSettings?.().frameRate
  const measured = sourceRate && sourceRate > 0 ? sourceRate : prefs.fps || 60
  const fps = Math.max(1, Math.min(prefs.fps || webMaxFps, Math.max(measured, cameraRate || 0)))
  const { outWidth, outHeight } = captureGeometry(
    source.player.videoWidth,
    source.player.videoHeight,
    region,
    prefs.height,
  )
  let bytes = 0,
    stopped = false,
    pausedAt = 0,
    pausedMs = 0,
    stopAt = 0
  const suspended = () => stopped || pausedAt !== 0
  const directCrop =
    region && !cam ? croppedTrack(scope, source.track, region, prefs.height, onStop, suspended) : undefined
  const needsCanvas = Boolean(cam || (region && !directCrop))
  const video = needsCanvas
    ? composite(scope, source.player, cam, region, prefs.height, fps, suspended)
    : (directCrop ?? source.track)
  // Only canvas compositing needs the offscreen HTMLVideoElement from setup.
  // Stop drawing that duplicate copy while the visible preview plays.
  if (!needsCanvas) source.player.pause()
  const recording = new MediaStream(audio ? [video, audio] : [video])
  const recorder = newRecorder(recording, recordingBudget(outWidth, outHeight, fps, prefs.quality))
  const chunks: Blob[] = []
  let resolveStop: () => void
  const finished = new Promise<void>(resolve => {
    resolveStop = resolve
  })
  recorder.ondataavailable = event => {
    if (!event.data.size) return
    chunks.push(event.data)
    bytes += event.data.size
    if (!stopped && bytes + event.data.size * 1.5 >= maxBytes)
      onStop('Recording stopped near the upload size limit.')
  }
  recorder.onstop = () => {
    resolveStop()
    if (!stopped) onStop()
  }
  recorder.onerror = () => onStop('Recording interrupted. Any complete frames have been kept.')
  recorder.start(1000)
  const start = performance.now()
  scope.add(() => {
    stopped = true
    if (recorder.state !== 'inactive') recorder.stop()
  })
  return {
    preview: recording,
    async pause(paused) {
      if (paused && recorder.state === 'recording') {
        recorder.pause()
        pausedAt = performance.now()
      } else if (!paused && recorder.state === 'paused') {
        recorder.resume()
        pausedMs += performance.now() - pausedAt
        pausedAt = 0
      }
    },
    async stop(discard) {
      if (!stopped) {
        stopped = true
        stopAt = pausedAt || performance.now()
        if (recorder.state !== 'inactive') recorder.stop()
      }
      if (discard) {
        recorder.ondataavailable = null
        chunks.length = 0
        return
      }
      // An interrupted device can leave some webviews without a stop event.
      // Bound the wait so the recorder can always recover and free its tracks.
      let timer = 0
      try {
        await Promise.race([
          finished,
          new Promise<never>((_, reject) => {
            timer = window.setTimeout(
              () => reject(new Error('Recording could not be finalized. Check the source and try again.')),
              15000,
            )
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
      if (!bytes) throw new Error('No frames recorded. Try recording for at least one second.')
      const blob = new Blob(chunks, { type: chunks[0]?.type || recorder.mimeType || 'video/webm' })
      return { source: blob, duration: Math.max(0.01, (stopAt - start - pausedMs) / 1000) }
    },
  }
}
