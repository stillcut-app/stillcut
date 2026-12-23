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
    hint: 'Choose exported files or a folder of .cap projects containing rendered videos.',
    more: 'Export a finished video in Cap first. Include SRT or VTT for editable captions. Stillcut skips raw tracks and private cuts. If your video already shows captions, turn off “Add captions to timeline” at review.',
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
  if (extras.cues?.length) notes.push(plural(extras.cues.length, 'caption'))
  if (extras.transcript) notes.push('Transcript')
  if (extras.tags?.length) notes.push(plural(extras.tags.length, 'tag'))
  if (extras.chapters?.length) notes.push(plural(extras.chapters.length, 'chapter'))
  if (extras.description) notes.push('Description')
  return notes.join(' · ')
}

function ItemList({
  items,
  excluded,
  onChange,
  results,
}: {
  items: Entry[]
  excluded: Set<Input>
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
          const archivePath =
            'archive' in file
              ? file.archive + ' / ' + plain(file.webkitRelativePath.split('/').slice(1).join(' / '), 512)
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
            <div role="listitem" key={first + i} data-result={state}>
              <label className="im-row" title={archivePath || name}>
                {!results ? (
                  <input
                    type="checkbox"
                    checked={!excluded.has(file)}
                    aria-label={'Include ' + title}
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
                  {archivePath && <small className="im-path">{archivePath}</small>}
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
  const [captions, setCaptions] = useState(true)
  const [skipDuplicates, setSkipDuplicates] = useState(true)
  const [error, setError] = useState('')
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
  const queue = useMemo(() => batch.items.filter(item => !excluded.has(item.file)), [batch.items, excluded])
  const count = queue.length
  const timed = queue.some(item => item.extras.cues?.length)
  const bytes = useMemo(() => queue.reduce((sum, item) => sum + item.file.size, 0), [queue])

  useEffect(
    () => () => {
      work.current?.abort()
      work.current = null
      release(selection.current)
    },
    [],
  )
  useEffect(() => {
    if (stage === 'choose') return
    panel.current?.focus({ preventScroll: true })
    if (stage !== 'saving') return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [stage])
  const finish = () => (imported ? finished(imported) : close())
  function reset() {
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
    if (!newFiles.length || work.current) return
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
  function change(event: ChangeEvent<HTMLInputElement>) {
    const input = Array.from(event.currentTarget.files || [])
    event.currentTarget.value = ''
    void review(input)
  }
  function drop(event: DragEvent) {
    event.stopPropagation()
    event.preventDefault()
    setDrag(false)
    if (active || stage === 'summary') return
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
    const next = new Set(excluded)
    if (next.has(file)) next.delete(file)
    else next.add(file)
    setExcluded(next)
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
                  <h3>
                    {batch.items.length
                      ? count + ' of ' + batch.items.length + ' selected'
                      : 'No media found'}
                  </h3>
                  {count > 0 && <small>{fmtBytes(bytes)} of media</small>}
                </div>
                {!!batch.items.length && (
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
            {!!batch.items.length && (
              <ItemList
                key={stage}
                items={stage === 'review' ? batch.items : queue}
                excluded={excluded}
                onChange={toggle}
                results={stage === 'summary' ? results : undefined}
              />
            )}
            <Notes batch={batch} />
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
      {stage === 'review' ? (
        <div className="dialog-actions">
          <button type="button" className="btn quiet" onClick={reset}>
            <ArrowLeft size={15} />
            Back
          </button>
          <button type="button" className="btn" onClick={() => files.current?.click()}>
            Add files
          </button>
          <button type="button" className="btn primary" disabled={!count} onClick={save}>
            Import{count ? ' ' + count : ''} <ArrowRight size={15} />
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
