import { lazy, Suspense, useEffect, useRef, useState, type RefObject } from 'react'
import {
  ArrowUpRight,
  Check,
  Clock3,
  Download,
  ExternalLink,
  Flag,
  Heart,
  Lightbulb,
  Link2,
  Maximize2,
  PartyPopper,
  RefreshCcw,
  Send,
  Smile,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react'
import {
  api,
  copy,
  direct,
  playback,
  fmtBytes,
  fmtTime,
  id as randomId,
  message,
  niceDate,
  shareUrl,
  thumbnail,
  type Item,
} from './platform'
import { Confirm, Dialog, ErrorText, IconButton, Logo, Select, Spinner, useToast } from './ui'
import './share.css'
const GuideView = lazy(() => import('./guides/GuideView'))

type Note = {
  id: string
  text: string
  created: number
  time: number | null
  mine: boolean
  removable: boolean
}
type Review = { current: string | null; reactions: Record<string, number>; comments: Note[] }
const choices = [
  ['like', 'Like', ThumbsUp],
  ['love', 'Love', Heart],
  ['celebrate', 'Celebrate', PartyPopper],
  ['funny', 'Funny', Smile],
  ['idea', 'Good idea', Lightbulb],
] as const

function Feedback({
  item,
  video,
  seek,
}: {
  item: Item
  video: RefObject<HTMLVideoElement | null>
  seek: (at: number) => void
}) {
  const keyName = 'sc-review-' + item.id
  const url = '/api/public/' + item.id + '/feedback'
  const [review, show] = useState<Review>()
  const [text, update] = useState(''),
    [error, fail] = useState('')
  const [timestamp, attach] = useState<number | null>(null)
  const [remove, setRemove] = useState<string>()
  const [busy, working] = useState(false)
  const visiting = useRef(false)
  async function send(change?: object) {
    if (visiting.current) return
    visiting.current = true
    working(true)
    fail('')
    try {
      let k: string | null = null
      try {
        k = localStorage.getItem(keyName)
      } catch {
        /* Read access doesn't need storage. */
      }
      if (!k && change) {
        k = randomId()
        try {
          localStorage.setItem(keyName, k)
        } catch {
          throw new Error('Enable browser storage to leave feedback.')
        }
      }
      const next = await api<Review>(url, change ? 'POST' : 'GET', change, k ?? undefined)
      show(next)
      return true
    } catch (e) {
      fail(message(e))
      return false
    } finally {
      visiting.current = false
      working(false)
    }
  }
  useEffect(() => {
    void send()
  }, [url])
  return (
    <section className="review" aria-labelledby="feedback">
      <div className="review-head">
        <h2 id="feedback">
          Feedback{review?.comments.length ? <span>{review.comments.length}</span> : null}
        </h2>
        <IconButton label="Refresh feedback" onClick={() => send()} disabled={busy}>
          <RefreshCcw size={15} className={busy ? 'spin' : ''} />
        </IconButton>
      </div>
      <ErrorText error={error} />
      {review && (
        <>
          <div className="reactions">
            {choices.map(([value, label, Icon]) => (
              <button
                key={value}
                aria-label={label}
                title={label}
                aria-pressed={review.current === value}
                disabled={busy}
                onClick={() => send({ action: 'react', value: review.current === value ? null : value })}
              >
                <Icon size={18} />
                {review.reactions[value] ? <span>{review.reactions[value]}</span> : null}
              </button>
            ))}
          </div>
          <form
            className="review-post"
            onSubmit={async e => {
              e.preventDefault()
              if (!text.trim() || busy) return
              if (await send({ action: 'comment', text, time: timestamp })) {
                update('')
                attach(null)
              }
            }}
          >
            <textarea
              rows={2}
              maxLength={600}
              aria-label="Comment"
              placeholder="Leave a comment…"
              value={text}
              disabled={busy}
              onChange={e => update(e.target.value)}
              onKeyDown={e => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') e.currentTarget.form?.requestSubmit()
              }}
            />
            <div>
              {item.video && (
                <button
                  type="button"
                  className="btn quiet small"
                  aria-pressed={timestamp != null}
                  title={timestamp != null ? 'Remove timestamp' : 'Add the current time to your comment'}
                  onClick={() =>
                    attach(
                      timestamp === null ? Math.min(item.duration, video.current?.currentTime || 0) : null,
                    )
                  }
                >
                  <Clock3 size={15} />
                  {timestamp === null ? 'Add timestamp' : fmtTime(timestamp, true)}
                  {timestamp !== null && <X size={12} />}
                </button>
              )}
              <button type="submit" className="btn primary small" disabled={!text.trim() || busy}>
                <Send size={14} />
                Post
              </button>
            </div>
          </form>
          <small>Anyone with the link can see your comment.</small>
          <div className="comments">
            {review.comments
              .slice()
              .reverse()
              .map(c => (
                <article key={c.id}>
                  <div>
                    <strong>{c.mine ? 'You' : 'Guest'}</strong>
                    {c.time != null && (
                      <button className="time" title="Jump to timestamp" onClick={() => seek(c.time!)}>
                        {fmtTime(c.time, true)}
                      </button>
                    )}
                    <time dateTime={new Date(c.created * 1000).toISOString()}>{niceDate(c.created)}</time>
                    {c.removable && (
                      <IconButton label="Delete comment" onClick={() => setRemove(c.id)}>
                        <Trash2 size={15} />
                      </IconButton>
                    )}
                  </div>
                  <p dir="auto">{c.text}</p>
                </article>
              ))}
          </div>
          {remove && (
            <Confirm
              title="Delete comment?"
              label="Delete"
              body="This will remove the comment for everyone who visits this link."
              onConfirm={() => send({ action: 'delete', comment: remove })}
              onClose={() => setRemove(undefined)}
            />
          )}
        </>
      )}
    </section>
  )
}

function Shared({ item }: { item: Item }) {
  const toast = useToast()
  const video = useRef<HTMLVideoElement>(null)
  const [speed, rate] = useState('1'),
    [zoom, setZoom] = useState(false),
    [full, enlarge] = useState(false)
  const [copied, mark] = useState('')
  const [error, fail] = useState('')
  const timer = useRef<number>(0)
  useEffect(() => {
    return () => clearTimeout(timer.current)
  }, [])
  const src = playback(item)
  const title = item.title
  function seek(t: number) {
    const el = video.current
    if (!el || !Number.isFinite(t)) return
    el.currentTime = Math.max(0, Math.min(t, item.duration))
    el.scrollIntoView({
      block: 'nearest',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    })
  }
  async function share(kind: 'page' | 'file' | 'time') {
    const url =
      kind === 'file'
        ? direct(item)
        : shareUrl(item) + (kind === 'time' ? '#t=' + (video.current?.currentTime || 0).toFixed(1) : '')
    try {
      await copy(url)
      clearTimeout(timer.current)
      mark(kind)
      timer.current = window.setTimeout(() => mark(''), 2100)
      toast(
        kind === 'file' ? 'Direct link copied' : kind === 'time' ? 'Timestamp link copied' : 'Link copied',
      )
    } catch {
      fail('Copy this link manually — ' + url)
    }
  }
  return (
    <main className="shared-capture">
      <div className="shared-media">
        {item.video ? (
          <video
            ref={video}
            src={src}
            poster={thumbnail(item)}
            playsInline
            controls
            preload="metadata"
            aria-label={title}
            onLoadedMetadata={() => {
              if (/^#t=\d+(\.\d+)?$/.test(location.hash)) seek(Number(location.hash.slice(3)))
            }}
            onError={() =>
              fail('This recording is unavailable or your browser can’t play it. Try downloading the MP4.')
            }
          />
        ) : (
          <button className="open-shot" aria-label="Enlarge screenshot" onClick={() => setZoom(true)}>
            <img alt={title} src={src} onError={() => fail('Couldn’t load the screenshot.')} />
            <span>
              <Maximize2 size={17} />
            </span>
          </button>
        )}
      </div>
      <div className="share-head">
        <div>
          <h1 dir="auto">{title}</h1>
          <p>
            {niceDate(item.created)} <i /> {item.video ? fmtTime(item.duration) : 'PNG'} <i /> {item.width} ×{' '}
            {item.height} <i /> {fmtBytes(item.bytes)}
          </p>
        </div>
        <div className="share-actions">
          <a className="btn" href={src + '?download=1'} download>
            <Download size={16} />
            Download
          </a>
          <button className="btn primary" onClick={() => share('page')}>
            {copied === 'page' ? <Check size={16} /> : <Link2 size={16} />}
            {copied === 'page' ? 'Copied' : 'Copy link'}
          </button>
        </div>
      </div>
      <div className="share-tools">
        <button className="link" onClick={() => share('file')}>
          <ExternalLink size={15} />
          Copy direct {item.video ? 'MP4' : 'PNG'} link
        </button>
        {item.video && (
          <>
            <button className="link" onClick={() => share('time')}>
              <Clock3 size={15} />
              Copy at current time
            </button>
            <Select
              label="Playback speed"
              value={speed}
              onChange={v => {
                rate(v)
                if (video.current) video.current.playbackRate = Number(v)
              }}
              options={[0.5, 0.75, 1, 1.25, 1.5, 2].map(n => [n, n + '×'])}
            />
          </>
        )}
        <a href={'/report?item=' + item.id}>
          <Flag size={14} />
          Report
        </a>
      </div>
      <ErrorText error={error} />
      {item.expires && (
        <p className="note-box">This link expires on {new Date(item.expires * 1000).toLocaleString()}.</p>
      )}
      {item.video && item.guideRevision && (
        <Suspense>
          <GuideView item={item} video={video} seek={seek} />
        </Suspense>
      )}
      {item.feedback && <Feedback item={item} video={video} seek={seek} />}
      {zoom && (
        <Dialog
          title="Screenshot viewer"
          header={false}
          onClose={() => setZoom(false)}
          className="shot-dialog"
        >
          <button
            className={'zoom-shot' + (full ? ' actual' : '')}
            onClick={() => enlarge(!full)}
            aria-label={full ? 'Fit to window' : 'View at original size'}
          >
            <img alt={title} src={src} />
          </button>
          <IconButton label="Close" onClick={() => setZoom(false)}>
            <X size={22} />
          </IconButton>
        </Dialog>
      )}
    </main>
  )
}

export default function SharePage({ id }: { id: string }) {
  const [item, show] = useState<Item>(),
    [error, fail] = useState('')
  useEffect(() => {
    api<Item>('/api/public/' + encodeURIComponent(id))
      .then(show)
      .catch(e => fail(message(e)))
  }, [id])
  return (
    <div className="sc-share">
      <header>
        <a href="/">
          <Logo />
        </a>
        <a href="/app" className="btn small">
          Open Stillcut
          <ArrowUpRight size={15} />
        </a>
      </header>
      {item ? (
        <Shared item={item} />
      ) : (
        <main className="share-status">
          {error ? (
            <>
              <h1>Capture unavailable</h1>
              <p className="sub">{error}</p>
              <a className="btn" href="/">
                Back home
              </a>
            </>
          ) : (
            <Spinner size={24} />
          )}
        </main>
      )}
      <footer>
        <a href="/help">Help</a>
        <a href="/terms">Terms</a>
        <a href="/privacy">Privacy</a>
        <a href="/aup">Acceptable use</a>
      </footer>
    </div>
  )
}
