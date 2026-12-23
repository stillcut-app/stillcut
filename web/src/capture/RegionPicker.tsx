import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowUpRight,
  Brush,
  CloudUpload,
  Copy,
  Download,
  Highlighter,
  LoaderCircle,
  Maximize,
  MousePointer2,
  PencilLine,
  Redo2,
  RectangleHorizontal,
  Square,
  Type,
  Undo2,
  X,
} from 'lucide-react'
import { box, clamp, drag, full, inBox, normalizedPoint, paint, pixelBox, resize } from './region'
import type { Annotation, Grip, Point, Tool } from './region'
import { asPng, describeError } from './web'
import { mac } from '../platform'
import { presentProgress } from './image-action'
import type { CaptureResult, Region } from './types'
import './region.css'

const tools = [
  ['move', 'Move selection', 'V', MousePointer2],
  ['arrow', 'Arrow', 'A', ArrowUpRight],
  ['box', 'Rectangle', 'R', Square],
  ['pen', 'Pen', 'P', Brush],
  ['marker', 'Highlight', 'H', Highlighter],
  ['redact', 'Hide permanently', 'B', RectangleHorizontal],
  ['text', 'Text', 'T', Type],
] as const
const grips: Grip[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
const colors = ['#ff453a', '#ff9500', '#ffe023', '#22bf72', '#039df6', '#a35aff', '#fff', '#171a22']
type Interaction =
  | { mode: 'select'; a: Point }
  | { mode: 'move'; a: Point; r: Region }
  | { mode: 'resize'; grip: Grip; r: Region }
  | { mode: 'paint'; mark: Annotation }

interface Props {
  src: string
  native: boolean
  video: boolean
  autoUpload: boolean
  result: 'edit' | 'copy' | 'save'
  crosshair: boolean
  dimensionsVisible: boolean
  onCancel: () => void
  onDone: (
    selection: Region,
    blob?: Blob | Promise<Blob>,
    action?: CaptureResult['action'],
  ) => void | Promise<void>
  onError: (message: string) => void
  disclaimer?: string
}

function position(r: Region): CSSProperties {
  return {
    left: r.x * 100 + '%',
    top: r.y * 100 + '%',
    width: r.width * 100 + '%',
    height: r.height * 100 + '%',
  }
}

export function RegionPicker({
  src,
  native,
  video,
  autoUpload,
  result,
  crosshair,
  dimensionsVisible,
  onCancel,
  onDone,
  onError,
  disclaimer,
}: Props) {
  const modal = useRef<HTMLDialogElement>(null)
  const image = useRef<HTMLImageElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const drawToken = useRef(0)
  const toolsRef = useRef<HTMLDivElement>(null)
  const action = useRef<Interaction | null>(null)
  const [dimensions, setDimensions] = useState({ w: 0, h: 0 })
  const [screen, setScreen] = useState({ w: window.innerWidth, h: window.innerHeight })
  const [toolbar, setToolbar] = useState({ w: 574, h: 50 })
  const [selection, setSelection] = useState<Region | null>(null)
  const [tool, setTool] = useState<Tool>('move')
  const [ink, setInk] = useState(colors[0])
  const [palette, setPalette] = useState(false)
  const [history, setHistory] = useState<Annotation[]>([])
  const [future, setFuture] = useState<Annotation[]>([])
  const [pendingText, setPendingText] = useState<Annotation | null>(null)
  const [pending, setPending] = useState<CaptureResult['action'] | 'record'>()
  const locked = useRef(false)
  const busy = pending !== undefined
  const [holding, setHolding] = useState(false)
  const [error, setError] = useState('')
  const aim = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const intent = autoUpload ? 'share' : result
  const shortcut = (key: string) => (mac ? '⌘' : 'Ctrl+') + key
  const modifier = mac ? 'Meta+' : 'Control+'
  const status = {
    copy: 'Preparing image for the clipboard…',
    save: native ? 'Preparing file…' : 'Preparing download…',
    edit: 'Opening editor…',
    share: 'Preparing upload…',
    record: 'Starting recording…',
  }
  const actions = [
    ['copy', 'Copy image', 'Copy', shortcut('C'), Copy, modifier + 'C'],
    ['save', 'Save image', 'Save', shortcut('S'), Download, modifier + 'S'],
    ['edit', 'Edit', 'Edit', 'E', PencilLine, 'E'],
    ['share', 'Upload and copy link', 'Share', '', CloudUpload, undefined],
  ] as const
  const active = actions.find(([id]) => id === intent)!
  const ActiveIcon = active[4]
  const rect = selection && pixelBox(selection, dimensions.w, dimensions.h)
  const ratio = dimensions.w && dimensions.h ? Math.min(screen.w / dimensions.w, screen.h / dimensions.h) : 1
  const fw = dimensions.w * ratio,
    fh = dimensions.h * ratio
  const offsetX = (screen.w - fw) / 2,
    offsetY = (screen.h - fh) / 2
  const usable = selection && selection.width * fw >= 6 && selection.height * fh >= 6
  const center = selection ? offsetX + (selection.x + selection.width * 0.5) * fw : screen.w / 2
  const selTop = selection ? offsetY + selection.y * fh : 0,
    selBottom = selTop + (selection?.height ?? 0) * fh
  const fitsBelow = selBottom + toolbar.h + 22 < screen.h
  const toolTop = fitsBelow
    ? selBottom + 14
    : selTop > toolbar.h + 22
      ? selTop - toolbar.h - 14
      : screen.h - toolbar.h - 12
  const toolLeft = clamp(center - toolbar.w / 2, 8, screen.w - toolbar.w - 8)

  useLayoutEffect(() => {
    const dialog = modal.current!
    dialog.showModal()
    const sync = () => setScreen({ w: dialog.clientWidth, h: dialog.clientHeight })
    const observer = new ResizeObserver(sync)
    observer.observe(dialog)
    sync()
    return () => {
      cancelAnimationFrame(drawToken.current)
      observer.disconnect()
      dialog.close()
    }
  }, [])

  useLayoutEffect(() => {
    const el = toolsRef.current
    if (!el) return
    const resize = () => {
      if (el.offsetWidth) setToolbar({ w: el.offsetWidth, h: el.offsetHeight })
    }
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    resize()
    return () => observer.disconnect()
  }, [usable, holding, pendingText])

  const needsCanvas = !video && (tool !== 'move' || history.length > 0)
  const redraw = useCallback(() => {
    if (!canvas.current || !fw || !fh || !selection) return
    const ctx = canvas.current.getContext('2d')
    if (!ctx) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = Math.round(fw * dpr),
      h = Math.round(fh * dpr)
    if (canvas.current.width !== w || canvas.current.height !== h) {
      canvas.current.width = w
      canvas.current.height = h
    }
    ctx.resetTransform()
    ctx.clearRect(0, 0, w, h)
    ctx.save()
    ctx.scale(w / dimensions.w, h / dimensions.h)
    const { x, y, width, height } = pixelBox(selection, dimensions.w, dimensions.h)
    ctx.beginPath()
    ctx.rect(x, y, width, height)
    ctx.clip()
    for (const mark of history) paint(ctx, mark, dimensions.w, dimensions.h)
    if (action.current?.mode === 'paint') paint(ctx, action.current.mark, dimensions.w, dimensions.h)
    ctx.restore()
  }, [fw, fh, dimensions, selection, history])
  useLayoutEffect(() => {
    if (needsCanvas) redraw()
  }, [redraw, needsCanvas])

  function commit(mark: Annotation) {
    // Never evict earlier redactions when a large screenshot is marked up.
    setHistory(prev => prev.concat(mark))
    setFuture([])
  }
  function finishText() {
    if (!pendingText) return
    const text = field.current?.value.trim()
    if (text) commit({ ...pendingText, text })
    setPendingText(null)
  }
  function undo() {
    if (!history.length) return
    setFuture(prev => prev.concat(history[history.length - 1]))
    setHistory(prev => prev.slice(0, -1))
  }
  function redo() {
    if (!future.length) return
    setHistory(prev => prev.concat(future[future.length - 1]))
    setFuture(prev => prev.slice(0, -1))
  }
  function at(e: ReactPointerEvent) {
    return normalizedPoint(e.clientX, e.clientY, stage.current!.getBoundingClientRect())
  }
  function begin(e: ReactPointerEvent<HTMLDivElement>) {
    if (locked.current || !e.isPrimary || e.button !== 0) return
    setError('')
    setPalette(false)
    e.preventDefault()
    if (pendingText) {
      finishText()
      return
    }
    stage.current?.focus({ preventScroll: true })
    const grip = (e.target as HTMLElement).dataset.grip as Grip | undefined
    const a = at(e)
    const inside = selection && inBox(a, selection)
    const selectedTool = tool
    if (grip && selection) action.current = { mode: 'resize', r: selection, grip }
    else if (inside && selection && selectedTool === 'move')
      action.current = { mode: 'move', a, r: selection }
    else if (inside && selectedTool !== 'move') {
      const mark: Annotation = {
        tool: selectedTool,
        points: [a],
        color: ink,
        thickness: Math.max(1.7, 3.8 / ratio),
      }
      if (selectedTool === 'text') {
        setPendingText(mark)
        return
      }
      action.current = { mode: 'paint', mark }
    } else {
      action.current = { mode: 'select', a }
      setSelection(box(a, a))
    }
    stage.current!.setPointerCapture(e.pointerId)
    setHolding(true)
  }
  function moving(e: ReactPointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || !dimensions.w) return
    const op = action.current
    if (!op) {
      // A moving crosshair shouldn't re-render the tool palette or allocate
      // any bitmap before the user makes a selection.
      if (aim.current) {
        aim.current.hidden = false
        aim.current.style.transform =
          'translate(' + (e.clientX - offsetX) + 'px,' + (e.clientY - offsetY) + 'px)'
      }
      return
    }
    const p = at(e)
    if (op.mode === 'select') setSelection(box(op.a, p))
    if (op.mode === 'move') setSelection(drag(op.a, p, op.r))
    if (op.mode === 'resize') setSelection(resize(p, op.r, op.grip))
    if (op.mode === 'paint') {
      const m = op.mark
      if (m.tool === 'pen') m.points.push(p)
      else m.points[1] = p
      // Keep every sampled pen point, but paint once per display frame.
      if (!drawToken.current)
        drawToken.current = requestAnimationFrame(() => {
          drawToken.current = 0
          redraw()
        })
    }
  }
  function end(e: ReactPointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || !action.current) return
    moving(e)
    const op = action.current
    if (op.mode === 'paint') {
      cancelAnimationFrame(drawToken.current)
      drawToken.current = 0
      commit(op.mark)
    }
    if (op.mode === 'select') {
      const r = box(op.a, at(e))
      if (r.width * fw < 6 || r.height * fh < 6) setSelection(null)
    }
    action.current = null
    if (stage.current?.hasPointerCapture(e.pointerId)) stage.current.releasePointerCapture(e.pointerId)
    setHolding(false)
  }

  async function renderSelection(source: HTMLImageElement, rect: Region, defer: boolean) {
    if (defer && rect.width * rect.height >= 1024 * 1024) await presentProgress()
    const out = document.createElement('canvas')
    try {
      out.width = rect.width
      out.height = rect.height
      const ctx = out.getContext('2d')
      if (!ctx) throw new Error('Try a smaller selection.')
      ctx.drawImage(source, rect.x, rect.y, rect.width, rect.height, 0, 0, out.width, out.height)
      ctx.translate(-rect.x, -rect.y)
      for (const mark of history) paint(ctx, mark, dimensions.w, dimensions.h)
      return await asPng(out)
    } finally {
      out.width = out.height = 0
    }
  }

  async function accept(requested?: CaptureResult['action']) {
    if (
      !usable ||
      !selection ||
      !rect ||
      !image.current ||
      locked.current ||
      holding ||
      action.current ||
      pendingText
    )
      return
    // Lock synchronously. A second shortcut or double-click can precede the
    // next React commit. Keep a default auto-upload subject to the consent check.
    locked.current = true
    const target = video ? 'record' : (requested ?? intent)
    stage.current?.focus({ preventScroll: true })
    setPending(target)
    setPalette(false)
    setError('')
    try {
      if (video) return await onDone(selection)
      if (!native && target === 'copy') {
        // Start drawing before the controller revokes the frozen frame URL.
        // Pass a promise so clipboard.write happens in the original click.
        const png = renderSelection(image.current, rect, false)
        await Promise.all([onDone(selection, png, 'copy'), png])
        return
      }
      const file = await renderSelection(image.current, rect, true)
      if (modal.current?.open) await onDone(selection, file, requested)
    } catch (reason) {
      if (!modal.current?.open) return
      locked.current = false
      setPending(undefined)
      setError(describeError(reason) || 'Couldn’t prepare this image. Try again.')
      stage.current?.focus({ preventScroll: true })
    }
  }

  function cancel() {
    if (locked.current) return
    locked.current = true
    onCancel()
  }

  function key(e: React.KeyboardEvent<HTMLDialogElement>) {
    if (e.target === field.current || e.nativeEvent.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (palette) setPalette(false)
      else cancel()
      return
    }
    const cmd = e.metaKey || e.ctrlKey
    const k = e.key.toLowerCase()
    if (
      locked.current ||
      holding ||
      (e.repeat && (k === 'enter' || k === 'e' || (cmd && (k === 'c' || k === 's'))))
    ) {
      if ((cmd && ['a', 's', 'c', 'z'].includes(k)) || k === 'enter' || k === ' ') {
        e.preventDefault()
        e.stopPropagation()
      }
      return
    }
    if (cmd && k === 'a') {
      setSelection(full)
      stage.current?.focus({ preventScroll: true })
    } else if (!cmd && !e.altKey && k === 'enter' && !(e.target instanceof HTMLButtonElement)) void accept()
    else if (cmd && !video && k === 'z') {
      if (e.shiftKey) redo()
      else undo()
    } else if (cmd && !video && k === 's') void accept('save')
    else if (cmd && !video && k === 'c') void accept('copy')
    else if (!cmd && !e.altKey && !video && k === 'e') void accept('edit')
    else if (!cmd && k.startsWith('arrow') && selection) {
      const step = e.shiftKey ? 10 : 1
      const x = ((k === 'arrowleft' ? -1 : k === 'arrowright' ? 1 : 0) * step) / dimensions.w
      const y = ((k === 'arrowup' ? -1 : k === 'arrowdown' ? 1 : 0) * step) / dimensions.h
      setSelection(
        e.altKey
          ? {
              ...selection,
              width: clamp(selection.width + x, Math.min(6 / fw, 1 - selection.x), 1 - selection.x),
              height: clamp(selection.height + y, Math.min(6 / fh, 1 - selection.y), 1 - selection.y),
            }
          : drag({ x: 0, y: 0 }, { x, y }, selection),
      )
    } else if (!cmd && !video) {
      const shortcut = tools.find(t => t[2].toLowerCase() === k)
      if (!shortcut) return
      setTool(shortcut[0])
    } else return
    e.preventDefault()
    e.stopPropagation()
  }

  return createPortal(
    <dialog
      ref={modal}
      className="sc-region"
      aria-label="Select a region"
      onKeyDown={key}
      onCancel={e => {
        e.preventDefault()
        cancel()
      }}
    >
      <div
        className="sc-region-stage"
        tabIndex={0}
        role="group"
        aria-label="Capture area"
        aria-description={
          'Press ' +
          shortcut('A') +
          ' to select all. Arrows move the area. Hold Alt to resize or Shift for larger steps. Enter confirms and Escape cancels.' +
          (video ? '' : ' ' + shortcut('C') + ' copies. ' + shortcut('S') + ' saves. E opens the editor.')
        }
        ref={stage}
        style={{ width: fw, height: fh, left: offsetX, top: offsetY }}
        onPointerDown={begin}
        onPointerMove={moving}
        onPointerUp={end}
        onPointerCancel={end}
        onDoubleClick={() => {
          if (tool === 'move' && usable) void accept()
        }}
      >
        <img
          crossOrigin="anonymous"
          src={src}
          ref={image}
          alt=""
          draggable={false}
          onLoad={e => setDimensions({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          onError={() => onError('Couldn’t load the preview. Check access to your screen and try again.')}
        />
        {!selection && <div className="sc-region-shade" />}
        {selection && (
          <>
            {needsCanvas && <canvas ref={canvas} />}
            <div
              className="sc-region-select"
              style={{
                ...position(selection),
                cursor: tool === 'move' ? 'move' : tool === 'text' ? 'text' : 'crosshair',
              }}
            >
              {grips.map(grip => (
                <span data-grip={grip} key={grip} />
              ))}
            </div>
          </>
        )}
        {crosshair && !selection && <div className="sc-region-aim" ref={aim} hidden />}
      </div>
      {!dimensions.w && <LoaderCircle className="sc-region-spin" size={24} />}
      {dimensions.w > 0 && !usable && !holding && (
        <div className="sc-region-hint">
          <span>{video ? 'Drag to select a recording area' : 'Drag to select an area'}</span>
          <button
            onClick={() => {
              setSelection(full)
              stage.current?.focus({ preventScroll: true })
            }}
            title={'Select all (' + shortcut('A') + ')'}
            aria-label="Select all"
            aria-keyshortcuts={modifier + 'A'}
          >
            <Maximize />
          </button>
          <button onClick={cancel} title="Cancel (Esc)" aria-label="Cancel" aria-keyshortcuts="Escape">
            <X />
          </button>
        </div>
      )}
      {dimensionsVisible && rect && selection && (usable || holding) && (
        <div
          className="sc-region-size"
          aria-live={holding ? 'off' : 'polite'}
          style={{
            left: clamp(center, 64, screen.w - 64),
            top: clamp(selTop - 35, 8, screen.h - 32),
          }}
        >
          {rect.width} × {rect.height}
        </div>
      )}
      {usable && !holding && !pendingText && (
        <div
          className="sc-region-toolbar"
          ref={toolsRef}
          style={{ top: toolTop, left: toolLeft }}
          aria-busy={busy}
          role="group"
          aria-label="Selection controls"
        >
          {!video && (
            <div className="sc-region-group">
              {tools.map(([id, label, hotkey, Icon]) => (
                <button
                  key={id}
                  type="button"
                  aria-label={label}
                  aria-keyshortcuts={hotkey}
                  aria-pressed={tool === id}
                  title={label + ' (' + hotkey + ')'}
                  disabled={busy}
                  onClick={() => {
                    setTool(id)
                    setPalette(false)
                  }}
                >
                  <Icon {...(id === 'redact' ? { fill: 'currentColor' } : {})} />
                </button>
              ))}
              <button
                className="sc-region-ink"
                title="Ink color"
                aria-label="Ink color"
                disabled={busy}
                aria-expanded={palette}
                onClick={() => setPalette(!palette)}
              >
                <i style={{ background: ink }} />
              </button>
              {palette && (
                <div
                  className="sc-region-palette"
                  style={toolTop > 92 ? { bottom: 'calc(100% + 6px)' } : { top: 'calc(100% + 6px)' }}
                >
                  {colors.map(color => (
                    <button
                      key={color}
                      type="button"
                      aria-label={'Color ' + color}
                      aria-pressed={ink === color}
                      onClick={() => {
                        setInk(color)
                        setPalette(false)
                      }}
                    >
                      <i style={{ background: color }} />
                    </button>
                  ))}
                </div>
              )}
              <button
                disabled={busy || !history.length}
                onClick={undo}
                title={'Undo (' + shortcut('Z') + ')'}
                aria-keyshortcuts={modifier + 'Z'}
                aria-label="Undo"
              >
                <Undo2 />
              </button>
              <button
                disabled={busy || !future.length}
                onClick={redo}
                title={'Redo (' + shortcut(mac ? '⇧Z' : 'Shift+Z') + ')'}
                aria-keyshortcuts={modifier + 'Shift+Z'}
                aria-label="Redo"
              >
                <Redo2 />
              </button>
            </div>
          )}
          <div className="sc-region-group">
            <button
              type="button"
              onClick={cancel}
              disabled={busy}
              title="Cancel (Esc)"
              aria-label="Cancel"
              aria-keyshortcuts="Escape"
            >
              <X />
            </button>
            {!video &&
              actions
                .filter(([id]) => id !== intent)
                .map(([id, label, , hotkey, Icon, key]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => void accept(id)}
                    disabled={busy}
                    aria-busy={pending === id}
                    aria-keyshortcuts={key}
                    aria-label={label}
                    title={hotkey ? label + ' (' + hotkey + ')' : label}
                  >
                    {pending === id ? <LoaderCircle className="sc-region-spin" /> : <Icon />}
                  </button>
                ))}
            <button
              type="button"
              className="sc-region-primary"
              onClick={() => void accept()}
              disabled={busy}
              title={
                (video ? 'Record area' : active[1]) +
                ' (Enter' +
                (!video && active[3] ? ' or ' + active[3] : '') +
                ')'
              }
              aria-keyshortcuts={'Enter' + (!video && active[5] ? ' ' + active[5] : '')}
              aria-busy={pending === (video ? 'record' : intent)}
            >
              {pending === (video ? 'record' : intent) ? (
                <LoaderCircle className="sc-region-spin" />
              ) : video ? (
                <i />
              ) : (
                <ActiveIcon />
              )}
              {video ? 'Record area' : active[2]}
            </button>
          </div>
        </div>
      )}
      {pendingText && (
        <input
          className="sc-region-text"
          ref={field}
          autoFocus
          aria-label="Annotation"
          placeholder="Type here"
          style={{
            left: clamp(offsetX + pendingText.points[0].x * fw, 8, screen.w - 202),
            top: clamp(offsetY + pendingText.points[0].y * fh, 8, screen.h - 44),
          }}
          maxLength={200}
          onBlur={finishText}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              setPendingText(null)
            }
            if (e.key === 'Enter') {
              e.preventDefault()
              e.stopPropagation()
              finishText()
            }
          }}
        />
      )}
      {(pending || error || disclaimer) && (
        <div
          className="sc-region-alert"
          role={error ? 'alert' : 'status'}
          aria-live={error ? 'assertive' : 'polite'}
        >
          {pending ? status[pending] : error || disclaimer}
        </div>
      )}
    </dialog>,
    document.body,
  )
}
