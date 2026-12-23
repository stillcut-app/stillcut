import { useEffect, useRef, useState } from 'react'
import { Check, Copy, QrCode } from 'lucide-react'
import { exportMedia, type Media, type Project } from '../engine'
import { copy, message } from '../platform'
import { Dialog, ErrorText, Spinner } from '../ui'
import './codes.css'

type Props = { doc: Project; media: Media; time: number; close: () => void }
export default function Scan({ doc, media, time, close }: Props) {
  const [text, set] = useState<string>()
  const [error, fail] = useState('')
  const [copied, mark] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let worker: Worker | undefined
    let timer: number | undefined
    const stop = () => {
      clearTimeout(timer)
      worker?.terminate()
    }
    void (async () => {
      const image = await exportMedia(media, doc, { format: 'png', resolution: 1080, time, signal })
      signal.throwIfAborted()
      const url = URL.createObjectURL(image)
      const panel = document.createElement('canvas')
      try {
        const frame = new Image()
        frame.src = url
        await frame.decode()
        signal.throwIfAborted()
        const scale = Math.min(1, 2048 / Math.max(frame.width, frame.height))
        const width = (panel.width = Math.max(1, Math.round(frame.width * scale)))
        const height = (panel.height = Math.max(1, Math.round(frame.height * scale)))
        const ctx = panel.getContext('2d')
        if (!ctx) throw new Error('Can’t inspect this frame.')
        ctx.fillStyle = '#fff'
        ctx.fillRect(0, 0, width, height)
        ctx.drawImage(frame, 0, 0, width, height)
        const pixels = ctx.getImageData(0, 0, width, height).data
        worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
        const error = () => {
          stop()
          if (!signal.aborted) fail('Couldn’t read this image. Try cropping closer to one QR code.')
        }
        timer = window.setTimeout(error, 12000)
        worker.onerror = error
        worker.onmessage = e => {
          if (e.data.error) return error()
          stop()
          if (!signal.aborted) set(e.data.text)
        }
        worker.postMessage({ pixels, width, height }, [pixels.buffer])
      } finally {
        URL.revokeObjectURL(url)
        panel.width = panel.height = 0
      }
    })().catch(e => {
      if (!signal.aborted) fail(message(e))
    })
    return () => {
      controller.abort()
      stop()
    }
  }, [doc, media, time])
  return (
    <Dialog title="Read QR code" className="sc-scan" onClose={close}>
      {error ? (
        <ErrorText error={error} />
      ) : text === undefined ? (
        <div role="status" className="code-busy">
          <Spinner />
          Reading the edited frame…
        </div>
      ) : text === '' ? (
        <div className="code-empty">
          <QrCode size={32} />
          <h3>No readable QR code</h3>
          <p className="sub">
            Crop closer to a single code, including its white margin. Try another frame if the image is
            blurred.
          </p>
        </div>
      ) : (
        <>
          <p className="sub">
            Read on this device. Nothing opened or connected. Check the contents before copying.
          </p>
          <textarea
            readOnly
            ref={field}
            aria-label="QR contents"
            className="textbox"
            value={text}
            dir="auto"
            spellCheck={false}
            onFocus={e => e.target.select()}
          />
        </>
      )}
      <div className="code-actions">
        <button type="button" className="btn" onClick={close}>
          Close
        </button>
        {text && (
          <button
            type="button"
            className="btn primary"
            onClick={() =>
              void copy(text)
                .then(() => mark(true))
                .catch(() => {
                  field.current?.focus()
                  field.current?.select()
                })
            }
          >
            {copied ? <Check size={16} /> : <Copy size={16} />}
            {copied ? 'Copied' : 'Copy text'}
          </button>
        )}
      </div>
    </Dialog>
  )
}
