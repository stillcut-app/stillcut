import { GIFEncoder, applyPalette, quantize } from 'gifenc/dist/gifenc.esm.js'
import type { GifSettings } from './options'

export type GifMessage =
  | { kind: 'open'; settings: GifSettings }
  | { kind: 'frame'; pixels?: ArrayBuffer; ticks: number }
  | { kind: 'finish' }
export type GifReply = { chunk?: ArrayBuffer; error?: string }

type Frame = {
  ticks: number
  palette: number[][]
  indices: Uint8Array
  transparent: boolean
}

// Keeping one indexed frame pending lets us lengthen stationary frames without
// modifying a compressed stream. A transparent delta leaves unchanged pixels
// from the previous *edited* frame in place. The first frame always covers all
// pixels, including any redactions, so looping starts from a clean image.
export function createCodec() {
  const gif = GIFEncoder({ auto: false })
  let first = true
  let previous: Uint32Array | undefined
  let pending: Frame | undefined
  let settings: GifSettings

  function flush(final: boolean) {
    if (!pending) throw new Error('There are no frames to export.')
    gif.reset()
    if (first) gif.writeHeader()
    gif.writeFrame(pending.indices, settings.width, settings.height, {
      first,
      palette: pending.palette,
      delay: pending.ticks * 10,
      repeat: 0,
      transparent: pending.transparent,
      transparentIndex: 0,
      dispose: 1,
    })
    first = false
    if (final) gif.finish()
    return gif.bytes().buffer
  }

  function hold(ticks: number) {
    if (!pending) throw new Error('The first GIF frame was missing.')
    const bytes = pending.ticks + ticks > 65535 ? flush(false) : undefined
    pending.ticks = bytes ? ticks : pending.ticks + ticks
    return bytes
  }

  function add(pixels: ArrayBuffer, ticks: number) {
    const current = new Uint32Array(pixels)
    if (current.length !== settings.width * settings.height) throw new Error('The GIF frame size changed.')
    let changes = current.length
    if (previous) {
      changes = 0
      for (let i = 0; i < current.length; i++) if (previous[i] !== current[i]) changes++
      if (!changes) return hold(ticks)
    }
    const chunk = pending ? flush(false) : undefined
    const transparent = changes < current.length * 0.8
    let samples = pixels
    if (transparent && previous) {
      const changed = new Uint32Array(changes)
      for (let i = 0, j = 0; i < current.length; i++)
        if (previous[i] !== current[i]) changed[j++] = current[i]
      samples = changed.buffer
    }
    const rgba = new Uint8Array(samples)
    // At most 4096 histogram bins, independent of the source's color count.
    const palette = quantize(rgba, settings.colors - Number(transparent), { format: 'rgb444' })
    let indices = applyPalette(rgba, palette, 'rgb444')
    if (transparent && previous) {
      palette.unshift([0, 0, 0])
      const delta = new Uint8Array(current.length)
      for (let i = 0, j = 0; i < current.length; i++)
        if (previous[i] !== current[i]) delta[i] = indices[j++] + 1
      indices = delta
    }
    previous = current
    pending = { indices, palette, ticks, transparent }
    return chunk
  }

  return function process(message: GifMessage): ArrayBuffer | undefined {
    switch (message.kind) {
      case 'open':
        settings = message.settings
        return
      case 'frame':
        return message.pixels ? add(message.pixels, message.ticks) : hold(message.ticks)
      case 'finish':
        return flush(true)
    }
  }
}
