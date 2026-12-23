import { useRef, useState, type PointerEvent, type KeyboardEvent, type CSSProperties } from 'react'
import {
  ArrowUpRight,
  Check,
  Copy,
  MousePointer2,
  MoveUpRight,
  Undo2,
  Square,
  Pen,
  Download,
} from 'lucide-react'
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
type Gesture = { action: string; p: Pair; original: History; id: number; path: Pair[] }
const clamp = (v: number, lo: number, hi: number) => Math.round(Math.max(lo, Math.min(v, hi)))
const tools = [
  ['move', MousePointer2, 'Move selection'],
  ['arrow', MoveUpRight, 'Draw an arrow'],
  ['box', Square, 'Draw a rectangle'],
  ['pen', Pen, 'Draw freehand'],
] as const
const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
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
  const [dragging, setDragging] = useState(false)
  const [copied, confirm] = useState(false)
  const [x, y, width, height] = doc.area
  const gesture = useRef<Gesture | null>(null)
  const toast = useToast()
  const remember = (data: History) => {
    history.current.push(data)
    if (history.current.length > 40) history.current.shift()
  }
  function undo() {
    if (gesture.current) return
    const prior = history.current.pop()
    if (prior) update(prior)
  }
  function point(e: PointerEvent<HTMLDivElement>): Pair {
    const rect = e.currentTarget.getBoundingClientRect()
    return [
      clamp(((e.clientX - rect.left) * W) / rect.width, 0, W),
      clamp(((e.clientY - rect.top) * H) / rect.height, 0, H),
    ]
  }
  function start(e: PointerEvent<HTMLDivElement>) {
    if (gesture.current || e.button !== 0) return
    const action = (e.target as HTMLElement).dataset.handle || mode
    if (!['move', ...handles].includes(action) && doc.marks.length === 30) {
      toast('Open the editor to add more annotations.', 'info')
      return
    }
    const p = point(e)
    e.currentTarget.setPointerCapture(e.pointerId)
    gesture.current = { p, action, original: doc, id: e.pointerId, path: [p] }
    setDragging(true)
    e.preventDefault()
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current
    if (!g || g.id !== e.pointerId) return
    const q = point(e)
    const dx = q[0] - g.p[0],
      dy = q[1] - g.p[1]
    if (g.action === 'pen' || g.action === 'arrow' || g.action === 'box') {
      if (Math.abs(dx) + Math.abs(dy) < 5 && g.path.length === 1) return
      if (g.action === 'pen') {
        const last = g.path.at(-1)!
        if (Math.hypot(last[0] - q[0], last[1] - q[1]) >= 5) g.path.push(q)
        if (g.path.length > 150) g.path = g.path.filter((_, i) => !(i % 2))
      } else g.path = [g.p, q]
      update({ ...g.original, marks: [...g.original.marks, { shape: g.action, points: [...g.path] }] })
    } else {
      update({ ...g.original, area: change(g.original.area, g.action, dx, dy) })
    }
  }
  function end(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current
    if (!g || e.pointerId !== g.id) return
    if (e.type === 'pointercancel') update(g.original)
    else if (g.original !== doc) {
      remember(g.original)
      update({ ...doc })
    }
    gesture.current = null
    setDragging(false)
  }
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    const dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
    if (!dx && !dy) return
    e.preventDefault()
    remember(doc)
    update({ ...doc, area: change(doc.area, e.shiftKey ? 'se' : 'move', dx * 16, dy * 16) })
  }
  const hash = encodeSelection(doc.area, doc.marks)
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
          </g>
        </svg>
        <div
          className={'area-guide' + (dragging ? ' active' : '')}
          style={{
            left: (x / W) * 100 + '%',
            top: (y / H) * 100 + '%',
            width: (width / W) * 100 + '%',
            height: (height / H) * 100 + '%',
          }}
        >
          <span className="area-readout" style={{ '--tag-y': y < 150 ? '12px' : '-34px' } as CSSProperties}>
            {width} × {height}
          </span>
          {handles.map(h => (
            <i key={h} data-handle={h} />
          ))}
          {!dragging && mode === 'move' && !history.current.length && (
            <MousePointer2 className="demo-cursor" size={30} fill="#11151d" color="white" />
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
            <Icon size={18} fill={key === 'move' ? 'currentColor' : 'none'} />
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
