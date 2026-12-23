import { EncodedPacket, EncodedVideoPacketSource } from 'mediabunny'
import { abortIfNeeded } from './media'
import type { ExportOptions, Size } from './model'
import { webpSession } from './webp'

// A lossy WebP contains one independently decodable VP8 keyframe. Discard
// the RIFF envelope, metadata and padding. Never mux PNG, VP8L or alpha data.
export function vp8Payload(data: ArrayBuffer, size: Size) {
  const bytes = new DataView(data)
  if (bytes.byteLength < 20 || bytes.getUint32(0) !== 0x52494646 || bytes.getUint32(8) !== 0x57454250) return
  const end = bytes.getUint32(4, true) + 8
  if (end > bytes.byteLength) return
  for (let i = 12; i + 8 <= end;) {
    const type = bytes.getUint32(i)
    const length = bytes.getUint32(i + 4, true)
    i += 8
    if (i + length > end) return
    if (type === 0x56503820) {
      if (
        length < 10 ||
        bytes.getUint8(i) & 1 ||
        (bytes.getUint32(i + 2) & 0xffffff) !== 0x9d012a ||
        (bytes.getUint16(i + 6, true) & 0x3fff) !== size.width ||
        (bytes.getUint16(i + 8, true) & 0x3fff) !== size.height
      )
        return
      return new Uint8Array(data, i, length)
    }
    i += length + (length & 1)
  }
}

/** Last-resort video writer. Blank or unchanged frames never require a
 * second read of the source. There is only one raw frame in flight. */
export function vp8Writer(canvas: HTMLCanvasElement, { compression, signal }: ExportOptions) {
  const source = new EncodedVideoPacketSource('vp8')
  const { width, height } = canvas
  const quality = compression === 'compact' ? 0.53 : compression === 'high' ? 0.91 : 0.78
  const fallback = webpSession(canvas, quality, signal)
  let native = true
  let previous: Uint8Array | undefined

  async function frame() {
    abortIfNeeded(signal)
    if (native) {
      const file = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', quality))
      abortIfNeeded(signal)
      const chunk = file?.type === 'image/webp' && vp8Payload(await file.arrayBuffer(), canvas)
      if (chunk) return chunk
      native = false
    }
    const data = await fallback.encode()
    const payload = vp8Payload(data, canvas)
    if (!payload) throw new Error('The WebM encoder did not produce a usable frame.')
    return payload
  }

  return {
    source,
    async add(time: number, duration: number, changed: boolean) {
      const first = !previous
      if (changed || !previous) previous = await frame()
      abortIfNeeded(signal)
      const config = first
        ? { decoderConfig: { codec: 'vp8', codedWidth: width, codedHeight: height } }
        : undefined
      await source.add(new EncodedPacket(previous, 'key', time, duration), config)
    },
    dispose() {
      fallback.dispose()
      previous = undefined
    },
  }
}
