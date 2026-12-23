import {
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacket,
  EncodedPacketSink,
  Mp4OutputFormat,
  Output,
  type AudioSample,
  type InputAudioTrack,
} from 'mediabunny'
import type { SoundWindow } from './audio'
import { abortIfNeeded } from './media'

const RATE = 48000
const FRAME = 960 // 20 ms per Opus packet

/** WebCodecs-free stereo Opus stream. Priming is described in both OpusHead
 * and the first packet timestamp. Padding is added only at the very end. */
export async function opusWriter(bitrate: number, signal?: AbortSignal) {
  const { createEncoder, Application } = await import('libopus-wasm')
  abortIfNeeded(signal)
  const codec = await createEncoder({
    sampleRate: RATE,
    channels: 2,
    frameSize: FRAME,
    complexity: 6,
    bitrate,
    application: Application.Audio,
  })
  const source = new EncodedAudioPacketSource('opus')
  const delay = codec.getLookahead()
  const header = new Uint8Array(19)
  header.set(new TextEncoder().encode('OpusHead'))
  header[8] = 1
  header[9] = 2
  const view = new DataView(header.buffer)
  view.setUint16(10, delay, true)
  view.setUint32(12, RATE, true)
  const config = { codec: 'opus', sampleRate: RATE, numberOfChannels: 2, description: header }
  const frame = new Float32Array(FRAME * 2)
  let filled = 0,
    emitted = 0
  async function packet(samples = FRAME) {
    abortIfNeeded(signal)
    if (filled < FRAME) frame.fill(0, filled * 2)
    const bytes = codec.encodeFloat(frame)
    await source.add(
      new EncodedPacket(bytes, 'key', (emitted - delay) / RATE, samples / RATE),
      emitted === 0 ? { decoderConfig: config } : undefined,
    )
    emitted += FRAME
    filled = 0
  }
  return {
    source,
    async add(sample: AudioSample) {
      let offset = 0
      while (offset < sample.numberOfFrames) {
        const n = Math.min(FRAME - filled, sample.numberOfFrames - offset)
        sample.copyTo(frame.subarray(filled * 2), {
          planeIndex: 0,
          format: 'f32',
          frameOffset: offset,
          frameCount: n,
        })
        filled += n
        offset += n
        if (filled === FRAME) await packet()
      }
    },
    async close() {
      const stop = emitted + filled + delay
      while (emitted < stop) await packet(Math.min(FRAME, stop - emitted))
      source.close()
    },
    dispose() {
      codec.free()
    },
  }
}

async function* opus(
  packets: AsyncGenerator<EncodedPacket, void, unknown>,
  channels: number,
  to: number,
  signal?: AbortSignal,
): AsyncGenerator<SoundWindow, void, unknown> {
  const { createDecoder } = await import('libopus-wasm')
  abortIfNeeded(signal)
  const codec = await createDecoder({ sampleRate: RATE, channels: channels === 1 ? 1 : 2 })
  try {
    for await (const packet of packets) {
      abortIfNeeded(signal)
      if (packet.timestamp >= to) break
      const samples = codec.decodeFloat(packet.data)
      const length = samples.length / codec.channels
      const left = codec.channels === 1 ? samples : new Float32Array(length)
      const right = codec.channels === 1 ? left : new Float32Array(length)
      if (codec.channels === 2) {
        for (let i = 0; i < length; i++) {
          left[i] = samples[i * 2]
          right[i] = samples[i * 2 + 1]
        }
      }
      yield {
        timestamp: packet.timestamp,
        duration: length / RATE,
        buffer: {
          numberOfChannels: codec.channels,
          sampleRate: RATE,
          getChannelData: ch => (ch === 0 ? left : right),
        },
      }
    }
  } finally {
    codec.free()
  }
}

/** Web Audio accepts an audio file instead of individual AAC packets. Remux
 * just one track's next few seconds, never the source video or the whole file.
 * Preserve timestamps and trim the reused AAC priming packets after decode. */
async function decodeAac(
  ctx: OfflineAudioContext,
  packets: EncodedPacket[],
  config: AudioDecoderConfig,
  begin: number,
  stop: number,
  signal?: AbortSignal,
): Promise<SoundWindow> {
  const target = new BufferTarget()
  const out = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target })
  const src = new EncodedAudioPacketSource('aac')
  out.addAudioTrack(src)
  const anchor = packets[0].timestamp
  try {
    await out.start()
    for (let i = 0; i < packets.length; i++) {
      abortIfNeeded(signal)
      const packet = packets[i]
      await src.add(
        packet.clone({ timestamp: packet.timestamp - anchor }),
        i === 0 ? { decoderConfig: config } : undefined,
      )
    }
    src.close()
    await out.finalize()
  } finally {
    if (out.state === 'started') await out.cancel().catch(() => {})
  }
  abortIfNeeded(signal)
  const pcm = await ctx.decodeAudioData(target.buffer!)
  abortIfNeeded(signal)
  const first = Math.max(0, Math.round((begin - anchor) * pcm.sampleRate))
  const length = Math.min(pcm.length - first, Math.round((stop - begin) * pcm.sampleRate))
  if (length <= 0) throw new Error('The system audio decoder did not return samples for the edit.')
  return {
    timestamp: begin,
    duration: length / pcm.sampleRate,
    buffer: {
      numberOfChannels: pcm.numberOfChannels,
      sampleRate: pcm.sampleRate,
      getChannelData: ch => pcm.getChannelData(ch).subarray(first, first + length),
    },
  }
}

// One context per export, shared by every track and cut. Decoding is
// sequential and never connects to the device's speakers.
export function soundReader(signal?: AbortSignal) {
  let context: OfflineAudioContext | undefined
  const webAudio = () => (context ??= new OfflineAudioContext(2, 1, RATE))
  return (track: InputAudioTrack, from: number, to: number) => soundWindows(track, from, to, webAudio, signal)
}

async function* soundWindows(
  track: InputAudioTrack,
  from: number,
  to: number,
  webAudio: () => OfflineAudioContext,
  signal?: AbortSignal,
): AsyncGenerator<SoundWindow, void, unknown> {
  const codec = await track.getCodec()
  const config = await track.getDecoderConfig()
  const sink = new EncodedPacketSink(track)
  const first = (await sink.getPacket(from)) ?? (await sink.getFirstPacket())
  if (!first || first.timestamp >= to) return
  abortIfNeeded(signal)
  if (codec === 'opus' && config && config.numberOfChannels <= 2) {
    yield* opus(sink.packets(first), config.numberOfChannels, to, signal)
    return
  }
  if (codec !== 'aac' || !config || typeof OfflineAudioContext === 'undefined')
    throw new Error('The audio codec in this file cannot be decoded here.')
  const context = webAudio()
  let batch: EncodedPacket[] = []
  let begin = first.timestamp,
    size = 0
  for await (const packet of sink.packets(first)) {
    abortIfNeeded(signal)
    if (packet.timestamp >= to) break
    const prev = batch.at(-1)
    if (prev) {
      const end = prev.timestamp + prev.duration
      const gap = packet.timestamp - end > 0.002
      if (gap || packet.timestamp - begin >= 4 || batch.length >= 1024 || size > 1_048_576) {
        yield await decodeAac(context, batch, config, begin, gap ? end : packet.timestamp, signal)
        batch = gap ? [] : batch.slice(-4)
        begin = packet.timestamp
        size = batch.reduce((sum, p) => sum + p.byteLength, 0)
      }
    }
    batch.push(packet)
    size += packet.byteLength
  }
  const last = batch.at(-1)
  if (last)
    yield await decodeAac(context, batch, config, begin, Math.min(to, last.timestamp + last.duration), signal)
}
