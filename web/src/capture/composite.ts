import type { CaptureResult } from './types'
import type { CaptureDefaults } from './defaults'
import { normalizeEffects } from './effects'
import { autoZoom } from '../studio/edit'
import { originals } from '../studio/savedLooks'
import { newPointer } from '../engine/pointer'
import { createProject, type MediaInfo } from '../engine/model'
import type { Source } from '../platform'
import { loadProjectMedia } from '../projectMedia'

type Tracking = Pick<CaptureResult, 'points' | 'clicks' | 'cursorPath' | 'effects'>
export function trackedProject(source: MediaInfo, tracking: Tracking, style?: CaptureDefaults) {
  const doc = createProject(source)
  if (style) {
    const look = originals.find(l => l.id === style.look)
    if (look) Object.assign(doc, { ...look.appearance, background: { ...look.appearance.background } })
    doc.watermark = style.watermark ?? ''
  }
  if (!source.video) return doc
  const fx = normalizeEffects(tracking.effects)
  if (fx.blur) doc.motionBlur = fx.blur
  if (fx.volume !== 100)
    doc.clips = doc.clips.map(c => ({ ...c, volume: fx.volume / 100, muted: fx.volume === 0 }))
  if (tracking.points?.length) doc.zooms = autoZoom(doc, tracking.points, fx)
  if (tracking.cursorPath?.length || tracking.clicks?.length) {
    doc.pointer = {
      ...newPointer(tracking.cursorPath, tracking.clicks),
      style: fx.pointer,
      size: fx.size,
      color: fx.color,
      halo: fx.halo,
      smooth: fx.smoothing,
      hidden: !tracking.cursorPath?.length,
    }
  }
  return doc
}

// Apply the same non-destructive edits for quick actions and for a local
// project. The viewer never receives raw pointer coordinates or unstyled
// original files when a watermark or another effect is configured.
export async function renderTracked(
  input: Source,
  tracking: Tracking & Pick<CaptureResult, 'kind'>,
  signal: AbortSignal,
  onProgress: (v: number) => void,
  style?: CaptureDefaults,
) {
  const { exportMedia, outputSize } = await import('../engine')
  const media = await loadProjectMedia(input, tracking.kind === 'video', signal)
  try {
    const doc = trackedProject(media, tracking, style)
    if (!media.video)
      return await exportMedia(media, doc, { format: 'png', resolution: 'original', signal, onProgress })
    const { inspectSource, fastRates } = await import('../engine/motion')
    const options = {
      format: 'mp4' as const,
      resolution: 'original' as const,
      forShare: true,
      signal,
      onProgress,
    }
    const info = await inspectSource(media, signal)
    const best = info.fps || 30
    const rates = best > 60 ? await fastRates(info, outputSize(media, doc, options), true, options) : []
    return await exportMedia(media, doc, {
      ...options,
      fps: best <= 60 || rates.includes(best) ? best : Math.max(60, ...rates.filter(f => f <= best)),
    })
  } finally {
    media.dispose()
  }
}
