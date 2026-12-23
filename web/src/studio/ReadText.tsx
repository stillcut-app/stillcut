import { invoke } from '@tauri-apps/api/core'
import { Check, Copy, ScanText, ShieldCheck } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { Annotation, Media, Project } from '../engine/model'
import { copy, desktop, desktopMac, message } from '../platform'
import { Dialog, ErrorText, Spinner } from '../ui'
import './read-text.css'

const Review = lazy(() => import('./ReadTextReview'))
type Props = {
  disabled: boolean
  render: (signal: AbortSignal) => Promise<Blob>
  doc: Project
  media: Media
  currentTime: () => number
  apply: (masks: Annotation[]) => void
}
type Reading = { text: string; engine: 'vision' | 'tesseract'; truncated: boolean }
type View = 'closed' | 'consent' | 'reading' | 'ready' | 'empty' | 'error'

export default function ReadText({ disabled, render, doc, media, currentTime, apply }: Props) {
  const [view, show] = useState<View>('closed')
  const [review, setReview] = useState(false)
  const [result, setResult] = useState<Reading>()
  const [selection, select] = useState('')
  const [error, fail] = useState('')
  const [copied, mark] = useState(false)
  const request = useRef<AbortController | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => {
    if (view === 'ready') field.current?.focus()
  }, [view])

  if (!desktop) return null
  const value = selection || result?.text || ''
  const tooLarge = value.length > 16384 && new TextEncoder().encode(value).length > 65536

  function close() {
    request.current?.abort()
    request.current = null
    show('closed')
    setResult(undefined)
    select('')
    mark(false)
    fail('')
  }

  async function snapshot(signal: AbortSignal) {
    // Both tools receive the same flattened, cropped and masked PNG as Export.
    const image = await render(signal)
    signal.throwIfAborted()
    if (image.type !== 'image/png' || !image.size || image.size > 68 * 1024 * 1024)
      throw new Error('Try cropping around the text and reading it again.')
    const bytes = new Uint8Array(await image.arrayBuffer())
    signal.throwIfAborted()
    return bytes
  }

  async function read() {
    if (disabled || request.current) return
    const task = new AbortController()
    request.current = task
    show('reading')
    fail('')
    try {
      const bytes = await snapshot(task.signal)
      const reading = await invoke<Reading>('read_text', bytes)
      if (task.signal.aborted) return
      setResult(reading)
      show(reading.text.trim() ? 'ready' : 'empty')
    } catch (e) {
      if (task.signal.aborted) return
      fail(message(e))
      show('error')
    } finally {
      if (request.current === task) request.current = null
    }
  }

  async function copyResult() {
    if (!value || tooLarge || request.current) return
    const task = new AbortController()
    request.current = task
    try {
      await copy(value)
      if (!task.signal.aborted) {
        mark(true)
        fail('')
      }
    } catch {
      if (!task.signal.aborted) {
        fail('Clipboard unavailable. Select the text and copy it with your keyboard.')
        field.current?.focus()
      }
    } finally {
      if (request.current === task) request.current = null
    }
  }

  return (
    <>
      <button
        type="button"
        className="st-crop st-read-text"
        disabled={disabled}
        title="Read text from this screenshot"
        aria-label="Read text"
        aria-haspopup="dialog"
        onClick={() => (desktopMac ? void read() : show('consent'))}
      >
        <ScanText size={16} />
        <span>Read text</span>
      </button>
      <button
        type="button"
        className="st-crop st-private-button"
        disabled={disabled}
        title="Find private text"
        aria-label="Find private text"
        aria-haspopup="dialog"
        onClick={() => setReview(true)}
      >
        <ShieldCheck size={16} />
        <span>Redact</span>
      </button>
      {review && (
        <Suspense
          fallback={
            <Dialog title="Find private text" onClose={() => setReview(false)}>
              <Spinner />
            </Dialog>
          }
        >
          <Review
            doc={doc}
            media={media}
            currentTime={currentTime}
            snapshot={snapshot}
            apply={apply}
            close={() => setReview(false)}
            disabled={disabled}
          />
        </Suspense>
      )}
      {view !== 'closed' && (
        <Dialog title="Read text" className="st-reading" onClose={close}>
          {view === 'ready' && result ? (
            <>
              <p id="st-text-hint" className="st-text-hint">
                Review the text or select a part to copy.
              </p>
              <textarea
                value={result.text}
                ref={field}
                aria-label="Recognized text"
                aria-describedby="st-text-hint"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                dir="auto"
                onChange={event => {
                  setResult({ ...result, text: event.target.value })
                  select('')
                  mark(false)
                  fail('')
                }}
                onSelect={event => {
                  const el = event.currentTarget
                  const next = el.value.slice(el.selectionStart, el.selectionEnd)
                  if (next !== selection) mark(false)
                  select(next)
                }}
              />
              {result.truncated && (
                <p className="st-text-warning" role="status">
                  Only the first 64 KB fit. Crop a smaller area to read the rest.
                </p>
              )}
              {tooLarge && (
                <p className="st-text-warning" role="status">
                  Select up to 64 KB to copy at once.
                </p>
              )}
              <p className="st-text-local">
                <ShieldCheck size={14} /> Read on this device with{' '}
                {result.engine === 'vision' ? 'Apple Vision' : 'Tesseract'}
              </p>
            </>
          ) : view === 'consent' ? (
            <div className="st-text-consent">
              <div className="st-text-glyph">
                <ScanText size={25} />
              </div>
              <p>
                Use your installed copy of Tesseract to read the edited screenshot in English. Stillcut passes
                the image directly to the local program.
              </p>
            </div>
          ) : view === 'reading' ? (
            <div className="st-text-state" role="status">
              <Spinner size={23} /> Reading the edited image on this device…
            </div>
          ) : view === 'empty' ? (
            <div className="st-text-state" role="status">
              <ScanText size={25} /> No text found. Try cropping around the words.
            </div>
          ) : null}
          <ErrorText error={error} />
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={close}>
              {view === 'ready' || view === 'empty' ? 'Done' : view === 'reading' ? 'Close' : 'Cancel'}
            </button>
            {view === 'ready' ? (
              <button
                type="button"
                className="btn primary"
                disabled={!value || tooLarge}
                aria-live="polite"
                onClick={copyResult}
              >
                {copied ? <Check size={15} /> : <Copy size={15} />}
                {copied ? 'Copied' : selection ? 'Copy selection' : 'Copy text'}
              </button>
            ) : (
              (view === 'consent' || view === 'error') && (
                <button type="button" className="btn primary" onClick={read} disabled={disabled}>
                  {view === 'consent' ? 'Use Tesseract' : 'Try again'}
                </button>
              )
            )}
          </div>
        </Dialog>
      )}
    </>
  )
}
