import { useLayoutEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { clamp } from './region'

// Only resample a 15×15 patch once per refresh. Never read the user's
// pixels back to JavaScript and never use this canvas in an export.
export function useLoupe(
  source: RefObject<HTMLImageElement | null>,
  enabled: boolean,
  bounds: { x: number; y: number; width: number; height: number },
) {
  const box = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const label = useRef<HTMLSpanElement>(null)
  const frame = useRef(0)
  const point = useRef<[number, number]>([0, 0])

  function hide() {
    cancelAnimationFrame(frame.current)
    frame.current = 0
    if (box.current) box.current.hidden = true
  }
  useLayoutEffect(() => hide, [enabled, bounds.x, bounds.y, bounds.width, bounds.height])
  function move(clientX: number, clientY: number) {
    if (!enabled || !source.current || !box.current) return
    point.current[0] = clientX
    point.current[1] = clientY
    if (frame.current) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      const root = box.current,
        img = source.current
      if (!root || !img?.naturalWidth) return
      const [x, y] = point.current
      // The stage already knows its letterboxed bounds. Reading layout
      // again after the crosshair writes forces a flush on every frame.
      if (!bounds.width || !bounds.height) return hide()
      const px = clamp(
        Math.round(((x - bounds.x) * img.naturalWidth) / bounds.width),
        0,
        img.naturalWidth - 1,
      )
      const py = clamp(
        Math.round(((y - bounds.y) * img.naturalHeight) / bounds.height),
        0,
        img.naturalHeight - 1,
      )
      const tile = canvas.current?.getContext('2d', { alpha: false })
      if (!tile || !label.current) return
      tile.imageSmoothingEnabled = false
      tile.fillStyle = '#252935'
      tile.fillRect(0, 0, 15, 15)
      tile.drawImage(img, px - 7, py - 7, 15, 15, 0, 0, 15, 15)
      label.current.textContent = px + ' · ' + py
      const left = x + 143 < window.innerWidth ? x + 24 : x - 132
      // Flip away from the hint and from whichever corner the user is dragging.
      const top = y + 170 < window.innerHeight ? y + 22 : y - 156
      root.style.transform = 'translate3d(' + Math.round(left) + 'px,' + Math.round(top) + 'px,0)'
      root.hidden = false
    })
  }
  return {
    hide,
    move,
    view: enabled ? (
      <div ref={box} aria-hidden="true" className="sc-loupe" hidden>
        <div>
          <canvas ref={canvas} width={15} height={15} />
        </div>
        <span ref={label} />
      </div>
    ) : null,
  }
}
