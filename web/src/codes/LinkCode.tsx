import { useLayoutEffect, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import qrcode from 'qrcode-generator'
import { canvasBlob } from '../engine/export'
import { save, message, desktop } from '../platform'
import { Dialog, ErrorText } from '../ui'
import './codes.css'

export default function LinkCode({ url, local, close }: { url: string; local: boolean; close: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [error, fail] = useState('')
  const [busy, working] = useState(false)
  const [ready, done] = useState(false)
  useLayoutEffect(() => {
    try {
      const panel = canvas.current!
      const code = qrcode(0, 'M')
      code.addData(new URL(url).href)
      code.make()
      const n = code.getModuleCount()
      const scale = Math.max(4, Math.floor(740 / (n + 8)))
      panel.width = panel.height = (n + 8) * scale
      const ctx = panel.getContext('2d')!
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, panel.width, panel.height)
      ctx.fillStyle = '#0c1523'
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          if (code.isDark(y, x)) ctx.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale)
        }
      done(true)
    } catch {
      fail('This address cannot be encoded. Copy the link instead.')
    }
  }, [url])
  async function download() {
    if (busy || !canvas.current) return
    working(true)
    fail('')
    try {
      const blob = await canvasBlob(canvas.current, 'image/png')
      await save(blob, 'Stillcut QR code')
    } catch (e) {
      fail(message(e))
    } finally {
      working(false)
    }
  }
  return (
    <Dialog title="Share a QR code" className="sc-link-code" onClose={close} locked={busy}>
      <canvas aria-label="QR code for the selected share link" role="img" ref={canvas} hidden={!ready} />
      <p className="code-value">{url}</p>
      <p className="sub">
        {local
          ? 'This address only works on this computer. Use your HTTPS server to scan from a phone.'
          : 'Anyone with this code can open the selected link until it expires or you delete it.'}
      </p>
      {error && <ErrorText error={error} />}
      <div className="code-actions">
        <button type="button" className="btn" disabled={busy} onClick={close}>
          Done
        </button>
        {ready && (
          <button type="button" className="btn primary" disabled={busy} onClick={() => void download()}>
            <Download size={16} />
            {desktop ? 'Save QR code' : 'Download QR code'}
          </button>
        )}
      </div>
    </Dialog>
  )
}
