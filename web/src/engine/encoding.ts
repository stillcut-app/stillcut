import { createProject, type ExportOptions, type MediaInfo, type Project, type Size } from './model.ts'

// JSON providers can reorder fields. Require exact default values throughout
// the tree and fail closed on unknown edits before copying the original.
function sameValues(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true
  if (!actual || !expected || typeof actual !== 'object' || typeof expected !== 'object') return false
  if (Array.isArray(actual) !== Array.isArray(expected)) return false
  const keys = Object.keys(expected)
  return (
    keys.length === Object.keys(actual).length &&
    keys.every(k => Object.hasOwn(actual, k) && sameValues(Reflect.get(actual, k), Reflect.get(expected, k)))
  )
}

export function untouchedVideo(media: MediaInfo, doc: Project) {
  if (
    !media.video ||
    doc.clips.length !== 1 ||
    doc.annotations.length ||
    doc.captions.length ||
    doc.zooms.length
  )
    return false
  const baseline = createProject(media)
  baseline.clips[0].id = doc.clips[0].id
  // Existing projects predate camera blur. The absent field also means off.
  if (!Object.hasOwn(doc, 'motionBlur')) delete baseline.motionBlur
  return sameValues(doc, baseline)
}

// Video targets scale with pixel count and the square root of the frame
// rate. Neighboring frames generally share more detail at higher rates.
const profiles = {
  compact: { perPixel: 1.35, min: 280_000, max: 12_000_000, audio: 96_000 },
  balanced: { perPixel: 3.75, min: 750_000, max: 32_000_000, audio: 192_000 },
  high: { perPixel: 7.5, min: 1_500_000, max: 64_000_000, audio: 256_000 },
}

export function encoderRates(
  { width, height }: Size,
  fps: number,
  compression: ExportOptions['compression'] = 'balanced',
) {
  if (!Number.isFinite(fps) || fps < 1 || fps > 120) throw new Error('Choose a frame rate from 1 to 120 fps.')
  const p = profiles[compression]
  const target = Math.round(width * height * p.perPixel * Math.sqrt(fps / 30))
  return { video: Math.max(p.min, Math.min(p.max, target)), audio: p.audio }
}
