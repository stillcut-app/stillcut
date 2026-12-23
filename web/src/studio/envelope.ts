import { AudioBufferSink } from 'mediabunny'
import { decoder } from '../engine/decoder'
import type { Media } from '../engine/model'

/** One peak per small slice of source time. Only one decoded packet is
 * retained at a time. Nothing from this local analysis is persisted. */
export async function envelope(media: Media, signal: AbortSignal) {
  const n = Math.min(12000, Math.max(800, Math.ceil(media.duration * 64)))
  const values = new Float32Array(n)
  if (signal.aborted) return
  const input = decoder(media.input)
  const dispose = () => input.dispose()
  signal.addEventListener('abort', dispose, { once: true })
  try {
    const tracks = (await input.getAudioTracks()).slice(0, 2)
    if (signal.aborted || !tracks.length) return
    const base = Math.max(0, await input.getFirstTimestamp())
    let peak = 0,
      last = performance.now()
    for (const track of tracks) {
      if (signal.aborted) return
      if (!(await track.canDecode())) continue
      if (signal.aborted) return
      const sink = new AudioBufferSink(track)
      for await (const { buffer, timestamp } of sink.buffers(base, base + media.duration)) {
        if (signal.aborted) return
        const first = ((timestamp - base) * n) / media.duration
        const step = n / (media.duration * buffer.sampleRate)
        for (let c = 0; c < Math.min(buffer.numberOfChannels, 2); c++) {
          const pcm = buffer.getChannelData(c)
          for (let i = 0; i < pcm.length; i += 3) {
            const j = Math.floor(first + i * step)
            if (j < 0 || j >= n) continue
            const a = Math.abs(pcm[i])
            if (values[j] < a) values[j] = a
            if (a > peak) peak = a
          }
        }
        // A 120 Hz display has only 8.3 ms per frame. Leave room for
        // scrubbing, edits and an incoming play command even when idle.
        if (performance.now() - last > 3) {
          await new Promise(resolve => setTimeout(resolve, 12))
          if (signal.aborted) return
          last = performance.now()
        }
      }
    }
    if (peak > 0.0005) {
      for (let j = 0; j < n; j++) values[j] = Math.sqrt(values[j] / peak)
      return values
    }
  } finally {
    signal.removeEventListener('abort', dispose)
    if (!signal.aborted) dispose()
  }
}
