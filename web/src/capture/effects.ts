import type { RecordingEffects, CaptureResult } from './types'

export const neutralEffects: RecordingEffects = {
  zoom: 1.75,
  hold: 1.6,
  ease: 0.3,
  blur: 0,
  volume: 100,
  pointer: 'classic',
  size: 100,
  smoothing: 35,
  halo: false,
  color: '#167aff',
}

export function normalizeEffects(value?: Partial<RecordingEffects>): RecordingEffects {
  const within = (
    k: 'zoom' | 'hold' | 'ease' | 'blur' | 'volume' | 'size' | 'smoothing',
    min: number,
    max: number,
  ) => {
    const v = value?.[k]
    return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : neutralEffects[k]
  }
  return {
    zoom: within('zoom', 1.1, 4),
    hold: within('hold', 0.5, 4),
    ease: within('ease', 0.05, 0.8),
    blur: within('blur', 0, 100),
    volume: within('volume', 0, 200),
    pointer: ['classic', 'light', 'breeze', 'hand', 'spot', 'cross'].includes(value?.pointer ?? '')
      ? value!.pointer!
      : 'classic',
    size: within('size', 50, 250),
    smoothing: within('smoothing', 0, 100),
    halo: value?.halo === true,
    color: /^#[0-9a-f]{6}$/i.test(value?.color ?? '') ? value!.color! : neutralEffects.color,
  }
}

export function shouldRender(
  value: Pick<CaptureResult, 'kind' | 'cursorPath' | 'clicks' | 'points' | 'effects'>,
) {
  if (value.kind !== 'video') return false
  return !!(
    value.cursorPath?.length ||
    value.clicks?.length ||
    value.points?.length ||
    normalizeEffects(value.effects).volume !== 100
  )
}
