import type { NativeCaps, Source, VideoQuality } from './types'

const frameRates = [0, 15, 24, 30, 60, 90, 120]

export function savedFrameRate(value?: number) {
  if (typeof value !== 'number' || !Number.isInteger(value)) return 0
  return frameRates.includes(value) || (value > 60 && value <= 120) ? value : 0
}

// Expose the actual high-refresh ceiling too, e.g. 75, 100 or 119 Hz.
// Keep a saved preference visible on a slower display.
export function rateChoices(limit: number, saved: number) {
  const rates = new Set(frameRates.filter(fps => fps <= limit))
  if (limit > 60 && Number.isInteger(limit)) rates.add(limit)
  rates.add(saved)
  return Array.from(rates).sort((a, b) => a - b)
}
export const qualities: Record<VideoQuality, string> = {
  compact: 'Compact',
  balanced: 'Balanced',
  high: 'High',
}
export const webMaxFps = 120

// Keep the stored preference intact across display changes. The native
// recorder resolves Auto again at start in case a monitor has changed.
export function rateLimits(
  native: boolean,
  height: number,
  caps?: NativeCaps,
  source?: Source,
  area = false,
  overlay = false,
) {
  if (!native) return { limit: webMaxFps, auto: webMaxFps }
  const refresh = source ? source.refreshRate : caps?.refreshRate
  const backend = caps?.maxFps || (caps?.platform === 'macos' ? 120 : 60)
  const hz = refresh && refresh > 0 ? Math.round(refresh) : undefined
  // Match capture/system.rs::direct_fps. GDI and X11 read the original
  // pixels before scaling. An area is sized after the selection is made.
  const budget = (caps?.autoPixelBudget || 0) / (overlay ? 2 : 1)
  const pixels = area ? 0 : source ? source.width * source.height : caps?.primaryPixels || 0
  const inputLimit = budget && (!hz || pixels > 2560 * 1440) ? 60 : 120
  const limit = Math.min(height > 1440 || overlay ? 60 : 120, inputLimit, backend, hz || backend)
  const autoLimit = budget ? Math.max(1, Math.floor(budget / Math.max(1920 * 1080, pixels) / 30)) * 30 : 120
  return { limit, auto: Math.min(hz || 60, limit, autoLimit) }
}

// Scale encoder targets by output pixels and frame rate. A crop should not
// pay the bitrate cost of the entire display. Keep a floor for small text.
const budgets = {
  compact: { base: 2_000_000, min: 220_000, max: 14_000_000, audio: 80_000 },
  balanced: { base: 4_000_000, min: 420_000, max: 28_000_000, audio: 128_000 },
  high: { base: 6_500_000, min: 700_000, max: 52_000_000, audio: 160_000 },
}
export function recordingBudget(width: number, height: number, fps: number, quality: VideoQuality) {
  const budget = budgets[quality]
  const area = (width * height) / (1920 * 1080)
  const rate = Math.max(1, Math.min(webMaxFps, fps)) / 30
  const target = Math.round(budget.base * area ** 0.8 * rate ** 0.58)
  return { video: Math.max(budget.min, Math.min(budget.max, target)), audio: budget.audio }
}
