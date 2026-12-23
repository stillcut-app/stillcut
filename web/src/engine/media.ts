import { releaseAudio } from './levels'
import type { Media } from './model'
import { videoFrameReady } from './video-ready'

export function abortError() {
  return new DOMException('The operation was canceled.', 'AbortError')
}

export function abortIfNeeded(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? abortError()
}

export function waitFor(target: EventTarget, name: string, signal?: AbortSignal, timeout = 20_000) {
  return new Promise<void>((resolve, reject) => {
    abortIfNeeded(signal)
    const timer = setTimeout(
      () => done(new Error('The media took too long to load. Try a local file.')),
      timeout,
    )
    const done = (error?: Error) => {
      clearTimeout(timer)
      target.removeEventListener(name, success)
      target.removeEventListener('error', fail)
      signal?.removeEventListener('abort', canceled)
      if (error) reject(error)
      else resolve()
    }
    const success = () => done()
    const fail = () => done(new Error('This device could not read the file. Try a PNG, JPEG, MP4 or WebM.'))
    const canceled = () => done(abortError())
    target.addEventListener(name, success)
    target.addEventListener('error', fail)
    signal?.addEventListener('abort', canceled, { once: true })
  })
}

export async function loadImage(url: string, signal?: AbortSignal) {
  const image = new Image()
  image.crossOrigin = 'anonymous'
  image.decoding = 'async'
  const loaded = waitFor(image, 'load', signal)
  image.src = url
  try {
    await loaded
    return image
  } catch (error) {
    image.removeAttribute('src')
    throw error
  }
}

/** A MediaRecorder WebM may have no duration field. Ask the demuxer rather
 * than making the primary HTMLVideoElement seek past the last frame. */
async function missingDuration(input: Blob | string, video: HTMLVideoElement, signal?: AbortSignal) {
  try {
    const { decoder } = await import('./decoder')
    const media = decoder(input)
    const cancel = () => media.dispose()
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      abortIfNeeded(signal)
      return await media.computeDuration()
    } finally {
      signal?.removeEventListener('abort', cancel)
      media.dispose()
    }
  } catch {
    abortIfNeeded(signal)
    const ready = waitFor(video, 'seeked', signal)
    video.currentTime = 1e8
    await ready
    const value = Number.isFinite(video.duration) ? video.duration : video.currentTime
    const rewind = waitFor(video, 'seeked', signal)
    video.currentTime = 0
    await rewind
    return value
  }
}

export async function loadMedia(input: Blob | string, video?: boolean, signal?: AbortSignal): Promise<Media> {
  abortIfNeeded(signal)
  const url = typeof input === 'string' ? input : URL.createObjectURL(input)
  const isVideo =
    video ??
    (typeof input === 'string'
      ? /\.(webm|mov|mp4|m4v|mkv)([?#]|$)/i.test(input)
      : input.type.startsWith('video/') ||
        (input instanceof File && /\.(webm|mov|mp4|m4v|mkv)$/i.test(input.name)))
  let element: Media['element'] | undefined
  function dispose() {
    if (element instanceof HTMLVideoElement) releaseAudio(element)
    element?.removeAttribute('src')
    if (element instanceof HTMLVideoElement) element.load()
    element = undefined
    if (typeof input !== 'string') URL.revokeObjectURL(url)
  }
  try {
    if (!isVideo) {
      element = await loadImage(url, signal)
      return {
        video: false,
        input,
        element,
        width: element.naturalWidth,
        height: element.naturalHeight,
        duration: 0,
        dispose,
      }
    }
    const clip = document.createElement('video')
    element = clip
    clip.crossOrigin = 'anonymous'
    clip.playsInline = true
    clip.preload = 'auto'
    clip.muted = true
    const loaded = waitFor(clip, 'loadeddata', signal, 30_000)
    clip.src = url
    clip.load()
    await loaded
    await videoFrameReady(clip, signal)
    const duration =
      Number.isFinite(clip.duration) && clip.duration > 0
        ? clip.duration
        : await missingDuration(input, clip, signal)
    if (!Number.isFinite(duration) || duration <= 0 || !clip.videoWidth || !clip.videoHeight) {
      throw new Error('The recording has no playable video frames.')
    }
    return {
      video: true,
      input,
      element: clip,
      width: clip.videoWidth,
      height: clip.videoHeight,
      duration,
      dispose,
    }
  } catch (error) {
    dispose()
    throw error
  }
}
