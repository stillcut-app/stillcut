import type { VideoSampleSink } from 'mediabunny'
import type { decoder } from '../../engine/decoder'
import { stillChanged } from '../../engine/geometry'
import { abortIfNeeded, loadMedia, waitFor } from '../../engine/media'
import { duration, frameTime, locate, type Media, type Project } from '../../engine/model'
import { Renderer } from '../../engine/renderer'
import { startGif } from './client'
import { gifTicks, type GifSettings } from './options'

function* timestamps(doc: Project, first: number, epoch: number, count: number, fps: number) {
  for (let i = 0; i < count; i++) yield Math.max(first, epoch + frameTime(locate(doc, i / fps)))
}

/** Reuse the same privacy masks, crop, annotations, captions and camera motion
 * as video export. No source pixels ever enter the palette or worker directly. */
export async function exportGif(
  media: Media,
  doc: Project,
  options: GifSettings,
  signal: AbortSignal,
  progress: (value: number) => void,
) {
  abortIfNeeded(signal)
  const { width, height, fps } = options
  const seconds = duration(doc)
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('Add a clip before exporting.')
  const count = Math.max(1, Math.ceil(seconds * fps - 1e-6))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('This device could not prepare the GIF. Try a smaller size.')
  const renderer = new Renderer(canvas, true)
  let stream: Awaited<ReturnType<typeof startGif>> | undefined
  let input: ReturnType<typeof decoder> | undefined
  let samples: ReturnType<VideoSampleSink['samplesAtTimestamps']> | undefined
  let fallback: Media | undefined
  const cancel = () => {
    input?.dispose()
    renderer.dispose()
  }
  signal.addEventListener('abort', cancel, { once: true })
  async function releaseDecoder() {
    input?.dispose()
    input = undefined
    await samples?.return().catch(() => {})
    samples = undefined
  }
  try {
    await renderer.prepare(doc)
    abortIfNeeded(signal)
    stream = await startGif(options, signal)
    if (media.video) {
      try {
        const { decoder } = await import('../../engine/decoder')
        abortIfNeeded(signal)
        input = decoder(media.input)
        const track = await input.getPrimaryVideoTrack()
        if (track && (await track.canDecode())) {
          const { VideoSampleSink } = await import('mediabunny')
          const first = await track.getFirstTimestamp()
          const epoch = Math.max(0, await input.getFirstTimestamp())
          samples = new VideoSampleSink(track).samplesAtTimestamps(timestamps(doc, first, epoch, count, fps))
        }
      } catch {
        abortIfNeeded(signal)
      }
      if (!samples) await releaseDecoder()
    }
    let lastTimestamp = -Infinity,
      held = 0,
      lastProgress = performance.now()
    for (let i = 0; i < count; i++) {
      abortIfNeeded(signal)
      const time = i / fps
      const ticks = gifTicks(i, count, seconds, fps)
      let redraw = stillChanged(doc, (i - 1) / fps, time)
      if (samples) {
        const decoded = await samples.next().catch(() => undefined)
        const frame = decoded?.value
        if (frame) {
          try {
            abortIfNeeded(signal)
            redraw ||= frame.timestamp !== lastTimestamp
            if (redraw) renderer.draw(media, frame, doc, time)
            lastTimestamp = frame.timestamp
          } finally {
            frame.close()
          }
        } else {
          abortIfNeeded(signal)
          await releaseDecoder()
        }
      }
      if (media.video && !samples) {
        // A separate muted element keeps unsupported WebCodecs sources usable
        // without moving the editor playhead or starting real-time playback.
        fallback ??= await loadMedia(media.input, true, signal)
        const video = fallback.element as HTMLVideoElement
        const target = frameTime(locate(doc, time))
        if (Math.abs(video.currentTime - target) > 1e-6) {
          const ready = waitFor(video, 'seeked', signal)
          video.currentTime = target
          await ready
        }
        abortIfNeeded(signal)
        if (video.readyState < 2) throw new Error('Could not decode this video frame. Try trimming the clip.')
        renderer.draw(media, video, doc, time)
        redraw = true
      } else if (!media.video && redraw) renderer.draw(media, media.element, doc, time)
      if (redraw) {
        if (held) await stream.frame(held)
        held = 0
        const pixels = ctx.getImageData(0, 0, width, height).data.buffer
        await stream.frame(ticks, pixels)
      } else {
        held += ticks
        if (held >= 60000) {
          await stream.frame(held)
          held = 0
        }
      }
      if (performance.now() - lastProgress > 65) {
        progress((0.99 * (i + 1)) / count)
        await new Promise(resolve => setTimeout(resolve, 0))
        lastProgress = performance.now()
      }
    }
    abortIfNeeded(signal)
    if (held) await stream.frame(held)
    const blob = await stream.finish()
    abortIfNeeded(signal)
    progress(1)
    return blob
  } finally {
    signal.removeEventListener('abort', cancel)
    stream?.dispose()
    renderer.dispose()
    fallback?.dispose()
    canvas.width = canvas.height = 0
    await releaseDecoder()
  }
}
