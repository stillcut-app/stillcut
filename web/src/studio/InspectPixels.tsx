import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { Check, Copy, Pipette, Ruler, Scan } from 'lucide-react'
import { outputSize } from '../engine/geometry'
import type { Media, Point, Project, Size } from '../engine/model'
import { Renderer } from '../engine/renderer'
import { copy } from '../platform'
import { Dialog, ErrorText, IconButton, Options, Spinner } from '../ui'
import {
  cells,
  fitSheet,
  inside,
  loupePixel,
  markerAt,
  measure,
  nudge,
  pixelAt,
  pixelColor,
  radius,
  type Endpoint,
  type Instrument,
} from './pixels'
import './pixels.css'

type Selection = { a: Point; b: Point; active: Endpoint }
type Drag = { pointer: number; endpoint: Endpoint; start: Point; fresh: boolean }
const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y
const noPixels = 'Could not render these pixels. Close the inspector and try a smaller image.'

function Coordinate({
  axis,
  value,
  max,
  change,
}: {
  axis: 'X' | 'Y'
  value: number
  max: number
  change: (n: number) => void
}) {
  const [draft, type] = useState<string>()
  return (
    <label>
      {axis}
      <input
        type="number"
        inputMode="numeric"
        min={0}
        step={1}
        max={max}
        value={draft ?? value}
        aria-label={axis + ' coordinate'}
        onFocus={e => e.currentTarget.select()}
        onChange={e => {
          const { value, valueAsNumber } = e.currentTarget
          type(value)
          if (Number.isFinite(valueAsNumber)) change(valueAsNumber)
        }}
        onBlur={() => type(undefined)}
        onKeyDown={e => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
      />
    </label>
  )
}

function Markers({
  size,
  sheet,
  selection,
  tool,
}: {
  size: Size
  sheet: Size
  selection: Selection
  tool: Instrument
}) {
  const a = markerAt(selection.a, size, sheet)
  const b = markerAt(selection.b, size, sheet)
  const here = selection.active === 'a' ? a : b
  const other = selection.active === 'b' ? a : b
  const shape = measure(selection.a, selection.b)
  const kx = sheet.width / size.width,
    ky = sheet.height / size.height
  const edge =
    tool === 'ruler' ? (
      <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
    ) : (
      <rect x={shape.left * kx} y={shape.top * ky} width={shape.width * kx} height={shape.height * ky} />
    )
  return (
    <svg className="pi-marks" width="100%" height="100%" aria-hidden="true" fill="none">
      {tool !== 'color' && (
        <>
          <g stroke="rgba(0,0,0,.7)" strokeWidth="3.5">
            {edge}
          </g>
          <g stroke="#fff" strokeWidth="2" fill={tool === 'rectangle' ? '#118cec25' : 'none'}>
            {edge}
          </g>
          <circle cx={other.x} cy={other.y} r="5" fill="#121318" stroke="white" strokeWidth="2" />
        </>
      )}
      <g transform={'translate(' + here.x + ',' + here.y + ')'}>
        <circle r="6.5" stroke="#15151c" strokeWidth="4" />
        <circle r="6.5" stroke="white" strokeWidth="2" />
        {tool === 'color' ? (
          <path d="M0 -16 V-9 M0 16 V9 M9 0 H16 M-16 0 H-9" stroke="#fff" strokeWidth="2" />
        ) : (
          <circle r="4" fill="#098fe8" />
        )}
      </g>
    </svg>
  )
}

export default function InspectPixels({
  media,
  doc,
  time,
  close,
}: {
  media: Media
  doc: Project
  time: number
  close: () => void
}) {
  const size = outputSize(media, doc)
  const center = { x: Math.floor(size.width / 2), y: Math.floor(size.height / 2) }
  const stage = useRef<HTMLDivElement>(null)
  const surface = useRef<HTMLCanvasElement>(null)
  const lens = useRef<HTMLCanvasElement>(null)
  const drag = useRef<Drag | null>(null)
  const waiting = useRef(false)
  const pinned = useRef(false)
  const [sheet, fit] = useState<Size>({ width: 1, height: 1 })
  const [tool, switchTo] = useState<Instrument>('color')
  const [selection, select] = useState<Selection>({ a: center, b: center, active: 'b' })
  const [color, sample] = useState<ReturnType<typeof pixelColor>>()
  const [ready, loaded] = useState(false)
  const [error, fail] = useState('')
  const [copyError, warn] = useState('')
  const [copied, mark] = useState('')
  const point = selection[selection.active]
  const shape = measure(selection.a, selection.b)
  const distance = tool === 'ruler' ? shape.distance : shape.dimensions
  const measuring = tool !== 'color'

  useLayoutEffect(() => {
    const area = stage.current!
    const resize = () =>
      fit(
        fitSheet(
          { width: size.width, height: size.height },
          { width: area.clientWidth, height: area.clientHeight },
        ),
      )
    const observer = new ResizeObserver(resize)
    observer.observe(area)
    return () => observer.disconnect()
  }, [size.width, size.height])

  // Draw only the flattened PNG composition. Sampling the scaled project preview
  // would give interpolated colors. Reading the source would bypass masks.
  useEffect(() => {
    const canvas = surface.current!
    canvas.width = size.width
    canvas.height = size.height
    const renderer = new Renderer(canvas)
    let active = true
    loaded(false)
    sample(undefined)
    fail('')
    async function draw() {
      if (!canvas.getContext('2d', { willReadFrequently: true })) throw new Error(noPixels)
      await renderer.prepare(doc)
      if (!active) return
      renderer.draw(media, media.element, doc, time)
      loaded(true)
    }
    void draw()
      .catch(() => {
        if (active) fail(noPixels)
      })
      .finally(() => renderer.dispose())
    return () => {
      active = false
      renderer.dispose()
      canvas.width = canvas.height = 0
    }
  }, [media, doc, time, size.width, size.height])

  useLayoutEffect(() => {
    if (ready && !surface.current!.closest('dialog')?.querySelector('.pi-tools:focus-within')) {
      surface.current!.focus({ preventScroll: true })
    }
  }, [ready])

  useLayoutEffect(() => {
    if (!ready) return
    const image = surface.current!.getContext('2d')
    const grid = lens.current!.getContext('2d')
    try {
      if (!image || !grid) throw new Error(noPixels)
      const block = image.getImageData(point.x - radius, point.y - radius, cells, cells)
      grid.putImageData(block, 0, 0)
      const offset = (radius * cells + radius) * 4
      sample(pixelColor(block.data.subarray(offset, offset + 4)))
    } catch {
      fail(noPixels)
      loaded(false)
      sample(undefined)
    }
  }, [ready, point.x, point.y])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => mark(''), 1600)
    return () => window.clearTimeout(timer)
  }, [copied])

  function activate(next: Instrument) {
    drag.current = null
    waiting.current = false
    pinned.current = true
    if (!measuring || next === 'color') select({ a: point, b: point, active: 'b' })
    switchTo(next)
    warn('')
  }

  function move(p: Point, endpoint: Endpoint = selection.active) {
    select(previous =>
      same(previous[endpoint], p) && endpoint === previous.active
        ? previous
        : { ...previous, [endpoint]: p, active: endpoint },
    )
  }
  function adjust(p: Point) {
    pinned.current = true
    waiting.current = false
    move(inside(p, size))
  }
  function onKey(e: KeyboardEvent<HTMLElement>) {
    if (!ready || e.altKey || e.ctrlKey || e.metaKey) return
    const step = nudge(point, size, e.key, e.shiftKey)
    if (step) {
      e.preventDefault()
      adjust(step)
    } else if (measuring && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault()
      select({ a: point, b: point, active: 'b' })
      waiting.current = true
    }
  }
  function pixel(e: PointerEvent<HTMLCanvasElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    return pixelAt(size, box, e.clientX - box.left, e.clientY - box.top)
  }
  function start(e: PointerEvent<HTMLCanvasElement>) {
    if (!ready || e.button !== 0 || !e.isPrimary || drag.current) return
    e.currentTarget.focus({ preventScroll: true })
    e.currentTarget.setPointerCapture(e.pointerId)
    pinned.current = true
    const start = pixel(e)
    let endpoint: Endpoint = 'b',
      fresh = false
    if (measuring && !waiting.current) {
      const cursor = markerAt(start, size, sheet)
      function near(p: Point) {
        const c = markerAt(p, size, sheet)
        return Math.hypot(c.x - cursor.x, c.y - cursor.y)
      }
      const da = near(selection.a),
        db = near(selection.b)
      if (same(selection.a, selection.b) || Math.min(da, db) > (e.pointerType === 'touch' ? 16 : 9))
        fresh = true
      else if (da < db) endpoint = 'a'
    }
    waiting.current = false
    drag.current = { pointer: e.pointerId, endpoint, start, fresh }
    if (fresh) select({ a: start, b: start, active: 'b' })
    else move(start, endpoint)
  }
  function track(e: PointerEvent<HTMLCanvasElement>) {
    if (!ready) return
    if (drag.current?.pointer === e.pointerId) move(pixel(e), drag.current.endpoint)
    else if (!measuring && !pinned.current && e.pointerType === 'mouse') move(pixel(e))
  }
  function end(e: PointerEvent<HTMLCanvasElement>) {
    const gesture = drag.current
    if (!gesture || gesture.pointer !== e.pointerId) return
    const target = pixel(e)
    move(target, gesture.endpoint)
    waiting.current = gesture.fresh && same(target, gesture.start)
    drag.current = null
  }

  async function send(text: string) {
    try {
      await copy(text)
      mark(text)
      warn('')
    } catch {
      warn('Clipboard unavailable. Select the value and copy it manually.')
    }
  }
  function readout(label: string, value: string, text = value) {
    return (
      <div className="pi-readout">
        <div>
          <span>{label}</span>
          <output aria-label={label + ' value'} aria-live="off">
            {text}
          </output>
        </div>
        <IconButton label={'Copy ' + label} onClick={() => void send(value)}>
          {copied === value ? <Check size={16} /> : <Copy size={15} />}
        </IconButton>
      </div>
    )
  }
  return (
    <Dialog title="Inspect pixels" className="st-pixels" onClose={close}>
      <Options<Instrument>
        label="Pixel tool"
        className="pi-tools"
        value={tool}
        onChange={activate}
        options={[
          {
            id: 'color',
            content: (
              <>
                <Pipette size={14} />
                Color
              </>
            ),
          },
          {
            id: 'ruler',
            content: (
              <>
                <Ruler size={14} />
                Ruler
              </>
            ),
          },
          {
            id: 'rectangle',
            content: (
              <>
                <Scan size={14} />
                Rectangle
              </>
            ),
          },
        ]}
      />
      <div className="pi-body">
        <div className="pi-frame">
          <div className="pi-stage" ref={stage}>
            <div
              className="pi-sheet"
              style={{ width: sheet.width, height: sheet.height, visibility: ready ? 'visible' : 'hidden' }}
            >
              <canvas
                ref={surface}
                role="group"
                tabIndex={0}
                aria-label="Screenshot pixels"
                aria-describedby="pi-help"
                aria-keyshortcuts="ArrowLeft ArrowRight ArrowDown ArrowUp Enter"
                onPointerDown={start}
                onPointerMove={track}
                onPointerUp={end}
                onLostPointerCapture={e => {
                  if (drag.current?.pointer === e.pointerId) drag.current = null
                }}
                onKeyDown={onKey}
              />
              {ready && <Markers size={size} sheet={sheet} selection={selection} tool={tool} />}
            </div>
            {!ready && !error && (
              <div className="pi-loading" role="status">
                <Spinner /> Rendering image…
              </div>
            )}
            <ErrorText error={error} />
          </div>
        </div>
        <div className="pi-panel">
          <div className="pi-lens">
            <canvas width={cells} height={cells} ref={lens} aria-hidden="true" />
            <button
              type="button"
              className="pi-grid"
              aria-label="Pick a nearby pixel"
              disabled={!color}
              onKeyDown={onKey}
              onClick={e => {
                if (!e.detail) return surface.current?.focus()
                const box = e.currentTarget.getBoundingClientRect()
                const cell = pixelAt(
                  { width: cells, height: cells },
                  box,
                  e.clientX - box.left,
                  e.clientY - box.top,
                )
                adjust(loupePixel(point, size, cell))
              }}
            />
          </div>
          <div className="pi-settings">
            {measuring && (
              <Options<Endpoint>
                label="Move point"
                className="pi-endpoints"
                options={[
                  { id: 'a', content: 'Start' },
                  { id: 'b', content: 'End' },
                ]}
                value={selection.active}
                onChange={active => {
                  waiting.current = false
                  select({ ...selection, active })
                }}
              />
            )}
            {color && (
              <>
                <div className="pi-coordinates">
                  <Coordinate
                    axis="X"
                    value={point.x}
                    max={size.width - 1}
                    change={x => adjust({ ...point, x })}
                  />
                  <Coordinate
                    axis="Y"
                    value={point.y}
                    max={size.height - 1}
                    change={y => adjust({ ...point, y })}
                  />
                </div>
                {measuring ? (
                  <>
                    {readout(tool === 'ruler' ? 'Distance' : 'Size', distance)}
                    <span className="pi-deltas">
                      Δx {shape.dx} · Δy {shape.dy}
                    </span>
                  </>
                ) : (
                  <>
                    <div className="pi-color">
                      <i className="pi-swatch">
                        <i style={{ background: color.hex }} />
                      </i>
                      {readout('HEX', color.hex)}
                    </div>
                    {readout('RGB', color.rgb, color.values)}
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      <div className="pi-bottom">
        <p id="pi-help">
          {measuring ? 'Drag or tap two pixels. Enter sets the start.' : 'Click or drag to pick a color.'} Use
          arrow keys for fine adjustments.
        </p>
        <span>
          {size.width} × {size.height} px
        </span>
      </div>
      <div role="status" className="sr-only">
        {copied && 'Copied ' + copied}
      </div>
      <ErrorText error={copyError} />
    </Dialog>
  )
}
