import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Copy,
  FileArchive,
  FileVideo,
  FolderOpen,
  Image,
  LockKeyhole,
  Plus,
  Subtitles,
  Video,
} from 'lucide-react'
import { Dialog, ErrorText, IconButton, Options, Spinner, Toggle } from '../ui'
import { fmtBytes } from '../platform'
import { listProjects } from '../projects'
import { accept, catalog, type Batch, type Entry } from './catalog'
import { reviewOriginals } from './originals'
import { saveEntry, type Progress, type Result } from './save'
import { plain, type Provider } from './sidecars'
import { extend, initialSelection, release, type Input, type Selection } from './sources'
import './imports.css'

type Props = { close: () => void; finished: (count: number) => void }
type Stage = 'choose' | 'reading' | 'review' | 'saving' | 'summary'
type Current = { index: number; step: Progress }
const providers = {
  loom: {
    name: 'Loom',
    title: 'Bring your Loom videos',
    hint: 'Choose downloaded MP4s and their matching captions, transcripts or CSV report.',
    more: 'Download your videos and available SRT captions from Loom. Name related files alike, such as Tour.mp4 and Tour.srt. A CSV can match by filename, title or Loom video ID. Links alone can’t import a video.',
  },
  cap: {
    name: 'Cap',
    title: 'Bring your Cap projects',
    hint: 'Choose exported videos, a Cap project folder or a ZIP. You can review unfinished recordings separately.',
    more: 'Export a finished video in Cap to keep your edits and masks. Include SRT or VTT for editable captions. When a project has no render, you can separately review eligible unedited screen takes. Nothing is selected in that review until you choose it.',
  },
  other: {
    name: 'Other',
    title: 'Bring your recordings',
    hint: 'Choose photos, screenshots or video files with their matching captions and metadata.',
    more: 'Choose PNG, JPEG, WebP, MP4, MOV or WebM, plus related SRT, VTT, TXT, JSON or CSV files. Keep matching names together. Available codecs depend on your device.',
  },
} as const
const sourceTabs = (Object.keys(providers) as Provider[]).map(id => ({ id, content: providers[id].name }))
const plural = (n: number, singular: string, plural = singular + 's') =>
  n + ' ' + (n === 1 ? singular : plural)
const pageSize = 20
const empty = (): Batch => ({ items: [], notices: [] })

function Artwork() {
  return (
    <div className="im-art" aria-hidden="true">
      <i>
        <Image />
      </i>
      <i>
        <Subtitles />
      </i>
      <i>
        <Video />
      </i>
    </div>
  )
}
function Notes({ batch }: { batch: Batch }) {
  if (!batch.notices.length) return null
  return (
    <details className="im-notes" open={!batch.items.length}>
      <summary>{plural(batch.notices.length, 'import note')}</summary>
      <ul>
        {batch.notices.slice(0, 100).map(({ name, note }, index) => (
          <li key={index}>
            <strong>{name}</strong> · {note}
          </li>
        ))}
      </ul>
      {batch.notices.length > 100 && <p>Showing the first 100 notes.</p>}
    </details>
  )
}
function summaryOf(item: Entry) {
  const { extras, file } = item
  const notes = [fmtBytes(file.size)]
  if (item.original) return 'Original screen track · ' + notes[0]
  if (extras.cues?.length) notes.push(plural(extras.cues.length, 'caption'))
  if (extras.transcript) notes.push('Transcript')
  if (extras.tags?.length) notes.push(plural(extras.tags.length, 'tag'))
  if (extras.chapters?.length) notes.push(plural(extras.chapters.length, 'chapter'))
  if (extras.description) notes.push('Description')
  return notes.join(' · ')
}

function ItemList({
  items,
  selected,
  onChange,
  results,
}: {
  items: Entry[]
  selected: (file: Input) => boolean
  onChange: (file: Input) => void
  results?: Map<Input, Result>
}) {
  const [page, setPage] = useState(0)
  const pages = Math.ceil(items.length / pageSize)
  const first = page * pageSize
  return (
    <>
      <div
        className="im-files"
        role="list"
        aria-label={results ? 'Import results' : 'Files to import'}
        key={page}
      >
        {items.slice(first, first + pageSize).map((item, i) => {
          const { file, name, title, video } = item
          const displayPath =
            'archive' in file
              ? file.archive + ' / ' + plain(file.webkitRelativePath.split('/').slice(1).join(' / '), 512)
              : item.original
                ? plain(file.webkitRelativePath.split('/').join(' / '), 512)
                : ''
          const result = results?.get(file)
          const state = result?.state
          const note = result && 'note' in result && result.note
          const detail = !results
            ? summaryOf(item)
            : state === 'saved'
              ? 'Imported'
              : state === 'duplicate'
                ? 'Duplicate skipped'
                : state === 'failed'
                  ? 'Import failed'
                  : 'Not imported'
          return (
            <div
              role="listitem"
              key={first + i}
              data-result={state}
              data-original={item.original || undefined}
            >
              <label className="im-row" title={displayPath || name}>
                {!results ? (
                  <input
                    type="checkbox"
                    checked={selected(file)}
                    aria-label={'Include ' + title}
                    aria-description={item.original ? displayPath : undefined}
                    onChange={() => onChange(file)}
                  />
                ) : state === 'saved' ? (
                  <Check size={17} />
                ) : state === 'failed' ? (
                  <CircleAlert size={17} />
                ) : state === 'duplicate' ? (
                  <Copy size={16} />
                ) : (
                  <span />
                )}
                <span className={'im-symbol' + (video ? '' : ' im-image')}>
                  {video ? <FileVideo /> : <Image />}
                </span>
                <span>
                  <strong>{title}</strong>
                  {displayPath && <small className="im-path">{displayPath}</small>}
                  <small>{detail}</small>
                  {note && <small className="im-note">{note}</small>}
                </span>
              </label>
            </div>
          )
        })}
      </div>
      {pages > 1 && (
        <div className="im-pages">
          <IconButton label="Previous files" disabled={!page} onClick={() => setPage(page - 1)}>
            <ChevronLeft size={16} />
          </IconButton>
          <span>
            {first + 1}–{Math.min(items.length, first + pageSize)} of {items.length}
          </span>
          <IconButton label="Next files" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
            <ChevronRight size={16} />
          </IconButton>
        </div>
      )}
    </>
  )
}

export default function Migration({ close, finished }: Props) {
  const [stage, setStage] = useState<Stage>('choose')
  const [provider, setProvider] = useState<Provider>('loom')
  const [batch, setBatch] = useState<Batch>(empty)
  const [excluded, setExcluded] = useState(new Set<Input>())
  const [originals, setOriginals] = useState<Batch>()
  const [confirmed, setConfirmed] = useState(new Set<Input>())
  const [captions, setCaptions] = useState(true)
  const [skipDuplicates, setSkipDuplicates] = useState(true)
  const [error, setError] = useState('')
  const [pickerHint, setPickerHint] = useState(false)
  const [drag, setDrag] = useState(false)
  const [reading, setReading] = useState('')
  const [stopping, setStopping] = useState(false)
  const [stopped, setStopped] = useState(false)
  const [current, setCurrent] = useState<Current>()
  const [results, setResults] = useState(new Map<Input, Result>())
  const [imported, setImported] = useState(0)
  const source = providers[provider]
  const files = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)
  const zip = useRef<HTMLInputElement>(null)
  const work = useRef<AbortController | null>(null)
  const selection = useRef<Selection>(initialSelection())
  const panel = useRef<HTMLDivElement>(null)
  const [folders] = useState(() => 'webkitdirectory' in document.createElement('input'))
  const active = stage === 'reading' || stage === 'saving'
  const visible = originals ?? batch
  const queue = useMemo(
    () =>
      originals
        ? originals.items.filter(item => confirmed.has(item.file))
        : batch.items.filter(item => !excluded.has(item.file)),
    [originals, confirmed, batch, excluded],
  )
  const count = queue.length
  const timed = queue.some(item => item.extras.cues?.length)
  const bytes = useMemo(() => queue.reduce((sum, item) => sum + item.file.size, 0), [queue])

  useEffect(() => {
    // Some desktop browsers dismiss native pickers in small windows. A
    // cancellation can also be deliberate, so keep the selection and offer
    // a hint without treating it as an error or retrying the picker.
    const inputs = [files.current, folder.current, zip.current]
    const compact = () => window.innerWidth < 400 || window.innerHeight < 300
    const cancel = () => {
      if (compact() && !window.matchMedia('(pointer: coarse)').matches) setPickerHint(true)
    }
    const resize = () => {
      if (!compact()) setPickerHint(false)
    }
    for (const input of inputs) input?.addEventListener('cancel', cancel)
    window.addEventListener('resize', resize)
    return () => {
      for (const input of inputs) input?.removeEventListener('cancel', cancel)
      window.removeEventListener('resize', resize)
    }
  }, [])
  useEffect(
    () => () => {
      work.current?.abort()
      work.current = null
      release(selection.current)
    },
    [],
  )
  useEffect(() => {
    setPickerHint(false)
    if (stage === 'choose') return
    panel.current?.scrollTo(0, 0)
    panel.current?.focus({ preventScroll: true })
    if (stage !== 'saving') return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [stage, originals])
  const finish = () => (imported ? finished(imported) : close())
  function reset() {
    if (originals) {
      setOriginals(undefined)
      setConfirmed(new Set())
      setError('')
      return
    }
    release(selection.current)
    selection.current = initialSelection()
    setBatch(empty())
    setError('')
    setExcluded(new Set())
    setStage('choose')
  }
  function stop() {
    setStopping(true)
    work.current?.abort()
  }
  async function review(newFiles: File[]) {
    if (!newFiles.length || work.current || originals || stage === 'summary') return
    const previous = selection.current
    let input: Selection | undefined
    const task = new AbortController()
    work.current = task
    setReading('')
    setError('')
    setStopping(false)
    setStage('reading')
    try {
      input = await extend(previous, newFiles, task.signal, setReading)
      const data = await catalog(input, provider, task.signal, (done, total) =>
        setReading(done + ' of ' + plural(total, 'companion file')),
      )
      task.signal.throwIfAborted()
      if (!data.notices.length && !data.items.length) throw new Error('Empty')
      selection.current = input
      setBatch(data)
      setStage('review')
    } catch {
      if (input) release(input, previous)
      if (!task.signal.aborted) setError('No readable files found. Choose an exported video or image.')
      setStage(
        previous.files.length || previous.archives.length || previous.notices.length ? 'review' : 'choose',
      )
    } finally {
      work.current = null
    }
  }
  async function reviewTakes() {
    if (!batch.unrendered || work.current || originals) return
    const task = new AbortController()
    work.current = task
    setError('')
    setReading('Checking Cap recording metadata')
    setStopping(false)
    setStage('reading')
    try {
      const data = await reviewOriginals(batch.unrendered, task.signal, (done, total) =>
        setReading(done + ' of ' + plural(total, 'Cap project')),
      )
      task.signal.throwIfAborted()
      setConfirmed(new Set())
      setOriginals(data)
    } catch {
      if (!task.signal.aborted) setError('Couldn’t read these projects. Try an exported MP4.')
    } finally {
      work.current = null
      setStage('review')
    }
  }
  function change(event: ChangeEvent<HTMLInputElement>) {
    const input = Array.from(event.currentTarget.files || [])
    event.currentTarget.value = ''
    void review(input)
  }
  function drop(event: DragEvent) {
    event.stopPropagation()
    event.preventDefault()
    setDrag(false)
    if (active || stage === 'summary' || originals) return
    if (!event.dataTransfer.files.length) {
      setError('Choose local files. Stillcut doesn’t fetch shared links.')
      return
    }
    if (Array.from(event.dataTransfer.items).some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
      setError(
        folders
          ? 'Use Choose folder to include subfolders.'
          : 'Choose the exported files inside your folder.',
      )
      return
    }
    void review(Array.from(event.dataTransfer.files))
  }
  function toggle(file: Input) {
    const next = new Set(originals ? confirmed : excluded)
    if (next.has(file)) next.delete(file)
    else next.add(file)
    if (originals) setConfirmed(next)
    else setExcluded(next)
  }

  async function save() {
    if (!count || work.current) return
    const task = new AbortController()
    work.current = task
    const signal = task.signal
    const done = new Map<Input, Result>()
    setError('')
    setStopped(false)
    setStopping(false)
    setCurrent(undefined)
    setStage('saving')
    const run = async () => {
      const known = new Set((await listProjects()).map(p => p.importKey).filter((k): k is string => !!k))
      for (const [index, item] of queue.entries()) {
        signal.throwIfAborted()
        const result = await saveEntry(
          item,
          known,
          { skipDuplicates, captions },
          step => setCurrent({ index, step }),
          signal,
        )
        done.set(item.file, result)
      }
    }
    try {
      if (navigator.locks) await navigator.locks.request('stillcut-library-import', { signal }, run)
      else await run()
    } catch {
      if (!signal.aborted) setError('Couldn’t open the local library. Check available storage and try again.')
    } finally {
      work.current = null
      release(selection.current)
      selection.current = initialSelection()
      setResults(done)
      setImported([...done.values()].filter(r => r.state === 'saved').length)
      setStopped(signal.aborted && done.size < count)
      setStage('summary')
    }
  }

  const item = current && queue[current.index]
  const step = current?.step
  const readingBytes = step?.state === 'checking' || step?.state === 'unpacking'
  const archiveWeight = item && 'archive' in item.file ? 0.35 : 0
  const stageProgress =
    readingBytes && item
      ? step.state === 'unpacking'
        ? (step.bytes / item.file.size) * archiveWeight
        : archiveWeight + (step.bytes / item.file.size) * (0.65 - archiveWeight)
      : step?.state === 'decoding'
        ? 0.65
        : 0.85
  const processed = current?.index || 0
  const saved = [...results.values()]
  const duplicates = saved.filter(r => r.state === 'duplicate').length
  const failed = saved.filter(r => r.state === 'failed').length
  const summary = [
    imported + ' imported',
    duplicates ? plural(duplicates, 'duplicate') : '',
    failed ? failed + ' failed' : '',
    count - results.size > 0 ? count - results.size + ' not imported' : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <Dialog title="Import library" className="sc-migration" onClose={finish} locked={active}>
      <input
        hidden
        type="file"
        multiple
        ref={files}
        accept={accept}
        aria-label="Choose files"
        onChange={change}
      />
      <input
        hidden
        type="file"
        multiple
        ref={zip}
        accept=".zip,application/zip,application/x-zip-compressed"
        aria-label="Choose ZIP"
        onChange={change}
      />
      {folders && (
        <input
          hidden
          type="file"
          multiple
          ref={element => {
            if (element) element.webkitdirectory = true
            folder.current = element
          }}
          aria-label="Choose folder"
          onChange={change}
        />
      )}
      <div
        className="im-panel"
        ref={panel}
        tabIndex={-1}
        onDrop={drop}
        onDragOver={e => {
          e.stopPropagation()
          e.preventDefault()
          if (!active && stage === 'choose') setDrag(true)
        }}
        onDragLeave={e => {
          e.stopPropagation()
          if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDrag(false)
        }}
      >
        {stage === 'choose' ? (
          <>
            <Options
              label="Import source"
              value={provider}
              options={sourceTabs}
              onChange={value => {
                setProvider(value)
                setError('')
              }}
              className="im-source"
            />
            <section className={'im-drop' + (drag ? ' im-over' : '')}>
              <Artwork />
              <h3>{drag ? 'Drop your files here' : source.title}</h3>
              <p>{source.hint}</p>
              <div className="im-select">
                <button
                  type="button"
                  className="btn primary"
                  aria-label="Choose files"
                  onClick={() => files.current?.click()}
                >
                  <Plus size={16} />
                  <span className="im-full">Choose files</span>
                  <span className="im-short">Files</span>
                </button>
                {folders && (
                  <button
                    type="button"
                    className="btn"
                    aria-label="Choose folder"
                    onClick={() => folder.current?.click()}
                  >
                    <FolderOpen size={16} />
                    <span className="im-full">Choose folder</span>
                    <span className="im-short">Folder</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn"
                  aria-label="Choose ZIP"
                  onClick={() => zip.current?.click()}
                >
                  <FileArchive size={16} />
                  <span className="im-full">Choose ZIP</span>
                  <span className="im-short">ZIP</span>
                </button>
              </div>
            </section>
            <details className="im-help" key={provider}>
              <summary>What can I bring over?</summary>
              <p>{source.more}</p>
              <p>
                Choose an unencrypted ZIP to keep matching files and subfolders together. Each archive is
                reviewed separately.
              </p>
            </details>
            <div className="im-private">
              <LockKeyhole size={14} />
              Saved on this device. Nothing is uploaded.
            </div>
          </>
        ) : stage === 'reading' || stage === 'saving' ? (
          <section className="im-processing">
            <Spinner size={24} />
            <h3 role="status">
              {stopping
                ? 'Stopping import…'
                : stage === 'reading'
                  ? 'Matching files…'
                  : current
                    ? 'Importing ' + (processed + 1) + ' of ' + count
                    : 'Opening your library…'}
            </h3>
            {current && item && stage === 'saving' ? (
              <>
                <strong>{item.title}</strong>
                <progress
                  aria-label="Import progress"
                  aria-valuetext={processed + ' of ' + count + ' processed'}
                  value={processed + stageProgress}
                  max={count}
                />
                <p>
                  {stopping
                    ? 'Already saved files stay in your library.'
                    : readingBytes
                      ? (step.state === 'unpacking' ? 'Unpacking ' : 'Checking ') +
                        fmtBytes(step.bytes) +
                        ' of ' +
                        fmtBytes(item.file.size)
                      : step?.state === 'decoding'
                        ? 'Reading media…'
                        : 'Saving on this device…'}
                </p>
              </>
            ) : (
              <p>{stage === 'reading' && reading ? reading : 'Working on this device'}</p>
            )}
            <button type="button" className="btn" disabled={stopping} onClick={stop}>
              {stage === 'saving' ? 'Stop import' : 'Cancel'}
            </button>
          </section>
        ) : (
          <>
            {stage === 'review' ? (
              <div className="im-heading">
                <div>
                  <h3 role="status">
                    {visible.items.length
                      ? count + ' of ' + visible.items.length + ' selected'
                      : originals
                        ? 'No confirmed screen takes'
                        : batch.unrendered
                          ? 'No rendered videos'
                          : 'No media found'}
                  </h3>
                  {count > 0 && <small>{fmtBytes(bytes)} of media</small>}
                </div>
                {!originals && !!batch.items.length && (
                  <button
                    className="link"
                    type="button"
                    onClick={() =>
                      setExcluded(
                        count === batch.items.length ? new Set(batch.items.map(x => x.file)) : new Set(),
                      )
                    }
                  >
                    {count === batch.items.length ? 'Clear selection' : 'Select all'}
                  </button>
                )}
              </div>
            ) : (
              <div className="im-finished" role="status">
                <h3>
                  {stopped ? 'Import stopped' : failed || error ? 'Import needs review' : 'Import complete'}
                </h3>
                <p>{summary}</p>
              </div>
            )}
            {stage === 'review' && originals && !!originals.items.length && (
              <section className="im-originals im-caution">
                <CircleAlert size={18} aria-hidden />
                <div>
                  <strong>Unedited originals</strong>
                  <p>
                    Cap’s cuts and masks are missing. Private details may be visible. Choose each screen take
                    to save separately on this device. No separate audio or camera tracks are included.
                  </p>
                </div>
              </section>
            )}
            {!!visible.items.length && (
              <ItemList
                key={stage + (originals ? '-originals' : '')}
                items={stage === 'review' ? visible.items : queue}
                selected={file => (originals ? confirmed.has(file) : !excluded.has(file))}
                onChange={toggle}
                results={stage === 'summary' ? results : undefined}
              />
            )}
            {stage === 'review' && !originals && batch.unrendered && (
              <section className="im-originals">
                <FolderOpen size={18} aria-hidden />
                <div>
                  <strong>{plural(batch.unrendered.projects.length, 'Cap project')} without a render</strong>
                  <p>
                    Original screen takes may reveal trimmed or masked content. Check recording metadata to
                    review them in a separate, local import.
                  </p>
                  <button type="button" className="link" onClick={reviewTakes}>
                    Review unedited takes <ArrowRight size={14} aria-hidden />
                  </button>
                </div>
              </section>
            )}
            <Notes batch={visible} />
            {stage === 'review' && (
              <>
                {!!count && (
                  <div className="im-switches">
                    <div>
                      <span>Skip duplicate media</span>
                      <Toggle
                        label="Skip duplicate media"
                        checked={skipDuplicates}
                        onChange={setSkipDuplicates}
                      />
                    </div>
                    {timed && (
                      <div>
                        <span>
                          Add captions to timeline
                          <small>
                            {captions
                              ? 'Editable captions will appear in exports.'
                              : 'Keep the transcript off the video.'}
                          </small>
                        </span>
                        <Toggle label="Add captions to timeline" checked={captions} onChange={setCaptions} />
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        )}
        <ErrorText error={error} />
      </div>
      {pickerHint && (
        <p className="im-picker-hint" role="status">
          Picker didn’t open? Enlarge the window or drop a ZIP here.
        </p>
      )}
      {stage === 'review' ? (
        <div className="dialog-actions">
          <button type="button" className="btn quiet" onClick={reset}>
            <ArrowLeft size={15} />
            Back
          </button>
          {!originals && (
            <button type="button" className="btn" onClick={() => files.current?.click()}>
              Add files
            </button>
          )}
          <button type="button" className="btn primary" disabled={!count} onClick={save}>
            {originals
              ? count
                ? 'Import ' + plural(count, 'original')
                : 'Import originals'
              : 'Import' + (count ? ' ' + count : '')}
            <ArrowRight size={15} />
          </button>
        </div>
      ) : stage === 'summary' ? (
        <div className="dialog-actions">
          <button type="button" className="btn primary" onClick={finish}>
            {imported ? 'View library' : 'Done'}
            <ArrowRight size={15} />
          </button>
        </div>
      ) : null}
    </Dialog>
  )
}
