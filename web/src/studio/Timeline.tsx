import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from 'react'
import {
  Clapperboard,
  Clock3,
  FastForward,
  Image,
  Move3d,
  MousePointer2,
  Pause,
  Play,
  Plus,
  Redo2,
  Rotate3d,
  ScanSearch,
  Scissors,
  SkipBack,
  SkipForward,
  Type,
  Undo2,
  Video,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { duration, clipDuration, locate, type Project, type Media, type Span } from '../engine/model'
import { fmtTime } from '../platform'
import { Filmstrip, Peaks, usePeaks } from './Waveform'
import { stillPoster } from '../engine/filmstrip'
import { IconButton, Select } from '../ui'
import {
  clamp,
  changeClip,
  changeZoom,
  changeStillDuration,
  minSpan,
  minStillDuration,
  moveSpan,
  spanLimits,
  trimLimits,
  tidy,
  updateIn,
  type Edit,
  type Selection,
} from './edit'
import './timeline.css'

type Line = 'zooms' | 'captions' | 'clips'
type Gesture = { id: number; move(x: number, fine?: boolean): void; stop(): void }

// Integrate deltas so Shift can be pressed and released midway through a
// drag without jumping to a new position.
function precise(gesture: Gesture, start: number): Gesture {
  let cursor = start
  let previous = start
  return {
    ...gesture,
    move(x, fine) {
      cursor += (x - previous) * (fine ? 0.1 : 1)
      previous = x
      gesture.move(cursor)
    },
  }
}

export function timecode(seconds: number) {
  const hundredths = Math.max(0, Math.round(seconds * 100))
  return fmtTime(hundredths / 100) + '.' + String(hundredths % 100).padStart(2, '0')
}

const secondsLabel = (v: number) => (Math.round(v * 100) / 100).toFixed(2)

// Keep dragging past the visible edge of a zoomed timeline. Account for the
// scroll delta in the same coordinate system as the initial pointer down.
function panDrag(pane: HTMLElement, id: number, apply: (x: number) => void): Gesture {
  const origin = pane.scrollLeft
  const box = pane.getBoundingClientRect()
  let x = 0,
    speed = 0,
    frame = 0,
    last = 0
  function tick(now: number) {
    frame = 0
    const previous = pane.scrollLeft
    pane.scrollLeft += speed * clamp(now - last, 4, 40)
    if (pane.scrollLeft === previous) return
    last = now
    apply(x + pane.scrollLeft - origin)
    frame = requestAnimationFrame(tick)
  }
  return {
    id,
    move(clientX) {
      x = clamp(clientX, box.left + 7, box.right - 7)
      speed = clamp((clientX - x) / 55, -1.5, 1.5)
      apply(x + pane.scrollLeft - origin)
      if (speed && !frame) {
        last = performance.now()
        frame = requestAnimationFrame(tick)
      }
    },
    stop: () => cancelAnimationFrame(frame),
  }
}

function tickLabel(time: number, step: number) {
  if (step >= 1) return fmtTime(time)
  const digits = step < 0.1 || step === 0.25 ? 2 : 1
  const hundredths = Math.round(time * 100)
  return (
    fmtTime(hundredths / 100) +
    '.' +
    String(hundredths % 100)
      .padStart(2, '0')
      .slice(0, digits)
  )
}
interface TimelineProps {
  doc: Project
  media: Media
  edit: Edit
  select: (s: Selection) => void
  selection: Selection
  clock: PlaybackClock
  toggle: () => void
  seek: (s: number) => void
  stepFrame: (direction: 1 | -1) => void
  undo: () => void
  redo: () => void
  back: boolean
  forward: boolean
  onSplit: () => void
  onCaption: () => void
  onZoom: () => void
  selectedTool: boolean
  onPointer: () => void
}
// The preview emits a sample on every display refresh. Components subscribe
// to discrete changes only. The visual position never waits on a React render.
export function playbackClock(start: number) {
  let state = { time: start, playing: false, advancing: false }
  const subscribers = new Set<() => void>()
  return {
    subscribe(fn: () => void) {
      subscribers.add(fn)
      return () => {
        subscribers.delete(fn)
      }
    },
    read: () => state,
    publish(time: number, playing: boolean, advancing = playing) {
      if (state.time === time && state.playing === playing && state.advancing === advancing) return
      state = { time, playing, advancing }
      subscribers.forEach(fn => fn())
    },
  }
}
type PlaybackClock = ReturnType<typeof playbackClock>
function SplitControl({ doc, onSplit, clock }: Pick<TimelineProps, 'doc' | 'onSplit' | 'clock'>) {
  const disabled = useSyncExternalStore(clock.subscribe, () => {
    const { time } = clock.read(),
      at = locate(doc, time)
    return time - at.offset < minSpan - 1e-6 || at.offset + clipDuration(at.clip) - time < minSpan - 1e-6
  })
  return (
    <IconButton label="Split clip (S)" onClick={onSplit} disabled={disabled}>
      <Scissors size={18} />
    </IconButton>
  )
}
type Player = Pick<TimelineProps, 'clock' | 'stepFrame' | 'toggle'> & { total: number }
function Transport({ clock, stepFrame, toggle, total }: Player) {
  const playing = useSyncExternalStore(clock.subscribe, () => clock.read().playing)
  const readout = useRef<HTMLTimeElement>(null)
  useLayoutEffect(() => {
    const text = document.createTextNode('')
    readout.current?.replaceChildren(text)
    let last = -1
    const paint = () => {
      const { time } = clock.read()
      // Reuse a single text node. The hundredths field can change every
      // display refresh, independently of the source video's frame rate.
      const label = Math.round(time * 100)
      if (label === last) return
      last = label
      text.data = timecode(time)
    }
    paint()
    return clock.subscribe(paint)
  }, [clock])
  return (
    <div className="tl-play">
      <time ref={readout} />
      <IconButton label="Previous frame (←)" onClick={() => stepFrame(-1)}>
        <SkipBack size={16} fill="currentColor" />
      </IconButton>
      <IconButton label={playing ? 'Pause (Space)' : 'Play (Space)'} onClick={toggle}>
        {playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
      </IconButton>
      <IconButton label="Next frame (→)" onClick={() => stepFrame(1)}>
        <SkipForward size={16} fill="currentColor" />
      </IconButton>
      <time>{timecode(total)}</time>
    </div>
  )
}
function Playhead({
  clock,
  seek,
  total,
  width,
}: Pick<TimelineProps, 'clock' | 'seek'> & { total: number; width: number }) {
  const head = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = head.current!
    const span = total * 1000
    const at = (x: number) => `translate3d(${x}px,0,0)`
    let motion: Animation | undefined
    let available = typeof node.animate === 'function'
    let origin = 0,
      lastLabel = -Infinity,
      nextCheck = 0
    // Run the line and handle on the compositor, so the display can keep
    // moving between 24/30 fps frames or while the canvas is processing a zoom.
    const paint = () => {
      const { time, advancing } = clock.read()
      const ms = clamp(time * 1000, 0, span)
      // Exposing every sample through the OS accessibility tree can make
      // a 120 Hz animation do 240 separate accessibility writes per second.
      // Always expose exact keyboard, pointer, cut and pause positions.
      if (!advancing || Math.abs(ms - lastLabel) >= 48 || ms >= span) {
        node.setAttribute('aria-valuenow', String(tidy(time)))
        node.setAttribute('aria-valuetext', timecode(time))
        lastLabel = ms
      }
      if (available && advancing && span > 0 && ms < span) {
        try {
          if (!motion) {
            motion = node.animate([{ transform: at(0) }, { transform: at(width) }], {
              duration: span,
              easing: 'linear',
              fill: 'both',
            })
            const now = document.timeline.currentTime
            if (typeof now === 'number') {
              origin = now - ms
              motion.startTime = origin
              nextCheck = ms + 250
            } else motion.currentTime = ms
          } else if (ms >= nextCheck) {
            // Never poll or seek the animated layer on each JS callback.
            // A 24 fps decoder can repeat a sample across five refreshes.
            // Let the compositor interpolate through that, even on WebKit
            // with a slower main-thread clock. Only resync a real drift.
            const now = document.timeline.currentTime
            if (typeof now === 'number' && Math.abs(now - origin - ms) > 115) {
              origin = now - ms
              motion.startTime = origin
            }
            nextCheck = ms + 250
          }
          return
        } catch {
          available = false
        }
      }
      // Immediate pointer/keyboard seek and pause, or the rAF fallback.
      node.style.transform = at(span > 0 ? (ms / span) * width : 0)
      motion?.cancel()
      motion = undefined
    }
    paint()
    const unsubscribe = clock.subscribe(paint)
    return () => {
      unsubscribe()
      motion?.cancel()
    }
  }, [clock, total, width])
  return (
    <div
      ref={head}
      className="tl-head"
      role="slider"
      tabIndex={0}
      aria-label="Playhead"
      aria-valuemin={0}
      aria-valuemax={tidy(total)}
      onKeyDown={e => {
        if (e.key === 'Home' || e.key === 'End') {
          e.preventDefault()
          seek(e.key === 'Home' ? 0 : total)
        }
      }}
    >
      <i />
    </div>
  )
}
export function Timeline({
  doc,
  media,
  edit,
  select,
  selection,
  clock,
  toggle,
  seek,
  stepFrame,
  undo,
  redo,
  back,
  forward,
  onSplit,
  onCaption,
  onZoom,
  onPointer,
  selectedTool,
}: TimelineProps) {
  const total = duration(doc)
  const peaks = usePeaks(media, clock)
  const poster = useMemo(
    () =>
      stillPoster(
        media,
        doc.crop,
        doc.annotations.filter(a => a.type === 'redact' || a.type === 'pixelate'),
      ),
    [media, doc.crop, doc.annotations],
  )
  const [level, zoom] = useState(0)
  const rail = useRef<HTMLDivElement>(null),
    pane = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState(680)
  const [page, setPage] = useState(0)
  const drag = useRef<Gesture | null>(null)
  // A 2s effect should be at least 100px wide at full zoom, even in a long
  // recording. Logarithmic steps keep the overview end of the slider useful.
  const maxScale = Math.min(8_000_000 / viewport, Math.max(8, (50 * total) / viewport))
  const scale = maxScale ** (level / 100)
  const increment = Math.max(1, Math.round((100 * Math.log(1.6)) / Math.log(maxScale)))
  const width = viewport * scale
  const px = width / total
  const pageSize = viewport / 2
  const windowStart = Math.max(0, (page - 1) * pageSize)
  const windowEnd = Math.min(width, (page + 4) * pageSize)
  useLayoutEffect(() => {
    const resize = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setViewport(entry.contentRect.width)
    })
    resize.observe(pane.current!)
    return () => resize.disconnect()
  }, [])
  useEffect(() => () => drag.current?.stop(), [])
  useLayoutEffect(() => {
    const p = pane.current!
    if (!drag.current) p.scrollLeft = px * clock.read().time - viewport / 2
    setPage(Math.floor(p.scrollLeft / pageSize))
  }, [clock, px, viewport, pageSize])
  useEffect(() => {
    if (scale === 1) return
    return clock.subscribe(() => {
      const p = pane.current
      if (!p || drag.current) return
      const { time, playing } = clock.read()
      const x = px * time
      if (x < p.scrollLeft || x > p.scrollLeft + viewport - 8)
        p.scrollLeft = Math.max(0, x - (playing ? 45 : viewport / 2))
    })
  }, [clock, scale, px, viewport])
  // Follow timing edits from the inspector as well as either timeline grip.
  // A normal seek or a focus pick inside the same span must remain untouched.
  const selected =
    selection?.kind === 'zooms' || selection?.kind === 'captions'
      ? doc[selection.kind].find(s => s.id === selection.id)
      : undefined
  const previous = useRef<Span | undefined>(undefined)
  useEffect(() => {
    const before = previous.current
    previous.current = selected
    if (!selected || before?.id !== selected.id || clock.read().playing) return
    if (before.start !== selected.start || before.end !== selected.end)
      seek((selected.start + selected.end) / 2)
  }, [clock, selected, seek])
  // Only materialize the visible ticks and an overscan margin. A scroll
  // advances the window in half-screen jumps, not once per pixel.
  const gap = viewport < 600 ? 55 : viewport < 960 ? 95 : 145
  const step =
    [0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 15, 20, 30, 60, 120, 300, 600, 1200, 2400].find(
      v => v * px >= gap,
    ) ?? Math.ceil(total / 8)
  const first = Math.max(0, Math.floor(windowStart / (step * px)) - 1)
  const last = Math.min(Math.floor(total / step + 1e-8), Math.ceil(windowEnd / (step * px)) + 1)
  const ticks = Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step)
  // On touchscreens a swipe on empty track space pans the timeline. A tap
  // still seeks there. The ruler itself remains a dedicated scrub target.
  const touchPan = (e: PointerEvent<HTMLDivElement>) =>
    scale > 1 &&
    e.pointerType === 'touch' &&
    !(e.target as Element).closest('.tl-ticks, [data-track], [data-new]')
  const start = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || drag.current || !rail.current || !pane.current || touchPan(e)) return
    const child = e.target as HTMLElement
    if (child.closest('[data-new]')) return
    const x0 = e.clientX
    const r = rail.current.getBoundingClientRect()
    const toTime = (x: number) => clamp(((x - r.left) / r.width) * total, 0, total)
    e.currentTarget.setPointerCapture(e.pointerId)
    if (clock.read().playing) toggle()
    const segment = child.closest<HTMLElement>('[data-track]')
    const group = 'drag-' + e.timeStamp
    if (segment) {
      const kind = segment.dataset.track as Line
      const key = segment.dataset.id!
      const handle = child.closest<HTMLElement>('[data-grab]')?.dataset.grab || ''
      select({ kind, id: key })
      if (kind === 'clips' && handle) {
        const clip = doc.clips.find(x => x.id === key)!
        const sourceDuration = media.video ? media.duration : 60
        const { maxStart, minEnd } = trimLimits(clip, sourceDuration)
        const move = (x: number) => {
          const delta = tidy(((x - x0) / r.width) * total) * clip.speed
          const edge =
            handle === 'in'
              ? { start: clamp(clip.start + delta, 0, maxStart) }
              : { end: clamp(clip.end + delta, minEnd, sourceDuration) }
          edit(changeClip(doc, key, edge), group)
        }
        drag.current = precise({ id: e.pointerId, move, stop() {} }, x0)
        return
      }
      if (kind !== 'clips') {
        const s = doc[kind].find(x => x.id === key)!
        const bounds = spanLimits(doc[kind], s, total)
        const gesture = panDrag(pane.current, e.pointerId, x => {
          const diff = ((x - x0) / r.width) * total
          const next = moveSpan(s, bounds, diff, handle)
          edit(
            kind === 'zooms'
              ? { zooms: changeZoom(doc.zooms, key, next) }
              : { captions: updateIn(doc.captions, key, next) },
            group,
          )
        })
        drag.current = handle ? precise(gesture, x0) : gesture
        seek((s.start + s.end) / 2)
        return
      }
    }
    drag.current = panDrag(pane.current, e.pointerId, x => seek(toTime(x)))
    drag.current.move(e.clientX)
  }
  const stop = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== e.pointerId) return
    drag.current.stop()
    drag.current = null
  }
  function piece(track: Line, x: Span, children: ReactNode, label: string, waveform?: ReactNode) {
    const chosen = selection?.kind === track && selection.id === x.id
    return (
      <button
        type="button"
        className={'tl-clip tl-' + track + (chosen ? ' chosen' : '')}
        data-track={track}
        data-id={x.id}
        data-wide={(x.end - x.start) * px > 4096 || undefined}
        key={x.id}
        aria-pressed={chosen}
        title={label}
        aria-label={label}
        onClick={e => {
          if (e.detail === 0) {
            select({ kind: track, id: x.id })
            seek((x.start + x.end) / 2)
          }
        }}
        style={{ width: `${((x.end - x.start) * 100) / total}%`, left: `${(x.start * 100) / total}%` }}
      >
        {waveform}
        <i data-grab="in" title="Trim start · Hold Shift for fine adjustments" />
        <span className="tl-label">{children}</span>
        <i data-grab="out" title="Trim end · Hold Shift for fine adjustments" />
      </button>
    )
  }
  let offset = 0
  const minimum = media.video ? 0 : minStillDuration(doc)
  const lengths = Array.from(new Set([3, 5, 8, 10, 15, 20, 30, 60, tidy(total)]))
    .filter(s => s >= minimum || s === tidy(total))
    .sort((a, b) => a - b)
  return (
    <section className="sc-timeline" aria-label="Timeline">
      <div className="tl-tools">
        <div>
          <IconButton label="Select (V)" aria-pressed={selectedTool} onClick={onPointer}>
            <MousePointer2 size={17} fill="currentColor" />
          </IconButton>
          <SplitControl doc={doc} clock={clock} onSplit={onSplit} />
          <i className="separator" />
          <IconButton label="Add text (T)" onClick={onCaption}>
            <Type size={17} />
          </IconButton>
          <IconButton label="Add zoom (Z)" onClick={onZoom}>
            <ScanSearch size={18} />
          </IconButton>
        </div>
        <Transport clock={clock} total={total} toggle={toggle} stepFrame={stepFrame} />
        <div className="tl-right">
          {!media.video && (
            <div
              className="tl-length"
              title={doc.clips.length > 1 ? 'Scale all clips and effects' : undefined}
            >
              <Clock3 size={15} />
              <Select
                label="Motion duration"
                value={tidy(total)}
                options={lengths.map(s => [s, Number(secondsLabel(s)) + 's'])}
                disabled={lengths.length < 2}
                onChange={s => edit(changeStillDuration(doc, Number(s)))}
              />
            </div>
          )}
          <IconButton label="Undo" onClick={undo} disabled={!back}>
            <Undo2 size={16} />
          </IconButton>
          <IconButton label="Redo" onClick={redo} disabled={!forward}>
            <Redo2 size={16} />
          </IconButton>
          <i className="separator" />
          <div className="tl-zoom">
            <IconButton
              label="Zoom timeline out"
              onClick={() => zoom(Math.max(0, level - increment))}
              disabled={level === 0}
            >
              <ZoomOut size={15} />
            </IconButton>
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              value={level}
              style={{ '--zoom-value': level + '%' } as CSSProperties}
              aria-label="Timeline zoom"
              aria-valuetext={tidy(scale) + '×'}
              title={tidy(scale) + '×'}
              onChange={e => zoom(Number(e.target.value))}
            />
            <IconButton
              label="Zoom timeline in"
              onClick={() => zoom(Math.min(100, level + increment))}
              disabled={level === 100}
            >
              <ZoomIn size={15} />
            </IconButton>
          </div>
        </div>
      </div>
      <div
        className="tl-scroll"
        ref={pane}
        onScroll={e => setPage(Math.floor(e.currentTarget.scrollLeft / pageSize))}
      >
        <div
          className="tl-rail"
          ref={rail}
          style={{ width: scale * 100 + '%', touchAction: scale > 1 ? 'auto' : undefined }}
          onPointerDown={start}
          onPointerMove={e => {
            if (drag.current?.id === e.pointerId) drag.current.move(e.clientX, e.shiftKey)
          }}
          onPointerUp={e => {
            if (!drag.current && touchPan(e)) {
              const rect = e.currentTarget.getBoundingClientRect()
              seek(clamp(((e.clientX - rect.left) / rect.width) * total, 0, total))
            }
            stop(e)
          }}
          onPointerCancel={stop}
          onLostPointerCapture={stop}
          onDoubleClick={e => {
            // Pointer capture sends the click to the rail on some engines.
            const target = document.elementFromPoint(e.clientX, e.clientY)
            if (!target?.closest('.tl-empty') || target.closest('[data-new]')) return
            const rect = e.currentTarget.getBoundingClientRect()
            seek(clamp(((e.clientX - rect.left) / rect.width) * total, 0, total))
            if (target.closest('.tl-caption-lane')) onCaption()
            else onZoom()
          }}
        >
          <div className="tl-ticks" style={{ touchAction: 'none' }}>
            {ticks.map(v => (
              <span
                className={(total - v) * px < 18 ? 'end-tick' : ''}
                key={v}
                style={{ left: (v / total) * 100 + '%', width: (step / total) * 100 + '%' }}
              >
                <b>{tickLabel(v, step)}</b>
              </span>
            ))}
          </div>
          <div className="tl-lane tl-caption-lane">
            {doc.captions.length === 0 ? (
              <EmptyLane text add={onCaption} />
            ) : (
              doc.captions.map(x =>
                piece(
                  'captions',
                  x,
                  <>
                    <Type size={12} />
                    <em>{x.text}</em>
                  </>,
                  'Text · ' + x.text,
                ),
              )
            )}
          </div>
          <div className="tl-lane tl-motion-lane">
            {doc.zooms.length === 0 ? (
              <EmptyLane add={onZoom} />
            ) : (
              doc.zooms.map(x =>
                piece(
                  'zooms',
                  x,
                  <>
                    <ZoomIn size={13} />
                    {!!(x.tiltX || x.tiltY) && <Move3d size={13} />}
                    {!!x.rotate && <Rotate3d size={13} />}
                    {x.auto ? 'Auto ' : ''}
                    {+x.scale.toFixed(2)}×
                  </>,
                  'Zoom · ' + x.scale + '×',
                ),
              )
            )}
          </div>
          <div className={'tl-lane tl-video-lane' + (media.video ? ' tl-recording' : '')}>
            {media.video && (
              <Filmstrip
                media={media}
                doc={doc}
                clock={clock}
                start={windowStart}
                end={windowEnd}
                viewport={viewport}
                px={px}
                width={width}
              />
            )}
            {doc.clips.map((clip, i) => {
              const len = clipDuration(clip),
                from = offset
              offset += len
              const name = (media.video ? 'Video' : 'Image') + ' ' + (i + 1)
              const left = clamp((windowStart / px - from) / len, 0, 1)
              const right = clamp((windowEnd / px - from) / len, 0, 1)
              return piece(
                'clips',
                { id: clip.id, start: from, end: offset },
                <>
                  {media.video ? <Video size={15} fill="currentColor" /> : <Image size={15} />}
                  {secondsLabel(len)}s{' '}
                  {clip.muted ? (
                    <VolumeX size={14} />
                  ) : clip.speed !== 1 ? (
                    <FastForward size={13} />
                  ) : (
                    <Clapperboard size={13} />
                  )}{' '}
                  {clip.speed}×
                </>,
                name + ' · ' + secondsLabel(len) + 's ' + clip.speed + '×',
                !media.video ? (
                  poster && len * px > 226 ? (
                    <img className="tl-still" draggable="false" alt="" src={poster} />
                  ) : null
                ) : peaks && !clip.muted && right > left ? (
                  <Peaks
                    peaks={peaks}
                    start={clip.start / media.duration}
                    end={clip.end / media.duration}
                    volume={clip.volume}
                    left={left}
                    right={right}
                    pixels={(right - left) * len * px}
                  />
                ) : null,
              )
            })}
          </div>
          <Playhead clock={clock} total={total} seek={seek} width={width} />
        </div>
      </div>
    </section>
  )
}

function EmptyLane({ text, add }: { text?: boolean; add: () => void }) {
  const label = text ? 'Add text' : 'Add zoom'
  return (
    <div
      className="tl-empty"
      title={text ? 'Double-click to add text here' : 'Double-click to add a zoom here'}
      onPointerMove={e => {
        if (e.pointerType === 'mouse' && e.target === e.currentTarget)
          e.currentTarget.style.setProperty('--insert', e.nativeEvent.offsetX + 'px')
      }}
    >
      <button data-new onClick={add} aria-label={label} title={label + (text ? ' (T)' : ' (Z)')}>
        {text ? <Type size={13} /> : <ZoomIn size={13} />}
        {label}
        <Plus size={12} />
      </button>
    </div>
  )
}
