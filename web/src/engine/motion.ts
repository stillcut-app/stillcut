import {
  AudioSampleSource,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  VideoSampleSink,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
  type AudioCodec,
  type InputAudioTrack,
  type VideoCodec,
} from 'mediabunny'
import { stillChanged } from './geometry'
import { soundtrack } from './audio'
import { decoder } from './decoder'
import { encoderRates } from './encoding'
import { abortIfNeeded, loadMedia, waitFor } from './media'
import { duration, frameTime, locate, type ExportOptions, type Media, type Project, type Size } from './model'
import type { opusWriter } from './weak-audio'
import type { Renderer } from './renderer'
import { Spool, PAGE } from './spool'

export class UnsupportedEncoder extends Error {}

export type SourceInfo = {
  fps?: number
  videoDecodable: boolean
  audioDecodable: boolean
  hasAudio: boolean
}

/** Sample a bounded prefix of packet timestamps, without decoding frames. */
export async function inspectSource(media: Media, signal: AbortSignal): Promise<SourceInfo> {
  abortIfNeeded(signal)
  if (!media.video) return { videoDecodable: true, audioDecodable: true, hasAudio: false }
  const input = decoder(media.input)
  const stop = () => input.dispose()
  signal.addEventListener('abort', stop, { once: true })
  try {
    const track = await input.getPrimaryVideoTrack()
    const metrics = await track?.computeFrameRateMetrics({ targetPacketCount: 96 })
    const rate =
      metrics && metrics.probedPacketCount > 1
        ? metrics.frameRateIsConstant
          ? metrics.bestGuessFrameRate
          : metrics.medianFrameRate
        : 0
    const fps = Number.isFinite(rate) && rate >= 1 ? rate : undefined
    const tracks = await input.getAudioTracks()
    let audioDecodable = tracks.length <= 8
    for (const t of tracks.slice(0, 8)) {
      abortIfNeeded(signal)
      if (!(await t.canDecode())) {
        audioDecodable = false
        break
      }
    }
    return {
      fps,
      videoDecodable: !!track && (await track.canDecode()),
      audioDecodable,
      hasAudio: !!tracks.length,
    }
  } finally {
    signal.removeEventListener('abort', stop)
    input.dispose()
  }
}

function* timestamps(project: Project, first: number, epoch: number, count: number, fps: number) {
  for (let frame = 0; frame < count; frame++) {
    yield Math.max(first, epoch + frameTime(locate(project, frame / fps)))
  }
}

function supportsAudio(codec: AudioCodec, bitrate: number) {
  return canEncodeAudio(codec, { sampleRate: 48000, numberOfChannels: 2, bitrate })
}

async function pickCodec(mp4: boolean, width: number, height: number, frameRate: number, bitrate: number) {
  const candidates: VideoCodec[] = mp4 ? ['avc'] : ['vp9', 'vp8']
  for (const codec of candidates) {
    if (await canEncodeVideo(codec, { width, height, frameRate, bitrate })) return codec
  }
  throw new UnsupportedEncoder(
    'This device can’t encode that video format. Try ' + (mp4 ? 'WebM' : 'MP4') + ' or a smaller resolution.',
  )
}

// A real-time canvas recorder cannot promise more than the display refresh
// rate. Offer high rates only when the complete offline path is available.
export async function fastRates(
  info: SourceInfo,
  size: Size,
  audioEnabled: boolean,
  options: ExportOptions,
): Promise<number[]> {
  const sound = info.hasAudio && audioEnabled
  if (!info.videoDecodable || (sound && !info.audioDecodable)) return []
  const rates = new Set([120, 90])
  if (info.fps && info.fps > 60 && info.fps <= 120) rates.add(info.fps)
  const supported: number[] = []
  for (const fps of rates) {
    const { video, audio } = encoderRates(size, fps, options.compression)
    for (const mp4 of options.forShare ? [true, false] : [options.format === 'mp4']) {
      abortIfNeeded(options.signal)
      if (sound && !(await supportsAudio(mp4 ? 'aac' : 'opus', audio))) continue
      try {
        await pickCodec(mp4, size.width, size.height, fps, video)
        supported.push(fps)
        break
      } catch (e) {
        if (!(e instanceof UnsupportedEncoder)) throw e
      }
    }
  }
  return supported
}

/** Encode the edited timeline offline, respecting the encoder's backpressure.
 * Video frames are decoded on demand, painted once and released immediately.
 * Alternate sound blocks with video to keep interleaving memory bounded. */
export async function encode(
  canvas: HTMLCanvasElement,
  renderer: Renderer,
  media: Media,
  project: Project,
  options: ExportOptions,
  software = false,
) {
  const { signal, onProgress, fps = 30 } = options
  const { width, height } = canvas
  const seconds = duration(project)
  const frameCount = Math.max(1, Math.ceil(seconds * fps - 1e-6))
  const mp4 = options.format === 'mp4'
  const { video: bitrate, audio: audioBitrate } = encoderRates(canvas, fps, options.compression)
  if (software && (mp4 || fps > 60)) throw new UnsupportedEncoder('Choose WebM at 60 fps or below.')
  const codec = software ? undefined : await pickCodec(mp4, width, height, fps, bitrate)
  const audioCodec: AudioCodec = mp4 ? 'aac' : 'opus'
  const data = new Spool()
  const output = new Output({
    format: mp4 ? new Mp4OutputFormat({ fastStart: false }) : new WebMOutputFormat(),
    target: new StreamTarget(new WritableStream({ write: data.write }), { chunked: true, chunkSize: PAGE }),
  })
  const frames = codec ? new CanvasSource(canvas, { codec, bitrate, keyFrameInterval: 2 }) : undefined
  const keyframes = frames ? undefined : (await import('./vp8')).vp8Writer(canvas, options)
  const picture = frames ?? keyframes!.source
  output.addVideoTrack(picture, { frameRate: fps })

  const input = media.video ? decoder(media.input) : null
  let video: ReturnType<VideoSampleSink['samplesAtTimestamps']> | undefined
  let playback: Media | undefined
  let audio: ReturnType<typeof soundtrack> | undefined
  let encoder: AudioSampleSource | Awaited<ReturnType<typeof opusWriter>> | undefined
  let tracks: InputAudioTrack[] = []
  let audioEnd = 0
  let audioFinished = false
  let epoch = 0
  const cancel = () => {
    input?.dispose()
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    abortIfNeeded(signal)
    if (input) {
      const track = await input.getPrimaryVideoTrack()
      if (!track) throw new UnsupportedEncoder('No video track was found.')
      epoch = Math.max(0, await input.getFirstTimestamp())
      if (await track.canDecode()) {
        const first = await track.getFirstTimestamp()
        const sink = new VideoSampleSink(track)
        video = sink.samplesAtTimestamps(timestamps(project, first, epoch, frameCount, fps))
      } else if (fps > 60) throw new UnsupportedEncoder('This decoder supports up to 60 fps.')
      if (project.clips.some(c => !c.muted && c.volume > 0)) tracks = await input.getAudioTracks()
      if (tracks.length) {
        if (tracks.length > 8) throw new Error('Try a source with eight audio tracks or fewer.')
        const nativeAudio = await supportsAudio(audioCodec, audioBitrate)
        if (!nativeAudio && (mp4 || fps > 60))
          throw new UnsupportedEncoder('Choose WebM at 60 fps or below to keep the sound on this device.')
        const compatibility = new Set<InputAudioTrack>()
        for (const audioTrack of tracks) {
          if (await audioTrack.canDecode()) continue
          const codec = await audioTrack.getCodec()
          if (fps > 60 || (codec !== 'aac' && codec !== 'opus'))
            throw new UnsupportedEncoder('This audio codec can’t be decoded here.')
          compatibility.add(audioTrack)
        }
        if (nativeAudio) {
          encoder = new AudioSampleSource({ codec: audioCodec, bitrate: audioBitrate })
          output.addAudioTrack(encoder)
        } else {
          const opus = await (await import('./weak-audio')).opusWriter(audioBitrate, signal)
          encoder = opus
          output.addAudioTrack(opus.source)
        }
        audio = soundtrack(project, tracks, epoch, signal, compatibility)
      }
      // Seek a private muted element only when the platform player can
      // decode a recording and WebCodecs cannot. Leave the editor alone.
      if (!video) playback = await loadMedia(media.input, true, signal)
    }
    abortIfNeeded(signal)
    await output.start()
    let last = performance.now()
    let lastTimestamp = -Infinity
    for (let i = 0; i < frameCount; i++) {
      abortIfNeeded(signal)
      const t = i / fps
      let changed = true
      if (video) {
        const { value: frame } = await video.next()
        if (!frame) {
          throw new Error('A frame was missing from this recording. Shorten the clip or try another file.')
        }
        try {
          // Screen recorders can hold the same source frame for seconds.
          // Keep the output cadence but avoid repainting stationary content.
          changed = frame.timestamp !== lastTimestamp || stillChanged(project, (i - 1) / fps, t)
          if (changed) {
            renderer.draw(media, frame, project, t)
            lastTimestamp = frame.timestamp
          }
        } finally {
          frame.close()
        }
      } else if (playback) {
        const el = playback.element as HTMLVideoElement
        const target = frameTime(locate(project, t))
        if (Math.abs(el.currentTime - target) > 1e-6) {
          const ready = waitFor(el, 'seeked', signal)
          el.currentTime = target
          await ready
        }
        abortIfNeeded(signal)
        if (el.readyState < 2) throw new UnsupportedEncoder('The video did not deliver this frame.')
        renderer.draw(media, el, project, t)
      } else {
        changed = stillChanged(project, (i - 1) / fps, t)
        if (changed) renderer.draw(media, media.element, project, t)
      }
      if (frames) await frames.add(t, 1 / fps)
      else await keyframes!.add(t, 1 / fps, changed)
      if (audio && encoder) {
        const until = (i + 1) / fps
        while (!audioFinished && (audioEnd < until || i === frameCount - 1)) {
          const block = await audio.next()
          if (block.done) {
            audioFinished = true
            await encoder.close()
          } else {
            audioEnd = block.value.timestamp + block.value.duration
            await encoder.add(block.value)
          }
        }
      }
      if (performance.now() - last >= 65) {
        onProgress?.((0.98 * (i + 1)) / frameCount)
        await new Promise(resolve => setTimeout(resolve, 0))
        last = performance.now()
      }
    }
    abortIfNeeded(signal)
    picture.close()
    await output.finalize()
    return data.finish(mp4 ? 'video/mp4' : 'video/webm')
  } finally {
    signal?.removeEventListener('abort', cancel)
    keyframes?.dispose()
    playback?.dispose()
    if (encoder && 'dispose' in encoder) encoder.dispose()
    if (output.state === 'started') await output.cancel().catch(() => {})
    await video?.return().catch(() => {})
    await audio?.return().catch(() => {})
    input?.dispose()
  }
}
