import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { GuideEdit } from './guides/GuideEditor'
import type { GuideSeed } from './guides/model'
import { Check, CloudUpload, QrCode, X } from 'lucide-react'
import {
  api,
  cancelled,
  copy,
  desktop,
  direct,
  playback,
  fmtBytes,
  fmtTime,
  href,
  isCancel,
  localServer,
  message,
  openLibrary,
  ServerError,
  shareUrl,
  thumbnail,
  upload,
  type Item,
  type Library,
  type Source,
} from './platform'
import { CopyField, Dialog, ErrorText, Expiry, Options, Spinner, Toggle, useConfig, useToast } from './ui'
import type { Preferences } from './projects'
const GuideEditor = lazy(() => import('./guides/GuideEditor'))

// Other views can share an in-flight library lookup. Stop waiting for the
// result here without aborting their request or publishing a late reply.
function uploadLibrary(key: string, signal: AbortSignal) {
  return new Promise<Library>((resolve, reject) => {
    const stop = () => reject(cancelled())
    if (signal.aborted) return stop()
    signal.addEventListener('abort', stop, { once: true })
    void openLibrary(key)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', stop))
  })
}

export type Publishing = {
  guide?: GuideSeed
  compose?: (source: Source, signal: AbortSignal, progress: (value: number) => void) => Promise<Blob>
  source: Source
  title: string
  video: boolean
  instant: boolean
  background?: (link: RecordingLinkOutcome) => void
  auto?: boolean
  verifyAuto?: (library?: Library) => boolean
  recover?: () => void | Promise<unknown>
  cleanup?: () => void
}
export type RecordingLinkOutcome = { url: string; local: boolean; copied: boolean }
export function RecordingLink({ result, dismiss }: { result: RecordingLinkOutcome; dismiss: () => void }) {
  return (
    <aside className="sc-recording-link" aria-label="Recording link">
      <div>
        <Check size={16} aria-hidden />
        <span role="status">
          {result.copied ? 'Link copied' : 'Recording uploaded'}
          {result.local && ' · This computer only'}
        </span>
        <button type="button" aria-label="Dismiss recording link" onClick={dismiss}>
          <X size={15} />
        </button>
      </div>
      <CopyField url={result.url} link={false} />
    </aside>
  )
}
const LinkCode = lazy(() => import('./codes/LinkCode'))
export function LinkPanel({
  item,
  initial = false,
  copied = false,
}: {
  item: Item
  initial?: boolean
  copied?: boolean
}) {
  const [choice, choose] = useState<'page' | 'direct'>(initial ? 'direct' : 'page')
  const tt = choice === 'page' ? shareUrl(item) : direct(item)
  const [code, showCode] = useState(false)
  return (
    <>
      <div className="publish-thumb">
        {item.video ? (
          <video src={playback(item)} playsInline poster={thumbnail(item)} controls preload="metadata" />
        ) : (
          <img src={thumbnail(item)} alt={item.title} />
        )}
      </div>
      <div className="share-item-name">
        <strong>{item.title}</strong>
        <small>
          {item.width} × {item.height} · {fmtBytes(item.bytes)}
          {item.video ? ' · ' + fmtTime(item.duration) : ''}
        </small>
      </div>
      <Options<'page' | 'direct'>
        label="Link type"
        value={choice}
        onChange={choose}
        options={[
          { id: 'page', content: 'Preview page' },
          { id: 'direct', content: item.video ? 'Direct MP4' : 'Direct PNG' },
        ]}
      />
      <CopyField url={tt} />
      {code && (
        <Suspense>
          <LinkCode url={tt} local={localServer()} close={() => showCode(false)} />
        </Suspense>
      )}
      <button type="button" className="link sc-qr" aria-haspopup="dialog" onClick={() => showCode(true)}>
        <QrCode size={15} /> Show QR code
      </button>
      <p className="sub">
        {copied && choice === (initial ? 'direct' : 'page') && (
          <>
            <Check size={14} className="copy-check" />
            Copied to your clipboard.{' '}
          </>
        )}
        {item.expires
          ? 'Expires ' + new Date(item.expires * 1000).toLocaleString() + '.'
          : 'Anyone with this link can view it.'}
      </p>
      {localServer() ? (
        <p className="note-box warn">
          This address only works on this computer. Use your public HTTPS server for Discord previews.
        </p>
      ) : (
        <p className="note-box">
          Paste the link into a Discord channel with link previews enabled. If a clip shows a poster, try the
          direct MP4 link.
        </p>
      )}
    </>
  )
}
export function Publish({
  job,
  prefs,
  close,
  complete,
  settings,
  connected,
}: {
  job: Publishing
  prefs: Preferences
  close: () => void
  complete: (item: Item) => void
  settings: () => void
  connected: boolean
}) {
  const cfg = useConfig(),
    toast = useToast()
  const [feedback, allowFeedback] = useState(false)
  const [companion, editGuide] = useState<GuideEdit>({})
  const [title, rename] = useState(job.title),
    [ttl, setTtl] = useState(prefs.ttl),
    [error, setError] = useState('')
  const [uploaded, ready] = useState<Item>(),
    [copied, copiedOK] = useState(false)
  const [key, setKey] = useState(''),
    [locked, lock] = useState(false)
  const [progress, setProgress] = useState<number>()
  const [showProgress, revealProgress] = useState(false)
  const [rendering, render] = useState(false)
  const started = useRef(false),
    controller = useRef<AbortController | null>(null)
  const busy = progress !== undefined
  const dismiss = async () => {
    if (busy) return
    close()
    if (!uploaded) await job.recover?.()
  }
  const large = typeof job.source !== 'string' && job.source.size > cfg.limit
  async function start(automatic = false) {
    if (controller.current || !title.trim() || large) return
    if (companion.error) {
      setError(companion.error)
      return
    }
    const c = new AbortController()
    controller.current = c
    setProgress(0)
    setError('')
    let sending = false
    try {
      const active = await uploadLibrary(key, c.signal)
      if (c.signal.aborted) throw cancelled()
      lock(false)
      if (automatic && !job.verifyAuto?.(active)) {
        setError(
          'Auto-upload paused because your library or sharing preferences changed. Review before uploading.',
        )
        return
      }
      const device = active.devices.find(d => d.current)?.id
      if (!device) throw new Error('Can’t verify this device. Reconnect in Settings before sharing.')
      let payload = job.source
      if (job.compose) {
        render(true)
        payload = await job.compose(job.source, c.signal, setProgress)
        if (c.signal.aborted) throw cancelled()
        if (automatic && !job.verifyAuto?.(active))
          throw new Error('Auto-upload paused. Review the recording before sharing.')
        render(false)
        setProgress(0)
      }
      sending = true
      let item = await upload(payload, title.trim(), job.video, ttl, setProgress, c.signal, device)
      if (feedback || companion.value) {
        try {
          item = await api<Item>(
            '/api/uploads/' + item.id,
            'PATCH',
            { feedback, guide: companion.value },
            undefined,
            { device },
          )
        } catch {
          toast('Video or image uploaded. Review the extra options in Link settings to try again.', true)
        }
      }
      const url = prefs.direct ? direct(item) : shareUrl(item)
      complete(item)
      job.cleanup?.()
      const local = localServer()
      // The upload is final. A slow clipboard request must neither offer
      // to cancel an already published link nor keep the editor locked.
      if (job.background) close()
      else if (!automatic || local) ready(item)
      let success = false
      try {
        // A legacy copy helper would temporarily take focus from a user
        // editing their project name, caption or text layer.
        if (job.background && !desktop) await navigator.clipboard.writeText(url)
        else await copy(url)
        success = true
      } catch {
        /* The visible link can always be copied by hand. */
      }
      if (automatic && success && !local) {
        if (!job.background) close()
        toast('Uploaded and copied the link')
      } else if (job.background) {
        job.background({ url, local, copied: success })
      } else {
        copiedOK(success)
        ready(item)
      }
    } catch (e) {
      if (e instanceof ServerError && (e.status === 401 || e.status === 409)) {
        if (automatic) job.verifyAuto?.()
        if (e.status === 401 && cfg.uploadKey) lock(true)
      }
      if (!isCancel(e) && !c.signal.aborted) setError(message(e))
      else
        setError(
          sending ? 'Upload stopped. Check Shared before retrying.' : 'Upload stopped. No media was sent.',
        )
    } finally {
      setProgress(undefined)
      render(false)
      controller.current = null
    }
  }
  useEffect(() => {
    const timer = job.background ? window.setTimeout(() => revealProgress(true), 250) : undefined
    if (job.instant && !started.current) {
      started.current = true
      void start(!!job.auto)
    }
    return () => {
      window.clearTimeout(timer)
      controller.current?.abort()
    }
  }, [])
  // A protected server may already have a valid HttpOnly cookie from a past visit.
  useEffect(() => {
    if (connected || job.instant || !cfg.uploadKey) return
    let active = true
    void openLibrary().catch(e => {
      if (active && e instanceof ServerError && e.status === 401) lock(true)
    })
    return () => {
      active = false
    }
  }, [connected, job.instant, cfg.uploadKey])
  // Fast uploads should not flash a progress card or open a dialog.
  // Keep editing available for slower transfers, including explicit retries.
  if (job.background && !large && !error && !uploaded && (!started.current || busy)) {
    if (!showProgress) return null
    const percent = Math.round((progress ?? 0) * 100)
    return (
      <aside className="sc-recording-upload" aria-label="Recording upload">
        <CloudUpload size={17} aria-hidden />
        <div>
          <span role="status">
            {rendering ? 'Rendering recording' : progress === 1 ? 'Preparing link' : 'Uploading recording'}
          </span>
          <span aria-hidden>{percent}%</span>
          <div
            className="progress"
            role="progressbar"
            aria-label={rendering ? 'Render progress' : 'Upload progress'}
            aria-valuenow={percent}
          >
            <span style={{ transform: `scaleX(${progress ?? 0})` }} />
          </div>
        </div>
        <button
          type="button"
          className="link"
          aria-label="Cancel upload"
          onClick={() => controller.current?.abort()}
        >
          Cancel
        </button>
      </aside>
    )
  }
  return (
    <Dialog
      title={
        uploaded
          ? 'Link ready'
          : busy
            ? progress === 1
              ? 'Preparing preview'
              : 'Uploading…'
            : 'Share a capture'
      }
      onClose={dismiss}
      locked={busy}
      className="publish-dialog"
    >
      {uploaded ? (
        <div className="dialog-content">
          <LinkPanel item={uploaded} initial={prefs.direct} copied={copied} />
          <button className="btn primary" onClick={close}>
            Done
          </button>
        </div>
      ) : (
        <>
          <form
            onSubmit={e => {
              e.preventDefault()
              void start()
            }}
          >
            <div className="dialog-content">
              {busy && (
                <>
                  <p className="sub">
                    {rendering
                      ? 'Rendering ' +
                        (job.video ? 'video' : 'image') +
                        ' · ' +
                        Math.round(progress * 100) +
                        '%'
                      : progress === 1
                        ? 'Converting media and making a preview…'
                        : Math.round(progress * 100) + '% uploaded'}
                  </p>
                  <div
                    className="progress"
                    role="progressbar"
                    aria-label={rendering ? 'Render progress' : 'Upload progress'}
                    aria-valuenow={Math.round(progress * 100)}
                  >
                    <span style={{ transform: `scaleX(${progress})` }} />
                  </div>
                </>
              )}
              <div style={{ display: busy ? 'none' : 'contents' }}>
                <label className="field">
                  Title
                  <input
                    className="textbox"
                    value={title}
                    onChange={e => rename(e.target.value)}
                    maxLength={100}
                    required
                  />
                </label>
                <div className="link-row">
                  <span>Expires after</span>
                  <Expiry value={ttl} onChange={setTtl} />
                </div>
                <div className="link-row">
                  <span>Allow comments and reactions</span>
                  <Toggle label="Allow feedback" checked={feedback} onChange={allowFeedback} />
                </div>
                {job.video && job.guide && (
                  <Suspense>
                    <GuideEditor seed={job.guide} onChange={editGuide} />
                  </Suspense>
                )}
                {locked && (
                  <label className="field">
                    Upload key
                    <input
                      className="textbox"
                      type="password"
                      autoComplete="off"
                      value={key}
                      onChange={e => setKey(e.target.value)}
                      required
                    />
                  </label>
                )}
                <div className="note-box">
                  Uploading to <strong>{new URL(href()).host}</strong>. Anyone with the link can view and
                  download this {job.video ? 'recording' : 'image'}.{' '}
                  {localServer() ? 'Only this computer can reach this address.' : ''}
                </div>
                {large && (
                  <ErrorText
                    error={'This export is larger than ' + fmtBytes(cfg.limit) + '. Try a smaller size.'}
                  />
                )}
                <ErrorText error={error} />
                {desktop && (
                  <button
                    type="button"
                    className="link"
                    onClick={async () => {
                      await dismiss()
                      settings()
                    }}
                  >
                    Server settings
                  </button>
                )}
              </div>
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="btn quiet"
                onClick={() => (busy ? controller.current?.abort() : dismiss())}
              >
                {busy ? 'Cancel upload' : job.recover ? 'Keep in editor' : 'Cancel'}
              </button>
              <button className="btn primary" type="submit" disabled={busy || !title.trim() || large}>
                {busy ? <Spinner size={16} /> : <CloudUpload size={16} />}
                {busy ? 'Working…' : 'Upload and copy link'}
              </button>
            </div>
          </form>
        </>
      )}
    </Dialog>
  )
}
