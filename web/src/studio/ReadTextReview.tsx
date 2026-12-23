import { invoke } from '@tauri-apps/api/core'
import { Eye, EyeOff, ShieldCheck } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { outputSize } from '../engine/geometry'
import type { Annotation, Media, Project } from '../engine/model'
import { Renderer } from '../engine/renderer'
import { desktopMac, id, message } from '../platform'
import { Dialog, ErrorText, Select, Spinner } from '../ui'
import {
  masksFor,
  opaque,
  privateSuggestions,
  type Coverage,
  type Suggestion,
  type Word,
} from './private-text'
import './private-text.css'

type Props = {
  disabled: boolean
  doc: Project
  media: Media
  currentTime: () => number
  snapshot: (signal: AbortSignal) => Promise<Uint8Array>
  apply: (masks: Annotation[]) => void
  close: () => void
}
type Scan = {
  original: Project
  time: number
  entries: Suggestion[]
  limited: boolean
}

async function uncovered(media: Media, doc: Project, scan: Scan, chosen: Set<number>, signal: AbortSignal) {
  const frame = outputSize(media, doc)
  const canvas = document.createElement('canvas')
  canvas.width = frame.width
  canvas.height = frame.height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Try a smaller screenshot or add the masks manually.')
  const renderer = new Renderer(canvas)
  const stop = () => renderer.dispose()
  signal.addEventListener('abort', stop, { once: true })
  try {
    await renderer.prepare(doc)
    signal.throwIfAborted()
    renderer.draw(media, media.element, doc, scan.time)
    const failed = new Set<number>()
    for (const i of chosen) {
      if (!opaque(ctx, scan.entries[i].bounds)) failed.add(i)
    }
    return failed
  } finally {
    signal.removeEventListener('abort', stop)
    renderer.dispose()
    canvas.width = canvas.height = 0
  }
}

function Preview({
  doc,
  media,
  scan,
  highlight,
  reveal,
  ready,
}: {
  doc: Project
  media: Media
  scan: Scan
  highlight?: number
  reveal: boolean
  ready: (project: Project | null) => void
}) {
  const surface = useRef<HTMLCanvasElement>(null)
  const [failed, fail] = useState(false)
  const source = outputSize(media, doc)
  const scale = Math.min(1, 1280 / source.width, 900 / source.height)
  const width = Math.max(1, Math.round(source.width * scale))
  const height = Math.max(1, Math.round(source.height * scale))
  const focus = highlight === undefined ? null : scan.entries[highlight].bounds
  const display = reveal ? scan.original : doc
  useLayoutEffect(() => {
    const canvas = surface.current!
    const renderer = new Renderer(canvas)
    let active = true
    ready(null)
    fail(false)
    async function draw() {
      await renderer.prepare(display)
      if (active) {
        renderer.draw(media, media.element, display, scan.time)
        ready(display)
      }
    }
    void draw().catch(() => {
      if (active) fail(true)
    })
    return () => {
      active = false
      renderer.dispose()
      canvas.getContext('2d')?.clearRect(0, 0, width, height)
    }
  }, [display, media, scan, width, height, ready])
  return (
    <div className="pr-image">
      <canvas
        ref={surface}
        width={width}
        height={height}
        aria-label={reveal ? 'Image before suggested masks' : 'Proposed masks'}
      />
      {failed ? (
        <span>Preview unavailable. Cancel and try a smaller image.</span>
      ) : (
        focus && (
          <svg viewBox={'0 0 ' + width + ' ' + height} aria-hidden="true">
            <rect
              x={focus.x * width - 3}
              y={focus.y * height - 3}
              width={focus.width * width + 6}
              height={focus.height * height + 6}
              fill="none"
              stroke="var(--primary)"
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
              rx={4}
            />
          </svg>
        )
      )}
    </div>
  )
}

export default function ReadTextReview({ doc, media, currentTime, snapshot, close, apply, disabled }: Props) {
  const [scan, setScan] = useState<Scan>()
  const [rendered, setRendered] = useState<Project | null>(null)
  const [coverage, setCoverage] = useState<Coverage>('normal')
  const [omitted, setOmitted] = useState(new Set<number>())
  const [reveal, show] = useState(false)
  const [focus, highlight] = useState<number>()
  const [error, fail] = useState('')
  const [blocked, setBlocked] = useState(new Set<number>())
  const [working, busy] = useState(false)
  const task = useRef<AbortController | null>(null)
  useEffect(() => () => task.current?.abort(), [])
  const latest = useRef(doc)
  useLayoutEffect(() => {
    latest.current = doc
  }, [doc])
  const masks = useMemo(
    () => (scan ? masksFor(media, scan.original, scan.time, scan.entries, coverage) : []),
    [media, scan, coverage],
  )
  const chosen = useMemo(
    () => new Set(masks.flatMap((m, i) => (m && !omitted.has(i) ? [i] : []))),
    [masks, omitted],
  )
  const proposed = useMemo(() => [...chosen].map(i => masks[i]!), [masks, chosen])
  const preview = useMemo(() => ({ ...doc, annotations: [...doc.annotations, ...proposed] }), [doc, proposed])
  const available = masks.filter(Boolean).length
  const review = !!scan?.entries.length
  const stale = scan && doc !== scan.original
  const over = preview.annotations.length > 4096
  const needsReview = review && (reveal || rendered !== preview || !chosen.size || !!blocked.size)

  function cancel() {
    task.current?.abort()
    close()
  }
  function update(next: Set<number>) {
    setOmitted(next)
    show(false)
    fail('')
    setBlocked(new Set())
  }
  async function run() {
    if (disabled || task.current || stale || over || needsReview) return
    const ctl = new AbortController()
    task.current = ctl
    busy(true)
    fail('')
    try {
      if (!scan) {
        const time = currentTime()
        const bytes = await snapshot(ctl.signal)
        const result = await invoke<{ words?: Word[]; truncated: boolean }>('read_text', bytes, {
          headers: { 'x-private-text': '1' },
        })
        ctl.signal.throwIfAborted()
        const { entries, limited } = privateSuggestions(result.words || [], outputSize(media, doc))
        setScan({ original: doc, time, entries, limited: limited || result.truncated })
      } else if (chosen.size) {
        show(false)
        const missing = await uncovered(media, preview, scan, chosen, ctl.signal)
        ctl.signal.throwIfAborted()
        if (latest.current !== doc) return
        if (missing.size) {
          setBlocked(missing)
          highlight([...missing][0])
          fail(
            'Some areas are not fully covered. Try wider masks or deselect those areas and cover them manually.',
          )
          return
        }
        apply(proposed.map(mask => ({ ...mask, id: id() })))
        close()
      }
    } catch (e) {
      if (!ctl.signal.aborted) fail(message(e))
    } finally {
      task.current = null
      if (!ctl.signal.aborted) busy(false)
    }
  }

  return (
    <Dialog
      title="Find private text"
      className={'st-private' + (review ? ' has-review' : '')}
      onClose={cancel}
    >
      {stale ? (
        <ErrorText error="The image changed. Close this review and scan the updated screenshot." />
      ) : !scan ? (
        <div className="pr-intro">
          <div className="pr-icon">{working ? <Spinner size={23} /> : <ShieldCheck size={25} />}</div>
          <div>
            <p role="status">
              {working
                ? 'Checking the edited screenshot on this device…'
                : 'Look for email addresses, phone numbers and possible payment card numbers.'}
            </p>
            {!working && (
              <small>
                {desktopMac
                  ? 'Apple Vision runs on this Mac.'
                  : 'Uses your installed Tesseract program with English data.'}{' '}
                Review the suggestions before applying masks.
              </small>
            )}
          </div>
        </div>
      ) : !review ? (
        <p className="pr-message" role="status">
          No matches found. Check the image manually, especially small or rotated text.
        </p>
      ) : (
        <>
          <div className="pr-top">
            <span>
              {chosen.size} of {scan.entries.length} selected
            </span>
            <button type="button" disabled={working} aria-pressed={reveal} onClick={() => show(!reveal)}>
              {reveal ? <EyeOff size={15} /> : <Eye size={15} />} {reveal ? 'Show masks' : 'Show text'}
            </button>
          </div>
          <div className="pr-content">
            <Preview
              ready={setRendered}
              media={media}
              doc={preview}
              scan={scan}
              reveal={reveal}
              highlight={focus}
            />
            <div className="pr-choices">
              <div className="pr-heading">
                <span>Suggestions</span>
                <button
                  type="button"
                  disabled={working || !available}
                  onClick={() => update(chosen.size === available ? new Set(masks.keys()) : new Set())}
                >
                  {chosen.size === available ? 'Clear all' : 'Select all'}
                </button>
              </div>
              <div className="pr-list" onMouseLeave={() => highlight(undefined)}>
                {scan.entries.map(({ kind }, i) => (
                  <label
                    key={i}
                    className={blocked.has(i) ? 'pr-uncovered' : ''}
                    onMouseEnter={() => highlight(i)}
                    onFocus={() => highlight(i)}
                    onBlur={() => highlight(undefined)}
                  >
                    <input
                      type="checkbox"
                      checked={chosen.has(i)}
                      disabled={working || !masks[i]}
                      aria-label={kind + ' ' + (i + 1)}
                      onChange={() => {
                        const next = new Set(omitted)
                        if (chosen.has(i)) next.add(i)
                        else next.delete(i)
                        update(next)
                      }}
                    />
                    <span>
                      {kind} {i + 1}
                      {(!masks[i] || blocked.has(i)) && (
                        <small>{!masks[i] ? 'Outside image' : 'Review coverage'}</small>
                      )}
                    </span>
                  </label>
                ))}
              </div>
              <div className="pr-coverage">
                Coverage
                <Select
                  label="Mask coverage"
                  value={coverage}
                  disabled={working}
                  options={[
                    ['normal', 'Standard'],
                    ['wide', 'Wider'],
                  ]}
                  onChange={v => {
                    setCoverage(v as Coverage)
                    update(omitted)
                  }}
                />
              </div>
            </div>
          </div>
          <p className="pr-note">
            Check for missed text before sharing. Masks affect exports. Your original stays unchanged.
          </p>
          {available < masks.length && (
            <p className="pr-warning">
              Some matches extend outside the screenshot. Remove them from the frame or background manually.
            </p>
          )}
        </>
      )}
      {scan?.limited && (
        <p className="pr-warning">The scan was incomplete. Review the rest of the image manually.</p>
      )}
      <ErrorText error={over ? 'This project has too many annotations. Select fewer matches.' : error} />
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={cancel}>
          {scan && !review ? 'Done' : 'Cancel'}
        </button>
        {!stale && (!scan || review) && (
          <button
            type="button"
            className="btn primary"
            onClick={run}
            disabled={disabled || working || over || needsReview}
          >
            {working && <Spinner size={15} />}
            {scan
              ? working
                ? 'Checking…'
                : 'Apply ' + chosen.size + (chosen.size === 1 ? ' mask' : ' masks')
              : working
                ? 'Reading…'
                : desktopMac
                  ? 'Scan screenshot'
                  : 'Use Tesseract'}
          </button>
        )}
      </div>
    </Dialog>
  )
}
