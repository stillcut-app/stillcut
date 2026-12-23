import { EncodedPacketSink } from 'mediabunny'
import { decoder } from '../engine/decoder'
import { clipDuration, locate, type Media, type Project } from '../engine/model'

const meta = { metadataOnly: true } as const
const epsilon = 0.000001

/** Demux timestamps only, on demand. Presentation order matters for reordered
 * H.264 frames. A trim can also start or end partway through a held frame. */
export async function frameReader(media: Media) {
  const input = decoder(media.input)
  try {
    const track = await input.getPrimaryVideoTrack()
    if (!track) throw new Error('No video timestamps')
    const sink = new EncodedPacketSink(track)
    const epoch = Math.max(0, await input.getFirstTimestamp())
    const packet = (time: number) => sink.getPacket(epoch + time, meta)
    return {
      dispose: () => input.dispose(),
      async next(doc: Project, time: number, direction: 1 | -1) {
        const { clip, offset } = locate(doc, Math.max(0, time - (direction === -1 ? epsilon : 0)))
        const source = Math.min(clip.end, clip.start + Math.max(0, time - offset) * clip.speed)
        const atEnd = source >= clip.end - epsilon
        const end = offset + clipDuration(clip)
        if (direction < 0 && time <= epsilon) return 0
        if (direction > 0 && atEnd) return end
        const current = await packet(source + epsilon)
        const projectTime = (t: number) => Math.min(end, offset + Math.max(0, t - clip.start) / clip.speed)
        if (direction < 0) {
          if (!current) return offset
          // At a cut, land on the final visible frame of the previous clip.
          const prev = await packet((atEnd ? clip.end : current.timestamp - epoch) - epsilon)
          return prev ? projectTime(prev.timestamp - epoch) : offset
        }
        if (!current) {
          const first = await sink.getFirstPacket(meta)
          return first ? projectTime(first.timestamp - epoch) : end
        }
        const start = current.timestamp - epoch
        const advance = Math.max(epsilon * 2, current.duration)
        let high = Math.min(clip.end, start + advance)
        let later = await packet(high + epsilon)
        // Gaps in variable-rate recordings are common on a static screen.
        // Look up by presentation time, never by decoder packet order.
        if (
          !later ||
          later.timestamp <= current.timestamp ||
          advance > 0.05 ||
          later.timestamp > current.timestamp + advance + epsilon
        ) {
          let low = Math.max(source, start)
          if (!later || later.timestamp <= current.timestamp) {
            high = clip.end
            later = await packet(high + epsilon)
            if (!later || later.timestamp <= current.timestamp) return end
          }
          for (let i = 0; i < 24 && high - low > 0.0001; i++) {
            const mid = (high + low) * 0.5
            const candidate = await packet(mid)
            if (candidate && candidate.timestamp > current.timestamp) {
              later = candidate
              high = mid
            } else low = mid
          }
        }
        return projectTime(later.timestamp - epoch)
      },
    }
  } catch (e) {
    input.dispose()
    throw e
  }
}
