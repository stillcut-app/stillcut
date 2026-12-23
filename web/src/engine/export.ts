import { clamp, outputSize } from './geometry'
import { abortIfNeeded, loadMedia, waitFor } from './media'
import { duration, frameTime, locate, type Media, type Project, type ExportOptions } from './model'
import { Renderer } from './renderer'

export async function canvasBlob(
  canvas: HTMLCanvasElement,
  mime: string,
  quality = 0.94,
  signal?: AbortSignal,
) {
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mime, quality))
  abortIfNeeded(signal)
  if (blob?.size && blob.type === mime) return blob
  if (mime === 'image/webp') {
    // On an unsupported format the canvas API normally returns a PNG.
    // Keep the requested file type and alpha channel on these platforms.
    const { webpSession } = await import('./webp')
    const writer = webpSession(canvas, clamp(quality, 0, 1), signal)
    try {
      return new Blob([await writer.encode()], { type: mime })
    } finally {
      writer.dispose()
    }
  }
  if (!blob?.size) throw new Error('The image couldn’t be exported. Try a smaller size.')
  throw new Error('This image format is not supported here. Try PNG.')
}

async function still(
  canvas: HTMLCanvasElement,
  renderer: Renderer,
  media: Media,
  project: Project,
  options: ExportOptions,
) {
  const time = clamp(options.time ?? 0, 0, duration(project))
  const copy = media.video ? await loadMedia(media.input, true, options.signal) : undefined
  try {
    const element = copy?.element ?? media.element
    if (element instanceof HTMLVideoElement) {
      const target = frameTime(locate(project, time))
      if (target > 0) {
        const ready = waitFor(element, 'seeked', options.signal)
        element.currentTime = target
        await ready
      }
    }
    abortIfNeeded(options.signal)
    renderer.draw(media, element, project, time)
    return await canvasBlob(canvas, 'image/' + options.format, options.quality, options.signal)
  } finally {
    copy?.dispose()
  }
}

// Inspect the container headers only. A real-time recorder can advertise
// support for a container but omit audio when its audio codec is unavailable.
async function audioTracks(source: Blob | string, signal?: AbortSignal) {
  const { decoder } = await import('./decoder')
  abortIfNeeded(signal)
  const input = decoder(source)
  const cancel = () => input.dispose()
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    return (await input.getAudioTracks()).length
  } finally {
    signal?.removeEventListener('abort', cancel)
    input.dispose()
  }
}

function unsupportedFormat(error: unknown): error is DOMException {
  return error instanceof DOMException && ['NotSupportedError', 'EncodingError'].includes(error.name)
}

async function movie(
  canvas: HTMLCanvasElement,
  renderer: Renderer,
  media: Media,
  project: Project,
  options: ExportOptions,
) {
  const { encode, UnsupportedEncoder } = await import('./motion')
  const { signal, forShare } = options
  // The server or desktop FFmpeg prepares MP4 from either transport. Exhaust
  // offline options before asking the user to wait through real-time playback.
  const canTranscode = forShare || (options.forNativeMP4 && options.format === 'mp4')
  const variants: ExportOptions[] = canTranscode
    ? [
        { ...options, format: 'mp4' },
        { ...options, format: 'webm' },
      ]
    : [options]
  const fallback: { settings: ExportOptions; unavailable: Error }[] = []
  for (const settings of variants) {
    abortIfNeeded(signal)
    try {
      return await encode(canvas, renderer, media, project, settings)
    } catch (error) {
      abortIfNeeded(signal)
      if (!(error instanceof UnsupportedEncoder) && !unsupportedFormat(error)) throw error
      fallback.push({ settings, unavailable: error })
    }
  }
  if ((options.fps ?? 30) > 60)
    throw new Error(
      'High frame rates require a compatible video encoder. Try 60 fps or a smaller resolution.',
    )
  // WebM also has a deterministic offline path without VideoEncoder or
  // captureStream. Only a transcoder may receive a different container.
  const webm = fallback.find(item => item.settings.format === 'webm')
  if (webm) {
    try {
      return await encode(canvas, renderer, media, project, webm.settings, true)
    } catch (error) {
      abortIfNeeded(signal)
      if (!(error instanceof UnsupportedEncoder) && !unsupportedFormat(error)) throw error
      webm.unavailable = error
    }
  }
  const { record } = await import('./realtime')
  abortIfNeeded(signal)
  const audible = media.video && project.clips.some(c => !c.muted && c.volume > 0)
  const tracks = audible ? await audioTracks(media.input, signal) : 0
  const element = media.element as HTMLVideoElement & { audioTracks?: ArrayLike<unknown> }
  if (tracks > 1 && (element.audioTracks?.length ?? 0) < tracks)
    throw new Error('This browser can’t record every audio track. Choose WebM or try another device.')
  let droppedAudio = false
  for (const { settings, unavailable } of fallback) {
    abortIfNeeded(signal)
    try {
      const result = await record(canvas, renderer, media, project, settings, unavailable)
      if (tracks && !(await audioTracks(result, signal))) {
        droppedAudio = true
        continue
      }
      return result
    } catch (error) {
      abortIfNeeded(signal)
      if (error !== unavailable && !unsupportedFormat(error)) throw error
    }
  }
  if (!canTranscode) {
    if (droppedAudio) throw new Error('The system recorder omitted sound. Choose WebM to keep your audio.')
    throw fallback[0].unavailable
  }
  throw new Error(
    tracks
      ? 'This browser can’t export the edit with sound. Try a smaller resolution or the desktop app.'
      : 'This browser can’t export this video. Try a smaller resolution or the desktop app.',
  )
}

export async function exportMedia(media: Media, project: Project, options: ExportOptions) {
  abortIfNeeded(options.signal)
  if (!project.clips.length || !Number.isFinite(duration(project)) || duration(project) <= 0) {
    throw new Error('Add a clip before exporting.')
  }
  const motion = options.format === 'mp4' || options.format === 'webm'
  const canvas = document.createElement('canvas')
  const size = outputSize(media, project, options)
  canvas.width = size.width
  canvas.height = size.height
  const renderer = new Renderer(canvas, motion || options.format === 'jpeg')
  const abort = () => renderer.dispose()
  options.signal?.addEventListener('abort', abort, { once: true })
  try {
    options.onProgress?.(0)
    await renderer.prepare(project)
    abortIfNeeded(options.signal)
    const result = motion
      ? await movie(canvas, renderer, media, project, options)
      : await still(canvas, renderer, media, project, options)
    abortIfNeeded(options.signal)
    options.onProgress?.(1)
    return result
  } catch (error) {
    abortIfNeeded(options.signal)
    throw error
  } finally {
    options.signal?.removeEventListener('abort', abort)
    renderer.dispose()
    canvas.width = canvas.height = 0
  }
}
