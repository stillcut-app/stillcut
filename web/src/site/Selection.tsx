import { useEffect, useMemo, useRef, useState, type PointerEvent, type KeyboardEvent } from 'react'
import { ArrowUpRight, Check, Copy, MousePointer2, MoveUpRight, Undo2, Square, Pen, Download } from '../icons'
import {
  encodeSelection,
  initialArea,
  sceneHeight as H,
  sceneWidth as W,
  renderSelection,
  type Area,
  type Mark,
} from './scene'
import { useToast } from '../ui'
import { save } from '../platform'

type History = { area: Area; marks: Mark[] }
type Mode = 'move' | Mark['shape']
type Pair = [number, number]
type Gesture = {
  action: string
  original: History
  id: number
  picture: HTMLDivElement
  p: Pair
  area: Area
  path: Pair[]
  pending: Pair[]
  frame?: number
}
const clamp = (v: number, lo: number, hi: number) => Math.round(Math.max(lo, Math.min(v, hi)))
const tools = [
  ['move', MousePointer2, 'Move selection'],
  ['arrow', MoveUpRight, 'Draw an arrow'],
  ['box', Square, 'Draw a rectangle'],
  ['pen', Pen, 'Draw freehand'],
] as const
const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
function drawing(action: string): action is Mark['shape'] {
  return action === 'arrow' || action === 'box' || action === 'pen'
}
function point(rect: DOMRect, x: number, y: number): Pair {
  return [clamp(((x - rect.left) * W) / rect.width, 0, W), clamp(((y - rect.top) * H) / rect.height, 0, H)]
}
function position([x, y, width, height]: Area) {
  return {
    transform: `translate(${(x / width) * 100}%, ${(y / height) * 100}%)`,
    width: (width / W) * 100 + '%',
    height: (height / H) * 100 + '%',
  }
}
function change(a: Area, action: string, dx: number, dy: number): Area {
  const [x, y, w, h] = a
  if (action === 'move') return [clamp(x + dx, 0, W - w), clamp(y + dy, 0, H - h), w, h]
  const l = action.includes('w') ? clamp(x + dx, 0, x + w - 192) : x
  const t = action.includes('n') ? clamp(y + dy, 0, y + h - 144) : y
  const r = action.includes('e') ? clamp(x + w + dx, x + 192, W) : x + w
  const b = action.includes('s') ? clamp(y + h + dy, y + 144, H) : y + h
  return [l, t, r - l, b - t]
}

export function Selection() {
  const [doc, update] = useState<History>({ area: initialArea, marks: [] })
  const history = useRef<History[]>([])
  const [mode, tool] = useState<Mode>('move')
  const [dragging, setDragging] = useState('')
  const [copied, confirm] = useState(false)
  const [, y, width, height] = doc.area
  const gesture = useRef<Gesture | null>(null)
  const guide = useRef<HTMLDivElement>(null)
  const label = useRef<HTMLSpanElement>(null)
  const line = useRef<SVGPolylineElement>(null)
  const box = useRef<SVGRectElement>(null)
  const toast = useToast()
  useEffect(
    () => () => {
      const frame = gesture.current?.frame
      if (frame !== undefined) cancelAnimationFrame(frame)
      gesture.current = null
    },
    [],
  )
  const remember = (data: History) => {
    history.current.push(data)
    if (history.current.length > 40) history.current.shift()
  }
  function undo() {
    if (gesture.current) return
    const prior = history.current.pop()
    if (prior) update(prior)
  }
  function start(e: PointerEvent<HTMLDivElement>) {
    if (gesture.current || e.button !== 0) return
    const action = (e.target as HTMLElement).dataset.handle || mode
    if (drawing(action) && doc.marks.length === 30) {
      toast('Open the editor to add more annotations.', 'info')
      return
    }
    const picture = e.currentTarget
    const p = point(picture.getBoundingClientRect(), e.clientX, e.clientY)
    picture.setPointerCapture(e.pointerId)
    gesture.current = {
      p,
      action,
      picture,
      original: doc,
      id: e.pointerId,
      path: [p],
      area: doc.area,
      pending: [],
    }
    setDragging(action)
    e.preventDefault()
  }
  function show(area: Area, moving = false) {
    if (!guide.current || !label.current) return
    const [, top, w, h] = area
    const next = position(area)
    const offset = top < 150 ? '12px' : '-34px'
    if (label.current.style.top !== offset) label.current.style.top = offset
    guide.current.style.transform = next.transform
    if (moving) return
    guide.current.style.width = next.width
    guide.current.style.height = next.height
    const text = `${w} × ${h}`
    if (label.current.textContent !== text) label.current.textContent = text
  }
  // Pointer input may arrive much faster than the display. Paint only the
  // live shape per frame, leaving committed SVGs, the Edit URL and history alone.
  function preview(g: Gesture) {
    g.frame = undefined
    if (gesture.current !== g) return
    const rect = g.picture.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const [x, y] = g.p
    const [r, b] = point(rect, ...g.pending.at(-1)!)
    if (g.action === 'pen') {
      for (const sample of g.pending) {
        const q = point(rect, ...sample)
        const last = g.path.at(-1)!
        if (Math.hypot(last[0] - q[0], last[1] - q[1]) >= 5) g.path.push(q)
        if (g.path.length > 150) g.path = g.path.filter((_, i) => !(i % 2))
      }
    } else if (drawing(g.action)) {
      if (Math.abs(r - x) + Math.abs(b - y) >= 5 || g.path.length > 1) g.path = [g.p, [r, b]]
    } else {
      g.area = change(g.original.area, g.action, r - x, b - y)
      show(g.area, g.action === 'move')
    }
    g.pending.length = 0
    if (g.path.length < 2) return
    if (g.action === 'box' && box.current) {
      box.current.setAttribute('x', String(Math.min(x, r)))
      box.current.setAttribute('y', String(Math.min(y, b)))
      box.current.setAttribute('width', String(Math.abs(r - x)))
      box.current.setAttribute('height', String(Math.abs(b - y)))
    } else line.current?.setAttribute('points', g.path.join(' '))
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current
    if (!g || g.id !== e.pointerId) return
    if (g.action === 'pen') {
      for (const p of e.nativeEvent.getCoalescedEvents?.() || []) g.pending.push([p.clientX, p.clientY])
      if (g.pending.length > 256) g.pending = g.pending.slice(-256)
    } else {
      g.pending.length = 0
    }
    g.pending.push([e.clientX, e.clientY])
    if (g.frame === undefined) g.frame = requestAnimationFrame(() => preview(g))
  }
  function end(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current
    if (!g || e.pointerId !== g.id) return
    if (e.type === 'lostpointercapture' && e.target !== e.currentTarget) return
    if (g.frame !== undefined) cancelAnimationFrame(g.frame)
    if (e.type === 'pointerup') {
      // The final sample can arrive before the first animation frame.
      g.pending.push([e.clientX, e.clientY])
      preview(g)
      if (drawing(g.action) && g.path.length > 1) {
        remember(g.original)
        update({ ...g.original, marks: [...g.original.marks, { shape: g.action, points: g.path }] })
      } else if (g.area.some((value, i) => value !== g.original.area[i])) {
        remember(g.original)
        update({ ...g.original, area: g.area })
      }
    } else {
      show(g.original.area)
    }
    gesture.current = null
    setDragging('')
  }
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    const dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
    if (!dx && !dy) return
    e.preventDefault()
    if (gesture.current) return
    remember(doc)
    update({ ...doc, area: change(doc.area, e.shiftKey ? 'se' : 'move', dx * 16, dy * 16) })
  }
  const hash = useMemo(() => encodeSelection(doc.area, doc.marks), [doc])
  async function copy() {
    try {
      const data = renderSelection(hash)
      if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
        try {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': data })])
          confirm(true)
          setTimeout(() => confirm(false), 1700)
          toast('Selection copied')
          return
        } catch {
          /* Save manually if the browser blocks clipboard access. */
        }
      }
      await save(await data, 'Summit crossing')
      toast('Selection downloaded')
    } catch {
      toast('Open your selection in the editor to export it.', true)
    }
  }
  return (
    <div className="selection-demo" data-active={mode}>
      <div
        className="selection-picture"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
        tabIndex={0}
        role="group"
        aria-label="Sample screenshot. Move with arrow keys. Hold Shift to resize."
        onKeyDown={keys}
      >
        <img
          src="/summit.webp"
          fetchPriority="high"
          draggable="false"
          width={W}
          height={H}
          alt="A red gondola crossing a sunny alpine lake"
        />
        <svg className="marks" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
          <defs>
            <marker
              id="arrow-tip"
              markerWidth={5}
              markerHeight={5}
              refX={4.6}
              refY={2.5}
              orient="auto-start-reverse"
            >
              <path
                d="M.6 .8L4.6 2.5L.6 4.2"
                stroke="#fffef6"
                strokeWidth=".85"
                strokeLinejoin="round"
                fill="none"
                strokeLinecap="round"
              />
            </marker>
          </defs>
          <g fill="none" stroke="#fffef6" strokeWidth={12} strokeLinecap="round" strokeLinejoin="round">
            {doc.marks.map(({ shape, points }, index) => {
              const [[l, t], [r, b] = [l, t]] = points
              return shape === 'box' ? (
                <rect
                  key={index}
                  x={Math.min(l, r)}
                  y={Math.min(t, b)}
                  width={Math.abs(l - r)}
                  height={Math.abs(t - b)}
                />
              ) : (
                <polyline
                  key={index}
                  points={points.map(p => p.join(',')).join(' ')}
                  markerEnd={shape === 'arrow' ? 'url(#arrow-tip)' : undefined}
                />
              )
            })}
            {dragging === 'box' && <rect ref={box} />}
            {(dragging === 'pen' || dragging === 'arrow') && (
              <polyline ref={line} markerEnd={dragging === 'arrow' ? 'url(#arrow-tip)' : undefined} />
            )}
          </g>
        </svg>
        <div ref={guide} className={'area-guide' + (dragging ? ' active' : '')} style={position(doc.area)}>
          <span ref={label} className="area-readout" style={{ top: y < 150 ? '12px' : '-34px' }}>
            {`${width} × ${height}`}
          </span>
          {handles.map(h => (
            <i key={h} data-handle={h} />
          ))}
          {!dragging && mode === 'move' && !history.current.length && (
            <MousePointer2
              className="demo-cursor"
              size={30}
              weight="fill"
              color="#11151d"
              stroke="white"
              strokeWidth={17}
              strokeLinejoin="round"
              paintOrder="stroke fill"
            />
          )}
        </div>
      </div>
      <div className="selection-tools" role="group" aria-label="Try screenshot tools">
        {tools.map(([key, Icon, label]) => (
          <button
            type="button"
            className="selection-tool"
            aria-pressed={key === mode}
            key={key}
            title={label}
            aria-label={label}
            onClick={() => tool(key)}
          >
            <Icon size={18} weight={key === 'move' ? 'fill' : 'regular'} />
          </button>
        ))}
        <i />
        <button
          type="button"
          className="selection-tool"
          onClick={undo}
          title="Undo annotation or move"
          aria-label="Undo selection change"
          disabled={!history.current.length}
        >
          <Undo2 size={17} />
        </button>
        <button
          type="button"
          className="selection-tool"
          onClick={copy}
          title="Copy selection"
          aria-label="Copy selection"
        >
          {copied ? <Check size={18} /> : <Copy size={17} />}
        </button>
        <button
          type="button"
          className="selection-tool selection-save"
          onClick={() =>
            void renderSelection(hash)
              .then(data => save(data, 'Summit crossing'))
              .catch(() => toast('Couldn’t download the selection.', true))
          }
          aria-label="Download selection"
          title="Download selection"
        >
          <Download size={17} />
        </button>
        <a className="edit-link" href={'/app?scene' + hash} aria-label="Edit selection">
          Edit <ArrowUpRight size={15} />
        </a>
      </div>
    </div>
  )
}
