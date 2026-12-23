import type { Annotation, Clip, Media, Rect, Size } from './model'

export type Cell = { x: number; width: number; time: number; start: number; end: number }
export type StripWindow = { start: number; end: number; px: number; viewport: number }

// Anchor each tile grid to its own clip so panning can reuse samples. Traverse
// the visible indices only, even when a zoomed clip is millions of pixels wide.
export function filmCells(clips: Clip[], view: StripWindow, long: boolean) {
  const cells: Cell[] = []
  const pitch = Math.max(84, view.viewport / (long ? 8 : 16))
  const limit = long ? 22 : 42
  let offset = 0
  for (const clip of clips) {
    const { start, end } = clip
    const size = ((end - start) * view.px) / clip.speed
    const left = offset
    offset += size
    if (left >= view.end || cells.length >= limit) break
    if (size < 6 || offset <= view.start) continue
    const n = Math.max(1, Math.round(size / pitch))
    const width = size / n
    const first = Math.max(0, Math.floor((view.start - left) / width))
    const last = Math.min(n, Math.ceil((view.end - left) / width))
    for (let i = first; i < last && cells.length < limit; i++) {
      const time = start + ((i + 0.5) * (end - start)) / n
      cells.push({ x: left + i * width - view.start, width, time, start, end })
    }
  }
  return cells
}

/** Use only whole source pixels inside the crop. Both pixelated and solid
 * privacy regions are covered opaquely before a tile can reach the timeline. */
export function tileBounds(media: Size, crop: Rect) {
  let x = Math.max(0, Math.ceil(crop.x * media.width))
  let y = Math.max(0, Math.ceil(crop.y * media.height))
  const w = Math.min(media.width, Math.floor((crop.x + crop.width) * media.width)) - x
  const h = Math.min(media.height, Math.floor((crop.y + crop.height) * media.height)) - y
  if (w < 1 || h < 1) return
  const width = Math.max(1, Math.min(w, Math.floor((h * 16) / 9)))
  const height = Math.max(1, Math.min(h, Math.floor((w * 9) / 16)))
  x += Math.floor((w - width) / 2)
  y += Math.floor((h - height) / 2)
  return { x, y, width, height }
}

function thumbnail(media: Size, source: HTMLVideoElement | HTMLImageElement, box: Rect, masks: Annotation[]) {
  const tile = document.createElement('canvas')
  tile.width = 160
  tile.height = 90
  const ctx = tile.getContext('2d')
  if (!ctx) return
  const { x, y, width, height } = box
  // Nearest sampling prevents the decoder from blending in pixels outside
  // the retained source rectangle. The final display scales the tile down.
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(source, x, y, width, height, 0, 0, tile.width, tile.height)
  for (const a of masks) {
    const x2 = a.x2 ?? a.x
    const y2 = a.y2 ?? a.y
    const left = ((Math.min(a.x, x2) * media.width - x) * tile.width) / width
    const top = ((Math.min(a.y, y2) * media.height - y) * tile.height) / height
    const w = (Math.abs(a.x - x2) * media.width * tile.width) / width
    const h = (Math.abs(a.y - y2) * media.height * tile.height) / height
    ctx.fillStyle = a.type === 'redact' && /^#[0-9a-f]{6}$/i.test(a.color) ? a.color : '#121318'
    ctx.fillRect(Math.floor(left) - 2, Math.floor(top) - 2, Math.ceil(w) + 5, Math.ceil(h) + 5)
  }
  return tile
}

/** Reuse the same 160px crop for each split of a still. Never put the
 * unedited source URL in a timeline tile or CSS background. */
export function stillPoster(media: Media, crop: Rect, masks: Annotation[]) {
  if (media.video) return
  const bounds = tileBounds(media, crop)
  if (!bounds) return
  try {
    return thumbnail(media, media.element, bounds, masks)?.toDataURL('image/png')
  } catch {
    return undefined
  }
}

/** A single muted, detached decoder runs serially and is always released
 * after its bounded pass. It never seeks or pauses the user's preview. */
export async function decodeStrip(
  media: Media,
  crop: Rect,
  masks: Annotation[],
  cells: Cell[],
  signal: AbortSignal,
  put: (cell: Cell, tile: HTMLCanvasElement) => void,
) {
  const bounds = tileBounds(media, crop)
  if (!bounds || !cells.length || !media.video) return
  const { waitFor, abortIfNeeded } = await import('./media')
  abortIfNeeded(signal)
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  video.crossOrigin = 'anonymous'
  try {
    // Prime the detached decoder before the first nonzero seek. With only
    // metadata loaded, WebKit can deliver the initial frame *after* seeked.
    // That would put pixels from outside a trimmed clip into its first tile.
    const ready = waitFor(video, 'loadeddata', signal, 5000)
    video.src = media.element.currentSrc || media.element.src
    video.load()
    await ready
    if (video.videoWidth !== media.width || video.videoHeight !== media.height) return
    const deadline = performance.now() + 6000
    for (const cell of cells) {
      if (signal.aborted || document.hidden || performance.now() > deadline) break
      if (Math.abs(video.currentTime - cell.time) > 1e-6) {
        const seeked = waitFor(video, 'seeked', signal, 3000)
        video.currentTime = cell.time
        await seeked
      }
      // Yield between samples before drawing, so the platform can commit
      // the new frame without holding up input or the main preview.
      await new Promise(resolve => setTimeout(resolve, 12))
      if (signal.aborted || document.hidden || video.seeking || video.readyState < 2) break
      if (video.currentTime < cell.start || video.currentTime >= cell.end) continue
      const tile = thumbnail(media, video, bounds, masks)
      if (!tile) break
      put(cell, tile)
    }
  } finally {
    video.removeAttribute('src')
    video.load()
  }
}
