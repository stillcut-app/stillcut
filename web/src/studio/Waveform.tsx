import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Media, Project } from '../engine/model'
import { decodeStrip, filmCells, type Cell, type StripWindow } from '../engine/filmstrip'
import type { playbackClock } from './Timeline'

interface FilmstripProps extends StripWindow {
  media: Media
  doc: Project
  clock: ReturnType<typeof playbackClock>
  width: number
}

export const Filmstrip = memo(function Filmstrip({
  media,
  doc,
  clock,
  start,
  end,
  px,
  viewport,
  width,
}: FilmstripProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const playing = useSyncExternalStore(clock.subscribe, () => clock.read().playing)
  const [hidden, setHidden] = useState(document.hidden)
  const [height, setHeight] = useState(48)
  useLayoutEffect(() => {
    const watch = new ResizeObserver(([entry]) => {
      if (entry.contentRect.height > 0) setHeight(entry.contentRect.height)
    })
    watch.observe(canvas.current!)
    return () => watch.disconnect()
  }, [])
  useEffect(() => {
    const update = () => setHidden(document.hidden || !!document.querySelector('dialog.sc-dialog'))
    const watch = new MutationObserver(update)
    watch.observe(document.body, { childList: true })
    document.addEventListener('visibilitychange', update)
    update()
    return () => {
      watch.disconnect()
      document.removeEventListener('visibilitychange', update)
    }
  }, [])
  const masks = doc.annotations.filter(a => a.type === 'redact' || a.type === 'pixelate')
  const privacy = JSON.stringify([doc.crop, masks])
  const cuts = doc.clips.map(c => [c.start, c.end, c.speed].join(',')).join('/')
  // Only fully covered, cropped tiles can enter this small in-memory cache.
  const tiles = useMemo(() => new Map<number, HTMLCanvasElement>(), [media, privacy, cuts])
  useLayoutEffect(() => {
    const c = canvas.current!
    // Drop old pixels before paint on every mask, crop and trim edit.
    c.width = Math.max(1, Math.min(4096, Math.ceil((end - start) * Math.min(2, devicePixelRatio || 1))))
    c.height = 90
    c.removeAttribute('data-ready')
    if (end <= start) return
    const ctx = c.getContext('2d')
    if (!ctx) return
    const ratio = c.width / (end - start)
    const paint = (cell: Cell, tile: HTMLCanvasElement) => {
      const x = Math.round(cell.x * ratio)
      const right = Math.round((cell.x + cell.width) * ratio)
      if (right <= x) return
      // Fill the cell without stretching the image when the timeline is
      // compact or the bounded sampling budget requires wider thumbnails.
      const aspect = cell.width / height
      const sw = Math.min(tile.width, tile.height * aspect)
      const sh = Math.min(tile.height, tile.width / aspect)
      ctx.drawImage(tile, (tile.width - sw) / 2, (tile.height - sh) / 2, sw, sh, x, 0, right - x, c.height)
      c.dataset.ready = 'true'
    }
    const cells = filmCells(doc.clips, { start, end, px, viewport }, media.duration > 180)
    const missing: Cell[] = []
    for (const cell of cells) {
      const tile = tiles.get(cell.time)
      if (tile) paint(cell, tile)
      else missing.push(cell)
    }
    if (playing || hidden || !missing.length) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void decodeStrip(media, doc.crop, masks, missing, controller.signal, (cell, tile) => {
        if (controller.signal.aborted) return
        if (tiles.size >= 56) {
          const oldest = tiles.keys().next()
          if (!oldest.done) tiles.delete(oldest.value)
        }
        tiles.set(cell.time, tile)
        paint(cell, tile)
      }).catch(() => {
        // Unsupported seeking leaves the clip label and waveform available.
      })
    }, 170)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [media, tiles, start, end, px, viewport, height, playing, hidden])
  return (
    <div className="tl-strip-window" aria-hidden="true">
      <canvas
        className="tl-filmstrip"
        ref={canvas}
        style={{ left: (start / width) * 100 + '%', width: (Math.max(0, end - start) / width) * 100 + '%' }}
      />
    </div>
  )
})

export function usePeaks(media: Media, clock: ReturnType<typeof playbackClock>) {
  const [peaks, set] = useState<Float32Array>()
  const computed = useRef(new WeakMap<Media, Float32Array>())
  useEffect(() => {
    set(computed.current.get(media))
    // No full audio pass through large files in the background. Trimming and
    // export stay seek-based even for a long 4K recording.
    if (
      !media.video ||
      computed.current.has(media) ||
      media.duration > 180 ||
      (media.input instanceof Blob && media.input.size > 128 * 1024 * 1024)
    )
      return
    // Keep decoding off the playback path. Subscribe to play/pause edges
    // directly so clock ticks never rerender the whole timeline.
    let playing = clock.read().playing
    let task: AbortController | undefined
    let timer = 0
    function cancel() {
      if (!task) return
      clearTimeout(timer)
      task.abort()
      task = undefined
    }
    function schedule() {
      if (playing || document.hidden) return cancel()
      if (task) return
      const owner = (task = new AbortController())
      timer = window.setTimeout(async () => {
        try {
          const { envelope } = await import('./envelope')
          if (owner.signal.aborted) return
          const result = await envelope(media, owner.signal)
          if (!result || owner.signal.aborted) return
          computed.current.set(media, result)
          set(result)
        } catch {
          /* Non-decodable audio is left to the system player. */
        } finally {
          if (!owner.signal.aborted) detach()
        }
      }, 450)
    }
    const unsubscribe = clock.subscribe(() => {
      const next = clock.read().playing
      if (next === playing) return
      playing = next
      schedule()
    })
    function detach() {
      unsubscribe()
      document.removeEventListener('visibilitychange', schedule)
    }
    document.addEventListener('visibilitychange', schedule)
    schedule()
    return () => {
      detach()
      cancel()
    }
  }, [media, clock])
  return peaks
}

export const Peaks = memo(function Peaks({
  peaks,
  start,
  end,
  volume,
  left,
  right,
  pixels,
}: {
  peaks: Float32Array
  start: number
  end: number
  volume: number
  left: number
  right: number
  pixels: number
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  // Only draw the window intersecting the viewport and its overscan margin.
  // The bitmap cap is independent of the duration and zoom of the timeline.
  const width = Math.min(4096, Math.max(1, Math.round(pixels * (devicePixelRatio || 1))))
  useLayoutEffect(() => {
    const c = ref.current!
    const g = c.getContext('2d')
    if (!g) return
    const h = c.height
    g.clearRect(0, 0, width, h)
    g.fillStyle = 'white'
    const unit = (peaks.length * (end - start) * (right - left)) / width
    const from = peaks.length * (start + (end - start) * left)
    for (let i = 0; i < width; i++) {
      let sample = 0
      const at = Math.floor(from + i * unit)
      const last = Math.max(at + 1, Math.floor(from + (i + 1) * unit))
      for (let j = at; j < last && j < peaks.length; j++) sample = Math.max(sample, peaks[j] || 0)
      const amp = Math.min(1, sample * volume)
      const d = Math.round(amp * (h - 2))
      g.fillRect(i, (h - d) >> 1, 1, d)
    }
  }, [peaks, start, end, volume, left, right, width])
  return (
    <canvas
      aria-hidden="true"
      width={width}
      height={58}
      ref={ref}
      className="tl-wave"
      style={{ left: left * 100 + '%', width: (right - left) * 100 + '%' }}
    />
  )
})
