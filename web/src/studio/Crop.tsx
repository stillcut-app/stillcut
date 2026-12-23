import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, RefreshCcw, X } from 'lucide-react'
import type { Rect } from '../engine/model'
import { clamp } from './edit'

interface Props {
  toolbox: HTMLElement
  initial: Rect
  width: number
  height: number
  onApply: (r: Rect) => void
  onCancel: () => void
}
export function Crop({ initial, width, height, onApply, onCancel, toolbox }: Props) {
  const [box, setBox] = useState(initial)
  const region = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    region.current?.focus({ preventScroll: true })
  }, [])
  const move = useRef<((x: number, y: number) => void) | undefined>(undefined)
  function resize(axis: 'width' | 'height', n: number) {
    const position = axis === 'width' ? 'x' : 'y'
    const size = axis === 'width' ? width : height
    const fraction = clamp(Math.round(n), Math.min(3, size), size) / size
    setBox(old => ({
      ...old,
      [position]: Math.min(old[position], 1 - fraction),
      [axis]: fraction,
    }))
  }
  function start(e: PointerEvent<HTMLDivElement>) {
    e.preventDefault()
    e.stopPropagation()
    region.current?.focus({ preventScroll: true })
    const base = e.currentTarget.getBoundingClientRect()
    const direction = (e.target as HTMLElement).dataset.handle
    const px = clamp((e.clientX - base.left) / base.width, 0, 1),
      py = clamp((e.clientY - base.top) / base.height, 0, 1)
    const mx = Math.min(0.08, Math.max(3 / width, 12 / base.width)),
      my = Math.min(0.08, Math.max(3 / height, 12 / base.height))
    e.currentTarget.setPointerCapture(e.pointerId)
    move.current = (x, y) => {
      const u = clamp((x - base.left) / base.width, 0, 1),
        v = clamp((y - base.top) / base.height, 0, 1)
      if (!direction) {
        if (Math.abs(u - px) > mx && Math.abs(v - py) > my)
          setBox({
            x: Math.min(u, px),
            y: Math.min(v, py),
            width: Math.abs(u - px),
            height: Math.abs(v - py),
          })
      } else if (direction === 'move') {
        setBox({
          ...box,
          x: clamp(box.x + u - px, 0, 1 - box.width),
          y: clamp(box.y + v - py, 0, 1 - box.height),
        })
      } else {
        const left = direction.includes('w') ? clamp(u, 0, box.x + box.width - mx) : box.x
        const right = direction.includes('e') ? clamp(u, box.x + mx, 1) : box.x + box.width
        const top = direction.includes('n') ? clamp(v, 0, box.y + box.height - my) : box.y
        const bottom = direction.includes('s') ? clamp(v, box.y + my, 1) : box.y + box.height
        setBox({ x: left, y: top, width: right - left, height: bottom - top })
      }
    }
  }
  return (
    <div
      className="crop-area"
      onPointerDown={start}
      onPointerMove={e => move.current?.(e.clientX, e.clientY)}
      onLostPointerCapture={() => (move.current = undefined)}
      onDoubleClick={() => onApply(box)}
      role="group"
      aria-label="Crop selection"
    >
      <div
        className="crop-box"
        ref={region}
        tabIndex={0}
        role="group"
        aria-label="Move crop with the arrow keys. Hold Shift to move ten pixels."
        aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Enter"
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault()
            onApply(box)
            return
          }
          const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')
          const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp')
          if (!dx && !dy) return
          event.preventDefault()
          const step = event.shiftKey ? 10 : 1
          setBox(old => ({
            ...old,
            x: clamp(old.x + (dx * step) / width, 0, 1 - old.width),
            y: clamp(old.y + (dy * step) / height, 0, 1 - old.height),
          }))
        }}
        style={{
          left: box.x * 100 + '%',
          top: box.y * 100 + '%',
          width: box.width * 100 + '%',
          height: box.height * 100 + '%',
        }}
        data-handle="move"
      >
        {['ne', 'nw', 'sw', 'se', 'n', 'w', 's', 'e'].map(d => (
          <span
            data-handle={d}
            key={d}
            style={{
              cursor: d + '-resize',
              left: d.includes('e') ? '100%' : d.includes('w') ? 0 : '50%',
              top: d.includes('s') ? '100%' : d.includes('n') ? 0 : '50%',
            }}
          />
        ))}
      </div>
      {createPortal(
        <div
          className="crop-actions"
          onPointerDown={e => e.stopPropagation()}
          onDoubleClick={e => e.stopPropagation()}
        >
          <button type="button" onClick={onCancel} title="Cancel crop" aria-label="Cancel crop">
            <X size={17} />
            <span>Cancel</span>
          </button>
          <button
            type="button"
            onClick={() => setBox({ x: 0, y: 0, width: 1, height: 1 })}
            aria-label="Reset crop"
            title="Reset crop"
          >
            <RefreshCcw size={15} />
          </button>
          <div className="crop-size">
            <Dimension
              label="Crop width"
              value={Math.round(width * box.width)}
              max={width}
              set={n => resize('width', n)}
            />
            ×
            <Dimension
              label="Crop height"
              value={Math.round(height * box.height)}
              max={height}
              set={n => resize('height', n)}
            />
            <span>px</span>
          </div>
          <button
            type="button"
            className="btn primary"
            onClick={() => onApply(box)}
            aria-label="Apply crop"
            title="Apply crop"
          >
            <Check size={17} />
            <span>Apply crop</span>
          </button>
        </div>,
        toolbox,
      )}
    </div>
  )
}

function Dimension({
  label,
  value,
  max,
  set,
}: {
  label: string
  value: number
  max: number
  set: (n: number) => void
}) {
  const [draft, change] = useState<string>()
  return (
    <input
      aria-label={label}
      title={label + ' in pixels'}
      value={draft ?? value}
      type="number"
      inputMode="numeric"
      min={Math.min(max, 3)}
      max={max}
      step={1}
      onFocus={e => e.currentTarget.select()}
      onChange={e => {
        const { valueAsNumber, value } = e.currentTarget
        change(value)
        if (Number.isFinite(valueAsNumber) && valueAsNumber > 0) set(valueAsNumber)
      }}
      onBlur={() => change(undefined)}
      onKeyDown={e => {
        if (e.key === 'Enter') {
          e.preventDefault()
          e.currentTarget.blur()
        }
      }}
    />
  )
}
