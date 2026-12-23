import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  AudioLines,
  Captions,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  CopyPlus,
  ExternalLink,
  FileInput,
  FileOutput,
  LocateFixed,
  Plus,
  Scissors,
  Search,
  Trash2,
  WandSparkles,
} from 'lucide-react'
import { clipDuration, duration, type Project } from '../engine/model'
import { desktop, isCancel, message, save } from '../platform'
import { Confirm, Dialog, ErrorText, IconButton, Options, Spinner, useToast } from '../ui'
import { clamp, emptyTime, minSpan, tidy } from './edit'
import {
  cueIssue,
  importSubtitles,
  makeCut,
  maxLines,
  maxText,
  rangeIssue,
  rangesForCut,
  reviewHighlights,
  seconds,
  sourceTranscript,
  stamp,
  timedLines,
  toSrt,
  withCaptions,
  type Cue,
  type Highlight,
  type Interval,
  type Line,
} from './clip-ops'
import './clips.css'

export type ClipsProps = {
  doc: Project
  time: number
  mode: 'motion' | 'static'
  title: string
  close: () => void
  seek: (time: number) => void
  preview?: () => HTMLCanvasElement | null
  apply: (next: Project) => void
  saveClip: (next: Project, title: string) => Promise<void>
  transcribe?: (signal: AbortSignal) => Promise<Cue[]>
  transcriptionProvider?: string
  plan?: (lines: Cue[], instruction: string, signal: AbortSignal) => Promise<Highlight[]>
  provider?: string
  connect: (target: 'transcribe' | 'edit') => void
  transcript?: Cue[]
}

type View = 'range' | 'transcript' | 'ai'
type ConfirmAction = { title: string; label: string; body: string; onConfirm: () => void }
const views = [
  {
    id: 'range',
    content: (
      <>
        <Scissors size={15} />
        Range
      </>
    ),
  },
  {
    id: 'transcript',
    content: (
      <>
        <Captions size={16} />
        Transcript
      </>
    ),
  },
  {
    id: 'ai',
    content: (
      <>
        <WandSparkles size={15} />
        AI edit
      </>
    ),
  },
] satisfies { id: View; content: ReactNode }[]
const stampHint = 'Enter seconds or mm:ss.sss'
const asLines = (cues: Cue[]): Line[] => cues.map(cue => ({ ...cue, id: crypto.randomUUID() }))
const pageSize = 6

function PlanUsage({ limited }: { limited: boolean }) {
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  const open = () => {
    setOpening(true)
    setError('')
    void import('@tauri-apps/api/core')
      .then(m => m.invoke('assistant_manage_usage'))
      .catch(e => setError(message(e)))
      .finally(() => setOpening(false))
  }
  const style = limited ? 'btn small primary' : 'link'
  const label = (
    <>
      Manage usage <ExternalLink size={13} />
    </>
  )
  return (
    <div>
      <div className={'cp-plan' + (limited ? ' cp-limited' : '')} role={limited ? 'alert' : undefined}>
        <div>
          <b>Using ChatGPT plan</b>
          {limited && (
            <p>Usage limit reached. Check the limits for your plan and Stillcut in ChatGPT settings.</p>
          )}
        </div>
        {desktop ? (
          <button type="button" className={style} onClick={open} disabled={opening}>
            {label}
          </button>
        ) : (
          <a
            className={style}
            href="https://chatgpt.com/settings/usage"
            target="_blank"
            rel="noopener noreferrer"
          >
            {label}
          </a>
        )}
      </div>
      <ErrorText error={error} />
    </div>
  )
}

// Keep partial input intact until blur. The model still reflects invalid
// input immediately so an incomplete field can never submit an old value.
function TimeInput({
  label,
  value,
  total,
  change,
}: {
  label: string
  value: number
  total: number
  change: (next: number) => void
}) {
  const [typing, setTyping] = useState<string>()
  return (
    <input
      className="cp-time textbox"
      type="text"
      inputMode="decimal"
      aria-label={label}
      aria-invalid={!Number.isFinite(value) || value < 0 || value > total}
      title={stampHint}
      value={typing ?? stamp(value)}
      maxLength={18}
      placeholder="00:00.000"
      spellCheck={false}
      onFocus={e => e.currentTarget.select()}
      onKeyDown={e => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
      onChange={e => {
        setTyping(e.target.value)
        const n = seconds(e.target.value)
        change(Math.abs(n - total) <= 0.0005 ? total : n)
      }}
      onBlur={() => setTyping(undefined)}
    />
  )
}

// Sample only the editor's composited canvas. Give an asynchronous video
// seek time to paint, then stop completely. No unmasked source or decoder.
function Snapshot({ preview, cursor }: { preview: NonNullable<ClipsProps['preview']>; cursor: number }) {
  const view = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const paint = () => {
      const source = preview()
      const target = view.current
      const g = target?.getContext('2d')
      if (!g || !target || !source?.width || !source.height) return
      const k = Math.min(target.width / source.width, target.height / source.height)
      const width = source.width * k
      const height = source.height * k
      g.clearRect(0, 0, target.width, target.height)
      g.drawImage(source, (target.width - width) / 2, (target.height - height) / 2, width, height)
    }
    const frame = requestAnimationFrame(paint)
    const timers = [90, 260, 850].map(ms => window.setTimeout(paint, ms))
    return () => {
      cancelAnimationFrame(frame)
      timers.forEach(id => window.clearTimeout(id))
    }
  }, [preview, cursor])
  return <canvas className="cp-preview" width={320} height={180} ref={view} aria-label="Edited frame" />
}

function RangeRail({
  doc,
  total,
  cursor,
  range,
  seek,
  change,
}: {
  doc: Project
  total: number
  cursor: number
  range: Interval
  seek: (at: number) => void
  change: (next: Interval) => void
}) {
  const rail = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; at: number; scale: number } | null>(null)
  const marks = useMemo(() => {
    const cuts: number[] = []
    let offset = 0
    for (const clip of doc.clips) {
      offset += clipDuration(clip)
      if (offset >= total - 1e-8) break
      if (offset - (cuts.at(-1) || 0) > total / 150) cuts.push(offset)
    }
    return cuts
  }, [doc.clips, total])
  const pct = (n: number) => (n / total) * 100 + '%'
  const valid = !rangeIssue(range, total)
  const grip = (edge: 'start' | 'end') => {
    const left = edge === 'start'
    const at = range[edge]
    const min = left ? 0 : range.start + Math.min(minSpan, total)
    const max = left ? range.end - Math.min(minSpan, total) : total
    const set = (next: number) => {
      const value = clamp(tidy(next), min, max)
      change({ ...range, [edge]: value })
      seek(left ? value : Math.max(range.start, value - 0.001))
    }
    return (
      <button
        role="slider"
        className={'cp-grip cp-' + edge}
        style={{ left: pct(at) }}
        title="Drag to trim. Hold Shift for finer control."
        aria-label={'Clip ' + edge + ' handle'}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={at}
        aria-valuetext={stamp(at)}
        onKeyDown={e => {
          const step = e.shiftKey ? 0.01 : 0.1
          if (e.key === 'Home') set(min)
          else if (e.key === 'End') set(max)
          else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') set(at - step)
          else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') set(at + step)
          else return
          e.preventDefault()
        }}
        onPointerDown={e => {
          if (e.button !== 0 || !rail.current || drag.current) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { id: e.pointerId, x: e.clientX, at, scale: total / rail.current.clientWidth }
        }}
        onPointerMove={e => {
          const d = drag.current
          if (!d || d.id !== e.pointerId) return
          d.at += (e.clientX - d.x) * d.scale * (e.shiftKey ? 0.1 : 1)
          d.x = e.clientX
          set(d.at)
        }}
        onLostPointerCapture={() => {
          drag.current = null
        }}
      />
    )
  }
  return (
    <div className="cp-ruler">
      <div className="cp-rail" ref={rail}>
        {valid && (
          <div className="cp-fill" style={{ left: pct(range.start), width: pct(range.end - range.start) }} />
        )}
        {marks.map(t => (
          <i key={t} className="cp-cut" style={{ left: pct(t) }} />
        ))}
        <input
          type="range"
          min={0}
          max={total}
          step={0.001}
          value={cursor}
          aria-label="Clip playhead"
          aria-valuetext={stamp(cursor)}
          onChange={e => seek(Number(e.target.value))}
        />
        {valid && grip('start')}
        {valid && grip('end')}
        <i className="cp-cursor" style={{ left: pct(cursor) }} />
      </div>
      <div className="cp-ticks">
        <span>{stamp(0)}</span>
        <b>Playhead {stamp(cursor)}</b>
        <span>{stamp(total)}</span>
      </div>
    </div>
  )
}

function initialRange(at: number, total: number, length = 15) {
  const start = total - at < minSpan ? Math.max(0, total - length) : at
  return { start, end: Math.min(start + length, total) }
}

function originalLines(doc: Project, input?: Cue[]) {
  if (!input?.length) return
  try {
    return sourceTranscript(doc, input)
  } catch {
    // Keep an oversized source transcript from blocking manual trims.
    return
  }
}

export default function Clips(props: ClipsProps) {
  const { doc, title, preview, close, connect, apply, saveClip, transcribe, plan } = props
  const total = duration(doc)
  const [view, setView] = useState<View>('range')
  const [name, setName] = useState(() => title.slice(0, 90) + ' · Clip')
  const [cursor, setCursor] = useState(() => clamp(props.time, 0, total))
  const [range, setRange] = useState(() => initialRange(cursor, total))
  const [busy, setBusy] = useState('')
  const [limited, setLimited] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState<ConfirmAction>()
  const [instruction, setInstruction] = useState('')
  const [picks, setPicks] = useState<Highlight[]>([])
  const [checked, setChecked] = useState<Set<Highlight>>(new Set())
  const [saved, setSaved] = useState<Set<Highlight>>(new Set())
  const [omitted, setOmitted] = useState(0)
  const [page, setPage] = useState(0)
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState('')
  const [dirty, setDirty] = useState(false)
  const [include, setInclude] = useState(false)
  const [source, setSource] = useState(() => originalLines(doc, props.transcript))
  const [lines, setLines] = useState<Line[]>(() =>
    doc.captions.length ? [...doc.captions].sort((a, b) => a.start - b.start) : asLines(source?.cues || []),
  )
  const [origin, setOrigin] = useState(doc.captions.length ? 'timeline' : source ? 'source' : 'empty')
  const [info, setInfo] = useState(() => {
    if (!props.transcript?.length || doc.captions.length) return ''
    if (!source)
      return 'This transcript is too large to edit. Choose a shorter clip or import a subtitle file.'
    return source.cues.length ? '' : 'None of the original lines are inside the current cut.'
  })
  const task = useRef<AbortController | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const toast = useToast()
  useEffect(() => () => task.current?.abort(), [])
  const issue = useMemo(() => cueIssue(lines, total), [lines, total])
  const invalid = rangeIssue(range, total)
  const selected = picks.filter(p => checked.has(p))
  const combined = selected.length ? rangesForCut(selected, total) : []
  const length = combined.reduce((sum, r) => sum + r.end - r.start, 0)
  const hasDraft = lines.length > 0 && (dirty || origin !== 'timeline')
  const clearTrack = !lines.length && dirty && origin === 'timeline' && doc.captions.length > 0
  const includeDraft = include && hasDraft && !issue
  const matches = useMemo(() => {
    const q = search.trim().toLowerCase()
    return lines
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => !q || c.id === editing || c.text.toLowerCase().includes(q))
  }, [search, lines, editing])
  const pages = Math.ceil(matches.length / pageSize)
  const currentPage = Math.max(0, Math.min(page, pages - 1))
  const first = currentPage * pageSize
  const cancellable = busy === 'Transcribing audio' || busy === 'Finding highlights'

  function go(next: View) {
    setError('')
    setView(next)
  }
  function seek(t: number) {
    if (!Number.isFinite(t)) return
    const at = clamp(t, 0, total)
    setCursor(at)
    props.seek(at)
  }
  function finish(action: () => void, keeping = false) {
    if (dirty && !keeping) {
      setConfirm({
        title: 'Discard caption edits?',
        body: 'Your caption changes haven’t been applied. Apply them or export an SRT file to keep a copy.',
        label: 'Discard edits',
        onConfirm: action,
      })
    } else action()
  }
  async function run(label: string, job: (signal: AbortSignal) => Promise<void>) {
    if (task.current) return
    const c = new AbortController()
    task.current = c
    setBusy(label)
    setError('')
    try {
      await job(c.signal)
    } catch (e) {
      if (!c.signal.aborted && !isCancel(e)) setError(message(e))
    } finally {
      if (task.current === c) {
        task.current = null
        if (!c.signal.aborted) setBusy('')
      }
    }
  }
  function cancel() {
    task.current?.abort()
    task.current = null
    setBusy('')
  }
  function cut(ranges: Interval[]) {
    return makeCut(includeDraft ? withCaptions(doc, lines) : doc, ranges)
  }
  function saveRange(r: Interval, value: string, pick?: Highlight) {
    void run('Saving clip', async signal => {
      await saveClip(cut([r]), value.trim())
      if (signal.aborted) return
      if (pick) setSaved(previous => new Set(previous).add(pick))
      toast('Clip saved to your library')
    })
  }
  function update(next: Line[], edited = true) {
    setError('')
    setLines(next)
    setDirty(edited)
    setPicks([])
    setChecked(new Set())
    setSaved(new Set())
    setOmitted(0)
  }
  function replace(cues: Cue[], from: string, notice: string) {
    if (!cues.length) throw new Error('No speech was found in the kept clips.')
    update(from === 'timeline' ? [...doc.captions].sort((a, b) => a.start - b.start) : asLines(cues), false)
    setInclude(false)
    setInfo(notice)
    setOrigin(from)
    setSearch('')
    setPage(0)
  }
  function patch(index: number, change: Partial<Cue>) {
    const next = [...lines]
    next[index] = { ...next[index], ...change }
    update(next)
  }
  function addLine() {
    const room = emptyTime(lines, total, cursor, 2)
    if (!room) {
      setError('Shorten an existing caption to make space for a new one.')
      return
    }
    const next = [...lines, { ...room, text: '' }].sort((a, b) => a.start - b.start)
    const index = next.findIndex(x => x.id === room.id)
    setSearch('')
    setPage(Math.floor(index / pageSize))
    update(next)
    requestAnimationFrame(() => document.getElementById('cp-line-' + room.id)?.focus())
  }
  function importFile(file: File) {
    void run('Reading subtitles', async signal => {
      if (file.size > 8 * 1024 * 1024) throw new Error('Choose a subtitle file under 8 MB.')
      const parsed = importSubtitles(await file.text(), total)
      if (signal.aborted) return
      const notice = [
        'Times follow the current edit. Imported text excludes links and formatting.',
        parsed.skipped ? 'Skipped ' + parsed.skipped + ' outside the timeline or unreadable.' : '',
        parsed.shortened ? 'The last line was trimmed to the video.' : '',
      ]
        .filter(Boolean)
        .join(' ')
      replace(parsed.cues, 'import', notice)
    })
  }
  function transcribeAudio() {
    if (!transcribe) return
    void run('Transcribing audio', async signal => {
      const cues = await transcribe(signal)
      if (signal.aborted) return
      const mapped = sourceTranscript(doc, cues)
      replace(mapped.cues, 'source', '')
      setSource(mapped)
    })
  }
  function exportFile() {
    void run('Saving subtitles', async signal => {
      const srt = new Blob([toSrt(lines, total)], { type: 'application/x-subrip' })
      if (await save(srt, title, signal)) toast('Subtitles saved')
    })
  }
  function commitLines() {
    if (clearTrack) {
      setConfirm({
        title: 'Remove all captions?',
        body: 'This clears the caption track. Undo restores the previous captions.',
        label: 'Remove captions',
        onConfirm: () => apply({ ...doc, captions: [] }),
      })
      return
    }
    const commit = () => apply(withCaptions(doc, lines))
    if (doc.captions.length && origin !== 'timeline') {
      setConfirm({
        title: 'Replace the caption track?',
        body: 'This replaces the current captions with your reviewed lines. Undo restores the previous track.',
        label: 'Replace captions',
        onConfirm: commit,
      })
    } else commit()
  }
  function requestPlan() {
    if (!plan) return
    void run('Finding highlights', async signal => {
      let response: Highlight[]
      try {
        response = await plan(timedLines(lines, total), instruction.trim(), signal)
      } catch (e) {
        if (signal.aborted) return
        if (props.provider === 'ChatGPT' && String(e).includes('ChatGPT usage limit reached')) {
          setLimited(true)
          return
        }
        setLimited(false)
        throw e
      }
      if (signal.aborted) return
      setLimited(false)
      const valid = reviewHighlights(response, total)
      setOmitted(response.length - valid.length)
      setPicks(valid)
      setChecked(new Set(valid))
      setSaved(new Set())
    })
  }
  function review(pick: Highlight) {
    setName(pick.title)
    setRange({ start: pick.start, end: pick.end })
    seek(pick.start)
    go('range')
  }
  const draftOption = hasDraft && !issue && (
    <label className="cp-check">
      <input type="checkbox" checked={include} onChange={e => setInclude(e.target.checked)} />
      {doc.captions.length ? 'Replace clip captions with the transcript' : 'Include transcript as captions'}
    </label>
  )
  const snapshot = preview && <Snapshot preview={preview} cursor={cursor} />
  const localProject = !!props.transcriptionProvider && !transcribe
  const connectButton = (target: 'transcribe' | 'edit') => (
    <button className="btn small" onClick={() => finish(() => connect(target))}>
      {target === 'transcribe' && localProject ? 'Save to cloud' : 'Connect'}
    </button>
  )
  if (props.mode !== 'motion') return null
  return (
    <Dialog title="Clips" className="sc-clips" onClose={() => finish(close)} locked={!!busy || !!confirm}>
      <Options<View> options={views} value={view} onChange={go} disabled={!!busy} label="Clip tools" />
      <fieldset disabled={!!busy} className="cp-panel">
        {view === 'range' && (
          <>
            <div className="cp-summary">
              {snapshot}
              <div>
                <label className="field">
                  Clip name
                  <input
                    className="textbox"
                    value={name}
                    onChange={e => setName(e.target.value)}
                    maxLength={100}
                  />
                </label>
                <div className="cp-meta">
                  <Clock3 size={14} />
                  {invalid ? 'Choose a range' : stamp(range.end - range.start) + ' selected'}
                </div>
              </div>
            </div>
            <RangeRail doc={doc} total={total} cursor={cursor} range={range} seek={seek} change={setRange} />
            <div className="cp-fields">
              {(['start', 'end'] as const).map(edge => {
                const label = edge === 'start' ? 'Start' : 'End'
                const pick = (n: number) => setRange({ ...range, [edge]: n })
                return (
                  <div key={edge}>
                    <div className="cp-line-head">
                      <b>{label}</b>
                      <button
                        className="link"
                        aria-label={'Set ' + edge + ' to playhead'}
                        disabled={!!rangeIssue({ ...range, [edge]: cursor }, total)}
                        onClick={() => pick(cursor)}
                      >
                        Use playhead
                      </button>
                    </div>
                    <div className="cp-time-wrap">
                      <TimeInput label={label} value={range[edge]} total={total} change={pick} />
                      <IconButton
                        label={'Go to ' + edge}
                        disabled={!!invalid}
                        onClick={() => seek(edge === 'start' ? range.start : range.end - 0.001)}
                      >
                        <LocateFixed size={15} />
                      </IconButton>
                    </div>
                  </div>
                )
              })}
            </div>
            <div className="cp-presets">
              {[5, 15, 30]
                .filter(len => total > len)
                .map(len => (
                  <button
                    key={len}
                    className="btn small"
                    onClick={() => {
                      const start = Math.min(cursor, total - len)
                      setRange({ start, end: start + len })
                    }}
                  >
                    {len}s
                  </button>
                ))}
              <button className="btn small" onClick={() => setRange({ start: 0, end: total })}>
                Full video
              </button>
            </div>
            <ErrorText error={invalid} />
            {draftOption}
            <p className="cp-note">
              Save clip adds an editable copy to your library. Trim project changes this timeline and can be
              undone.
            </p>
            <div className="dialog-actions">
              <button
                className="btn"
                disabled={!!invalid || (range.start === 0 && range.end === total)}
                onClick={() => finish(() => apply(cut([range])), !!includeDraft)}
              >
                Trim project
              </button>
              <button
                className="btn primary"
                disabled={!!invalid || !name.trim()}
                onClick={() => saveRange(range, name)}
              >
                <CopyPlus size={16} /> Save clip
              </button>
            </div>
          </>
        )}
        {view === 'transcript' && (
          <>
            <div className="cp-actions">
              <input
                hidden
                type="file"
                accept=".srt,.vtt,text/vtt,application/x-subrip"
                aria-label="Subtitle file"
                ref={picker}
                onChange={e => {
                  const file = e.target.files?.[0]
                  e.target.value = ''
                  if (file) finish(() => importFile(file))
                }}
              />
              <button className="btn small" onClick={() => picker.current?.click()}>
                <FileInput size={15} />
                Import subtitles
              </button>
              <button className="btn small" onClick={exportFile} disabled={!lines.length || !!issue}>
                <FileOutput size={15} />
                Export SRT
              </button>
              {doc.captions.length > 0 && (origin !== 'timeline' || dirty) && (
                <button className="link" onClick={() => finish(() => replace(doc.captions, 'timeline', ''))}>
                  Use current captions
                </button>
              )}
              {source?.cues.length && (origin !== 'source' || dirty) ? (
                <button className="link" onClick={() => finish(() => replace(source.cues, 'source', ''))}>
                  Use source transcript
                </button>
              ) : null}
            </div>
            <div className="cp-callout">
              <AudioLines size={18} />
              <div>
                <b>{transcribe ? props.transcriptionProvider || 'Transcription' : 'Transcribe audio'}</b>
                <p>
                  {transcribe
                    ? props.transcriptionProvider === 'Local Whisper' ||
                      props.transcriptionProvider === 'Whisper on your server'
                      ? 'Your Stillcut server processes the original audio, including muted and trimmed sections.'
                      : 'Your server sends the original audio to ' +
                        (props.transcriptionProvider || 'your transcription provider') +
                        ', including muted and trimmed sections.'
                    : localProject
                      ? 'To use ' +
                        props.transcriptionProvider +
                        ', first save your project and original recording privately on your server. This includes muted and trimmed sections.'
                      : 'Connect a transcription service or import an SRT or VTT timed to this edit.'}
                </p>
              </div>
              {transcribe ? (
                <button className="btn small" onClick={() => finish(transcribeAudio)}>
                  Transcribe
                </button>
              ) : (
                connectButton('transcribe')
              )}
            </div>
            {info && <p className="cp-note">{info}</p>}
            {origin === 'source' && source?.clipped && (
              <p className="cp-note cp-warning">
                Check words at cut points. A line can include speech from outside a trim.
              </p>
            )}
            <div className="cp-line-head">
              <b>{lines.length === 1 ? '1 line' : lines.length + ' lines'}</b>
              {(lines.length > pageSize || search) && (
                <label className="cp-search">
                  <Search size={14} />
                  <input
                    type="search"
                    aria-label="Search transcript"
                    placeholder="Search transcript"
                    value={search}
                    onChange={e => {
                      setSearch(e.target.value)
                      setPage(0)
                    }}
                  />
                </label>
              )}
              <button
                className="btn small quiet"
                onClick={addLine}
                disabled={!!issue || lines.length >= maxLines}
              >
                <Plus size={14} />
                Add line
              </button>
            </div>
            {lines.length ? (
              <>
                <div className="cp-list cp-lines" key={currentPage}>
                  {!matches.length && <p className="cp-note">No matching lines.</p>}
                  {matches.slice(first, first + pageSize).map(({ c, i }) => (
                    <div
                      className="cp-row"
                      key={c.id}
                      data-invalid={issue?.index === i || undefined}
                      onFocus={() => setEditing(c.id)}
                      onBlur={e => {
                        if (!e.currentTarget.contains(e.relatedTarget)) setEditing('')
                      }}
                    >
                      <div className="cp-row-times">
                        <TimeInput
                          label={'Line ' + (i + 1) + ' start'}
                          value={c.start}
                          total={total}
                          change={start => patch(i, { start })}
                        />
                        <TimeInput
                          label={'Line ' + (i + 1) + ' end'}
                          value={c.end}
                          total={total}
                          change={end => patch(i, { end })}
                        />
                      </div>
                      <textarea
                        id={'cp-line-' + c.id}
                        value={c.text}
                        rows={2}
                        maxLength={Math.max(maxText, c.text.length)}
                        aria-label={'Caption ' + (i + 1)}
                        placeholder="Caption text"
                        onChange={e => patch(i, { text: e.target.value })}
                      />
                      <div className="cp-row-tools">
                        <IconButton
                          label={'Go to line ' + (i + 1)}
                          onClick={() => seek(c.start)}
                          disabled={!Number.isFinite(c.start)}
                          aria-pressed={cursor >= c.start && cursor < c.end}
                        >
                          <LocateFixed size={14} />
                        </IconButton>
                        <IconButton
                          label={'Delete line ' + (i + 1)}
                          className="danger"
                          onClick={() => update(lines.filter(x => x.id !== c.id))}
                        >
                          <Trash2 size={14} />
                        </IconButton>
                      </div>
                    </div>
                  ))}
                </div>
                {pages > 1 && (
                  <div className="cp-pages">
                    <IconButton
                      label="Previous lines"
                      disabled={!currentPage}
                      onClick={() => setPage(currentPage - 1)}
                    >
                      <ChevronLeft size={16} />
                    </IconButton>
                    {first + 1}–{Math.min(first + pageSize, matches.length)} of {matches.length}
                    <IconButton
                      label="Next lines"
                      disabled={currentPage + 1 >= pages}
                      onClick={() => setPage(currentPage + 1)}
                    >
                      <ChevronRight size={16} />
                    </IconButton>
                  </div>
                )}
              </>
            ) : (
              <p className="cp-note">
                Add a line at the playhead or import subtitles. You can edit the timing and text before
                applying them.
              </p>
            )}
            {issue && (
              <div className="cp-line-head">
                <ErrorText error={issue.message} />
                <button
                  className="link"
                  onClick={() => {
                    setSearch('')
                    setPage(Math.floor(issue.index / pageSize))
                    requestAnimationFrame(() =>
                      document.getElementById('cp-line-' + lines[issue.index].id)?.focus(),
                    )
                  }}
                >
                  Show line
                </button>
              </div>
            )}
            <div className="dialog-actions">
              <button className="btn quiet" onClick={() => go('ai')}>
                Review for AI edit
              </button>
              <button
                className="btn primary"
                disabled={!!issue || (!hasDraft && !clearTrack)}
                onClick={commitLines}
              >
                {clearTrack ? 'Remove captions' : 'Apply captions'}
              </button>
            </div>
          </>
        )}
        {view === 'ai' && (
          <>
            <div className="cp-callout">
              <Captions size={18} />
              <div>
                <b>
                  {lines.length
                    ? lines.length + ' timed ' + (lines.length === 1 ? 'line' : 'lines')
                    : 'Add a transcript'}
                </b>
                <p>
                  {issue
                    ? issue.message
                    : lines.length
                      ? origin === 'source' && source?.clipped
                        ? 'Review the lines before sending. Words near a cut may come from trimmed audio.'
                        : 'Check the transcript for private details before sending it.'
                      : 'Use your caption track, import subtitles or transcribe the audio.'}
                </p>
              </div>
              <button className="btn small" onClick={() => go('transcript')}>
                {lines.length ? 'Review text' : 'Add transcript'}
              </button>
            </div>
            {plan ? (
              <>
                <label className="field">
                  What should the edit include?
                  <textarea
                    className="textbox"
                    rows={2}
                    placeholder="Find the clearest 15 seconds of the demo."
                    aria-label="Editing request"
                    value={instruction}
                    maxLength={1000}
                    onChange={e => {
                      setInstruction(e.target.value)
                      setPicks([])
                      setChecked(new Set())
                      setSaved(new Set())
                      setOmitted(0)
                    }}
                  />
                </label>
                {props.provider === 'ChatGPT' && <PlanUsage limited={limited} />}
                <div className="cp-request">
                  <p className="cp-note">
                    Only your timed text and request go to {props.provider || 'your connected provider'} when
                    you choose Find highlights.
                  </p>
                  <button
                    className={'btn small' + (picks.length || limited ? '' : ' primary')}
                    onClick={requestPlan}
                    disabled={!lines.length || !!issue || !instruction.trim()}
                  >
                    <WandSparkles size={15} />
                    Find highlights
                  </button>
                </div>
              </>
            ) : (
              <div className="cp-callout">
                <WandSparkles size={17} />
                <div>
                  <b>Connect an editing provider</b>
                  <p>Find highlights from timed text. You can also choose a range yourself.</p>
                </div>
                {connectButton('edit')}
              </div>
            )}
            {picks.length > 0 && (
              <>
                <div className="cp-summary cp-review">
                  {snapshot}
                  <div>
                    <b>
                      {selected.length} selected · {stamp(length)}
                    </b>
                    <p className="cp-note">Joined in timeline order. Overlapping ranges play once.</p>
                  </div>
                </div>
                {omitted > 0 && <p className="cp-note cp-warning">Skipped {omitted} invalid ranges.</p>}
                <div className="cp-list cp-picks">
                  {picks.map((p, index) => (
                    <div key={index} className="cp-pick">
                      <label className="cp-check">
                        <input
                          type="checkbox"
                          checked={checked.has(p)}
                          onChange={e => {
                            const next = new Set(checked)
                            if (e.target.checked) next.add(p)
                            else next.delete(p)
                            setChecked(next)
                          }}
                        />
                        <b>{p.title}</b>
                      </label>
                      <button className="cp-stamp" onClick={() => seek(p.start)}>
                        <LocateFixed size={13} />
                        {stamp(p.start)} – {stamp(p.end)}
                      </button>
                      {p.reason && <p className="cp-note">{p.reason}</p>}
                      <div className="cp-actions">
                        <button className="btn small quiet" onClick={() => review(p)}>
                          Adjust range
                        </button>
                        <button
                          className="btn small"
                          disabled={saved.has(p)}
                          onClick={() => saveRange(p, p.title, p)}
                        >
                          {saved.has(p) ? (
                            <>
                              <Check size={14} />
                              Saved
                            </>
                          ) : (
                            'Save clip'
                          )}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                {draftOption}
                <div className="dialog-actions">
                  <p className="cp-note">Updates this project. You can undo it.</p>
                  <button
                    className={limited ? 'btn' : 'btn primary'}
                    disabled={!selected.length}
                    onClick={() => finish(() => apply(cut(selected)), !!includeDraft)}
                  >
                    Join highlights
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </fieldset>
      {busy && (
        <div className="cp-running" role="status">
          <Spinner size={16} />
          {busy}…
          {cancellable && (
            <button className="btn small quiet" onClick={cancel}>
              Cancel
            </button>
          )}
        </div>
      )}
      <ErrorText error={error} />
      {confirm && <Confirm {...confirm} onClose={() => setConfirm(undefined)} />}
    </Dialog>
  )
}
