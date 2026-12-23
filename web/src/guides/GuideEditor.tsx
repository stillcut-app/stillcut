import { useEffect, useRef, useState } from 'react'
import { ChevronRight, FileUp, ListVideo } from 'lucide-react'
import { api, message, type Item } from '../platform'
import { ErrorText, Toggle } from '../ui'
import { importSubtitles, stamp, type Cue } from '../studio/clip-ops'
import { chapterText, prepareGuide, type Guide, type GuideSeed } from './model'
import './editor.css'

export type GuideEdit = { value?: Guide; error?: string }
type Props = { seed?: GuideSeed; item?: Item; onChange: (edit: GuideEdit) => void }

export default function GuideEditor({ seed, item, onChange }: Props) {
  const [opened, open] = useState(false)
  const [ready, setReady] = useState(!item?.guideRevision)
  const [error, fail] = useState('')
  const [chapters, setChapters] = useState(chapterText(seed?.chapters ?? []))
  const [lines, setLines] = useState<Cue[]>(seed?.cues ?? [])
  const [hasTitles, titles] = useState(false)
  const [hasText, text] = useState(false)
  const [reading, read] = useState(false)
  const [fromFile, fileName] = useState('')
  const [issue, warn] = useState('')
  const active = useRef(true)
  const revision = item?.guideRevision
  const total = item?.duration ?? seed?.duration ?? 0
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  useEffect(() => {
    if (ready || !opened || !revision || !item) return
    const abort = new AbortController()
    fail('')
    void api<Guide>('/api/public/' + item.id + '/guide', 'GET', undefined, undefined, {
      signal: abort.signal,
    })
      .then(data => {
        if (abort.signal.aborted) return
        if (revision !== data.revision)
          throw new Error('The transcript has changed. Refresh Shared and reopen the link.')
        setChapters(chapterText(data.chapters))
        setLines(data.cues)
        titles(!!data.chapters.length)
        text(!!data.cues.length)
        setReady(true)
      })
      .catch(e => {
        if (!abort.signal.aborted) fail(message(e))
      })
    return () => abort.abort()
  }, [opened, revision, item, ready])
  function change(includeChapters: boolean, includeCues: boolean, rows = chapters, cues = lines) {
    titles(includeChapters)
    text(includeCues)
    setChapters(rows)
    setLines(cues)
    try {
      if (includeChapters && !rows.trim()) throw new Error('Add a chapter or turn chapters off.')
      if (includeCues && !cues.length) throw new Error('Choose a subtitle file or turn the transcript off.')
      const value = prepareGuide(includeChapters ? rows : '', includeCues ? cues : [], total, revision)
      warn('')
      onChange({ value: includeChapters || includeCues || revision ? value : undefined })
    } catch (e) {
      const error = message(e)
      warn(error)
      onChange({ error })
    }
  }
  async function load(file: File) {
    read(true)
    fail('')
    onChange({ error: 'Wait for the subtitle file to finish loading.' })
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error('Use an SRT or VTT file smaller than 2 MB.')
      const result = importSubtitles(await file.text(), total)
      if (!active.current) return
      if (result.skipped || result.shortened)
        throw new Error('Some lines don’t fit. Check the file against the final video and try again.')
      fileName(file.name)
      change(hasTitles, true, chapters, result.cues)
    } catch (e) {
      if (active.current) {
        change(hasTitles, hasText)
        fail(message(e))
      }
    } finally {
      if (active.current) read(false)
    }
  }
  if (!total) return null
  return (
    <details className="sc-guide-form" onToggle={e => open(e.currentTarget.open)}>
      <summary>
        <ListVideo size={16} />
        Chapters &amp; transcript
        {(hasTitles || hasText || (!ready && revision)) && <span>On</span>}
        <ChevronRight size={15} />
      </summary>
      {ready ? (
        <fieldset disabled={reading}>
          <p className="sub">
            These appear on the preview page for anyone with the link. Review the text for private details.
          </p>
          <div className="link-row">
            <span>Chapters</span>
            <Toggle label="Publish chapters" checked={hasTitles} onChange={v => change(v, hasText)} />
          </div>
          {hasTitles && (
            <label className="field">
              <span>Start time and title, one per line</span>
              <textarea
                className="textbox"
                aria-label="Chapter titles"
                rows={3}
                value={chapters}
                maxLength={12000}
                placeholder={'0:00 Introduction\n0:15 First steps'}
                onChange={e => change(true, hasText, e.target.value)}
              />
            </label>
          )}
          <div className="link-row">
            <span>Searchable transcript</span>
            <Toggle label="Publish transcript" checked={hasText} onChange={v => change(hasTitles, v)} />
          </div>
          {hasText && (
            <>
              {!!lines.length && (
                <>
                  <small>
                    {fromFile || (seed?.source === 'speech' ? 'Complete spoken lines' : 'Captions')} ·{' '}
                    {lines.length} {lines.length === 1 ? 'line' : 'lines'}
                  </small>
                  <div className="sc-guide-review" role="region" aria-label="Review transcript" tabIndex={0}>
                    {lines.map((l, i) => (
                      <div key={i}>
                        <time>{stamp(l.start).slice(0, -4)}</time>
                        <span dir="auto">{l.text}</span>
                      </div>
                    ))}
                  </div>
                </>
              )}
              <label className="btn small">
                <FileUp size={14} />
                {reading
                  ? 'Reading subtitles…'
                  : lines.length
                    ? 'Replace with SRT or VTT'
                    : 'Choose SRT or VTT'}
                <input
                  type="file"
                  accept=".srt,.vtt"
                  className="sc-guide-file"
                  aria-label="Load subtitles"
                  onChange={e => {
                    const file = e.target.files?.[0]
                    e.target.value = ''
                    if (file) void load(file)
                  }}
                />
              </label>
            </>
          )}
          {revision && !hasTitles && !hasText && (
            <small>Saving will remove the chapters and transcript from this link.</small>
          )}
        </fieldset>
      ) : (
        !error && <small>Loading published text…</small>
      )}
      <ErrorText error={error || issue} />
    </details>
  )
}
