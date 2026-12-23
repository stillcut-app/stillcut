import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Captions, Download, ListVideo, Search } from 'lucide-react'
import { api, fmtTime, type Item } from '../platform'
import { ErrorText, Options } from '../ui'
import { stamp, toSrt } from '../studio/clip-ops'
import type { Guide } from './model'
import './viewer.css'

type Props = { item: Item; video: RefObject<HTMLVideoElement | null>; seek: (n: number) => void }
function at<T>(values: T[], time: number, when: (v: T) => number) {
  let low = 0,
    high = values.length
  while (low < high) {
    const i = (low + high) >>> 1
    if (when(values[i]) <= time) low = i + 1
    else high = i
  }
  return low - 1
}
function download(guide: Guide, item: Item) {
  const blob = new Blob([toSrt(guide.cues, item.duration)], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.download = 'Stillcut-' + item.id + '.srt'
  link.href = url
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

type Panel = 'chapters' | 'transcript'

export default function GuideView({ item, video, seek }: Props) {
  const [guide, show] = useState<Guide>()
  const [error, fail] = useState('')
  const [panel, switchTo] = useState<Panel>('chapters')
  const [query, search] = useState('')
  const [limit, more] = useState(100)
  const [active, mark] = useState(-1)
  const wrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const abort = new AbortController()
    void api<Guide>('/api/public/' + item.id + '/guide', 'GET', undefined, undefined, {
      signal: abort.signal,
    })
      .then(data => {
        if (abort.signal.aborted) return
        show(data)
        switchTo(data.chapters.length ? 'chapters' : 'transcript')
      })
      .catch(() => {
        if (!abort.signal.aborted) fail('The published chapters or transcript are no longer available.')
      })
    return () => abort.abort()
  }, [item.id, item.guideRevision])
  useEffect(() => {
    const el = video.current
    if (!guide || !el || !guide.cues.length || !window.VTTCue) return
    let track: TextTrack | undefined
    try {
      track = el.addTextTrack('captions', 'Transcript')
      track.mode = 'hidden'
      for (const row of guide.cues) {
        const plain = row.text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        track.addCue(new VTTCue(row.start, row.end, plain))
      }
    } catch {
      if (track) track.mode = 'disabled'
    }
    return () => {
      if (track) track.mode = 'disabled'
    }
  }, [guide, video])
  useEffect(() => {
    const el = video.current
    if (!guide || !el) return
    const refresh = () => {
      const t = el.currentTime
      if (panel === 'chapters') mark(at(guide.chapters, t, v => v.time))
      else {
        const i = at(guide.cues, t, v => v.start)
        mark(i >= 0 && t < guide.cues[i].end ? i : -1)
      }
    }
    refresh()
    const events = ['timeupdate', 'seeking', 'loadedmetadata']
    events.forEach(name => el.addEventListener(name, refresh))
    return () => events.forEach(name => el.removeEventListener(name, refresh))
  }, [guide, panel, video])
  const rows = useMemo(() => {
    if (!guide) return []
    if (panel === 'chapters') return guide.chapters.map(({ time, title }, i) => ({ time, text: title, i }))
    const target = query.trim().toLocaleLowerCase()
    return guide.cues
      .map(({ start, text }, i) => ({ time: start, text, i }))
      .filter(row => !target || row.text.toLocaleLowerCase().includes(target))
  }, [guide, panel, query])
  if (!guide) return error ? <ErrorText error={error} /> : null
  const both = guide.chapters.length > 0 && guide.cues.length > 0
  return (
    <section className="sc-guide" aria-label="Video contents">
      <div className="sg-nav">
        {both ? (
          <Options<Panel>
            value={panel}
            label="Video contents"
            onChange={v => {
              switchTo(v)
              more(100)
              search('')
              wrap.current?.scrollTo(0, 0)
            }}
            options={[
              {
                id: 'chapters',
                content: (
                  <>
                    <ListVideo size={16} /> Chapters
                  </>
                ),
              },
              {
                id: 'transcript',
                content: (
                  <>
                    <Captions size={16} /> Transcript
                  </>
                ),
              },
            ]}
          />
        ) : (
          <h2>{panel === 'chapters' ? 'Chapters' : 'Transcript'}</h2>
        )}
        {panel === 'transcript' && (
          <button className="link" onClick={() => download(guide, item)}>
            <Download size={15} />
            Download SRT
          </button>
        )}
      </div>
      {panel === 'transcript' && (
        <label className="sg-filter">
          <Search size={16} />
          <input
            type="search"
            value={query}
            placeholder="Search transcript"
            aria-label="Search transcript"
            onChange={e => {
              search(e.target.value)
              more(100)
              wrap.current?.scrollTo(0, 0)
            }}
          />
          <span aria-live="polite">
            {query && rows.length + ' ' + (rows.length === 1 ? 'match' : 'matches')}
          </span>
        </label>
      )}
      <div ref={wrap} className={'sg-rows ' + panel}>
        {rows.slice(0, limit).map(({ time, text, i }) => (
          <button
            key={i}
            onClick={() => seek(time)}
            aria-current={active === i ? 'time' : undefined}
            title={'Jump to ' + stamp(time)}
          >
            <time>{fmtTime(time)}</time>
            <span dir="auto">{text}</span>
          </button>
        ))}
        {!rows.length && <p>No lines match your search.</p>}
        {rows.length > limit && (
          <button className="sg-more" onClick={() => more(limit + 100)}>
            Show more lines
          </button>
        )}
      </div>
    </section>
  )
}
