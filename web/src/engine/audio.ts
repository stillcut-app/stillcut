import { AudioBufferSink, AudioSample, type InputAudioTrack } from 'mediabunny'
import { clamp } from './geometry'
import { abortIfNeeded } from './media'
import { clipDuration, type Project } from './model'

const RATE = 48000
const BLOCK = 4096

export type SoundWindow = {
  timestamp: number
  duration: number
  buffer: {
    numberOfChannels: number
    sampleRate: number
    getChannelData(channel: number): Float32Array
  }
}

/** Rolling audio mix. One packet or bounded decoding window per track plus
 * one output block, independent of the total length of a recording. */
class Cursor {
  private current?: SoundWindow
  private ended = false

  constructor(private stream: AsyncGenerator<SoundWindow, void, unknown>) {}

  async fill(out: Float32Array, start: number, step: number, gain: number) {
    const n = out.length / 2
    const end = start + step * n
    while (!this.ended) {
      if (!this.current) {
        const next = await this.stream.next()
        if (next.done) {
          this.ended = true
          return
        }
        this.current = next.value
      }
      const { timestamp, duration, buffer } = this.current
      if (timestamp >= end) break
      const packetEnd = timestamp + duration
      if (packetEnd > start) {
        const left = buffer.getChannelData(0)
        const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left
        const first = Math.max(0, Math.ceil((timestamp - start) / step - 1e-5))
        const last = Math.min(n, Math.ceil((packetEnd - start) / step - 1e-5))
        for (let i = first; i < last; i++) {
          const index = clamp((start - timestamp + step * i) * buffer.sampleRate, 0, left.length - 1)
          const a = Math.floor(index),
            b = Math.min(a + 1, left.length - 1),
            f = index - a
          out[i] += (left[a] + f * (left[b] - left[a])) * gain
          out[i + n] += (right[a] + f * (right[b] - right[a])) * gain
        }
      }
      if (packetEnd > end) break
      this.current = undefined
    }
  }

  close() {
    return this.stream.return()
  }
}

export async function* soundtrack(
  project: Project,
  tracks: InputAudioTrack[],
  epoch: number,
  signal?: AbortSignal,
  compatibility = new Set<InputAudioTrack>(),
) {
  const alternate = compatibility.size ? (await import('./weak-audio')).soundReader(signal) : undefined
  const sinks = tracks.map(track => {
    if (alternate && compatibility.has(track)) return (from: number, to: number) => alternate(track, from, to)
    const sink = new AudioBufferSink(track)
    return (from: number, to: number) => sink.buffers(from, to)
  })
  let offset = 0
  let frame = 0
  for (const clip of project.clips) {
    const first = frame
    const stop = Math.round((offset += clipDuration(clip)) * RATE)
    const start = epoch + clip.start
    const cursors =
      clip.muted || !clip.volume
        ? []
        : sinks.map(read => new Cursor(read(Math.max(0, start - 0.125), epoch + clip.end)))
    const gain = clip.volume / Math.sqrt(Math.max(1, cursors.length))
    try {
      while (frame < stop) {
        abortIfNeeded(signal)
        const size = Math.min(BLOCK, stop - frame)
        const data = new Float32Array(size * 2)
        const from = start + ((frame - first) * clip.speed) / RATE
        for (const cursor of cursors) await cursor.fill(data, from, clip.speed / RATE, gain)
        if (cursors.length > 1 || gain > 1) {
          for (let i = 0; i < data.length; i++) data[i] = clamp(data[i], -1, 1)
        }
        const sample = new AudioSample({
          data,
          format: 'f32-planar',
          numberOfChannels: 2,
          sampleRate: RATE,
          timestamp: frame / RATE,
        })
        try {
          yield sample
        } finally {
          sample.close()
        }
        frame += size
      }
    } finally {
      for (const cursor of cursors) await cursor.close()
    }
  }
}
