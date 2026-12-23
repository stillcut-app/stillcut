import { abortIfNeeded, loadMedia, waitFor } from './media'
import { clipDuration, duration, type Media, type Project, type ExportOptions } from './model'
import type { Renderer } from './renderer'
import { decoder } from './decoder'
import { encoderRates } from './encoding'

type VideoWithTracks = HTMLVideoElement & { audioTracks?: ArrayLike<{ enabled: boolean }> }

/** Some WebViews block AudioContext unless audio playback was explicitly
 * allowed. A silent recording should export without requiring that grant. */
async function hasAudio(video: VideoWithTracks, media: Media, signal?: AbortSignal) {
  if (video.audioTracks) return video.audioTracks.length > 0
  const input = decoder(media.input)
  const stop = () => input.dispose()
  signal?.addEventListener('abort', stop, { once: true })
  try {
    abortIfNeeded(signal)
    return (await input.getAudioTracks()).length > 0
  } catch {
    // Platform decoders sometimes support more containers than our demuxer.
    // Preserve sound by default when we cannot examine the tracks.
    abortIfNeeded(signal)
    return true
  } finally {
    signal?.removeEventListener('abort', stop)
    input.dispose()
  }
}

function tick(signal?: AbortSignal) {
  return new Promise<number>((resolve, reject) => {
    abortIfNeeded(signal)
    const cleanup = () => {
      signal?.removeEventListener('abort', cancel)
      document.removeEventListener('visibilitychange', visibility)
    }
    const cancel = () => {
      cleanup()
      cancelAnimationFrame(id)
      reject(signal?.reason)
    }
    const visibility = () => {
      if (!document.hidden) return
      cleanup()
      cancelAnimationFrame(id)
      reject(new Error('Keep the editor visible during real-time export.'))
    }
    const id = requestAnimationFrame(now => {
      cleanup()
      resolve(now)
    })
    signal?.addEventListener('abort', cancel, { once: true })
    document.addEventListener('visibilitychange', visibility)
    visibility()
  })
}

function startPlayback(video: HTMLVideoElement, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    abortIfNeeded(signal)
    const done = (error?: unknown) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      if (error) reject(error)
      else resolve()
    }
    const cancel = () => done(signal?.reason)
    const timer = setTimeout(
      () => done(new Error('Playback took too long to start. Try another export format.')),
      15_000,
    )
    signal?.addEventListener('abort', cancel, { once: true })
    video.play().then(() => done(), done)
  })
}

/** Compatibility path for devices without the requested WebCodecs encoder.
 * Capture the very same compositor and route local audio to the muxer only. */
export async function record(
  canvas: HTMLCanvasElement,
  renderer: Renderer,
  media: Media,
  project: Project,
  options: ExportOptions,
  unsupported: Error,
) {
  const { signal, fps = 30 } = options
  const mimeType = options.format === 'mp4' ? 'video/mp4' : 'video/webm'
  if (
    typeof MediaRecorder === 'undefined' ||
    !MediaRecorder.isTypeSupported(mimeType) ||
    typeof canvas.captureStream !== 'function'
  )
    throw unsupported
  const seconds = duration(project)
  const copy = media.video ? await loadMedia(media.input, true, signal) : undefined
  const video = copy?.element as VideoWithTracks | undefined
  const sound = video && project.clips.some(c => !c.muted && c.volume > 0)
  const chunks: Blob[] = []
  let stream: MediaStream | undefined
  let audio: AudioContext | undefined
  let gain: GainNode | undefined
  let recording: MediaRecorder | undefined
  let failed: Error | undefined
  try {
    stream = canvas.captureStream(fps)
    if (video && sound && (await hasAudio(video, media, signal))) {
      audio = new AudioContext()
      await Promise.race([audio.resume(), new Promise(resolve => setTimeout(resolve, 1200))])
      if (audio.state !== 'running')
        throw new Error('Allow sound in this browser to export audio, or mute the clip.')
      const node = audio.createMediaElementSource(video)
      const destination = audio.createMediaStreamDestination()
      gain = audio.createGain()
      gain.gain.value = 0
      node.connect(gain).connect(destination)
      destination.stream.getAudioTracks().forEach(track => stream!.addTrack(track))
      const tracks = video.audioTracks
      if (tracks) for (const track of Array.from(tracks)) track.enabled = true
      video.muted = false
    }
    const rates = encoderRates(canvas, fps, options.compression)
    const recorder = (recording = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: rates.video,
      ...(audio ? { audioBitsPerSecond: rates.audio } : {}),
    }))
    recorder.ondataavailable = ({ data }) => {
      if (data.size > 0) chunks.push(data)
    }
    recorder.onerror = () => {
      failed = new Error('The system video recorder could not finish this export.')
    }
    let elapsed = 0
    for (const [index, clip] of project.clips.entries()) {
      abortIfNeeded(signal)
      const length = clipDuration(clip)
      if (video) {
        video.playbackRate = clip.speed
        video.preservesPitch = false
        if (Math.abs(video.currentTime - clip.start) > 0.001) {
          const seeked = waitFor(video, 'seeked', signal)
          video.currentTime = clip.start
          await seeked
        }
      }
      renderer.draw(media, video ?? media.element, project, elapsed)
      // Initial playback can wait for a decoder or the OS media session.
      // Start the recorder only once the source clock is actually running.
      if (video) await startPlayback(video, signal)
      abortIfNeeded(signal)
      if (audio && gain) {
        const offset = video ? Math.max(0, (video.currentTime - clip.start) / clip.speed) : 0
        gain.gain.cancelScheduledValues(audio.currentTime)
        gain.gain.setValueAtTime(clip.muted ? 0 : clip.volume, audio.currentTime)
        gain.gain.setValueAtTime(0, audio.currentTime + Math.max(0, length - offset))
      }
      if (recorder.state === 'paused') recorder.resume()
      else recorder.start(1000)
      const start = performance.now()
      let lastDraw = -1
      while (true) {
        const now = await tick(signal)
        if (failed) throw failed
        const local = video ? (video.currentTime - clip.start) / clip.speed : (now - start) / 1000
        if (local >= length || video?.ended) break
        if ((now - start) / 1000 - local > 2)
          throw new Error('The clip stalled. Keep this window visible and try again.')
        if (local - lastDraw >= 0.9 / fps) {
          const time = elapsed + Math.max(0, local)
          renderer.draw(media, video ?? media.element, project, time)
          options.onProgress?.((0.98 * time) / seconds)
          lastDraw = local
        }
      }
      if (index + 1 < project.clips.length) recorder.pause()
      video?.pause()
      elapsed += length
    }
    const stopped = waitFor(recorder, 'stop', signal)
    recorder.stop()
    await stopped
    if (failed) throw failed
    if (!chunks.length) throw unsupported
    return new Blob(chunks, { type: mimeType })
  } finally {
    if (recording && recording.state !== 'inactive') recording.stop()
    stream?.getTracks().forEach(track => track.stop())
    copy?.dispose()
    await audio?.close().catch(() => {})
  }
}
