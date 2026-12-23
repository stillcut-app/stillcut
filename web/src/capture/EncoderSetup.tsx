import { Channel, invoke } from '@tauri-apps/api/core'
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  CircleAlert,
  Copy,
  Download,
  FileCheck2,
  Film,
  FolderOpen,
  RotateCw,
  ShieldCheck,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { copy, message, openBrowser } from '../platform'
import { Spinner } from '../ui'
import './encoder.css'

export type EncoderReport = {
  source: 'system' | 'selected' | 'environment' | 'choice'
  state: 'found' | 'missing' | 'changed' | 'ready' | 'invalid'
  path: string | null
  version: string | null
  audio: boolean | null
  ready: boolean
  arm64: boolean
  backend: 'gdigrab' | 'x11grab' | 'rawvideo'
  message: string
  package?: { version: string; source: string; bytes: number; installedBytes: number }
}
type Operation = 'status' | 'choose' | 'check' | 'use' | 'forget' | 'copy' | 'link' | 'source' | 'download'
type Transfer = { id: string; stopping: boolean }
type Props = { platform: 'windows' | 'linux'; close: () => void }
const winget = 'winget install --id Gyan.FFmpeg.Essentials --exact --source winget --scope user'
const apt = 'sudo apt install ffmpeg'
const size = (bytes: number) => Math.ceil(bytes / 1e6) + ' MB'

export default function EncoderSetup({ platform, close }: Props) {
  const [report, update] = useState<EncoderReport>()
  const [busy, working] = useState<Operation>()
  const [error, fail] = useState('')
  const [copied, mark] = useState(false)
  const [reset, ask] = useState(false)
  const [progress, advance] = useState(0)
  const [stopping, waitForCancel] = useState(false)
  const [retry, tryAgain] = useState(false)
  const [cancelled, markCancelled] = useState(false)
  const transfer = useRef<Transfer | undefined>(undefined)
  const pending = useRef(false)
  const alive = useRef(true)
  const body = useRef<HTMLDivElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const windows = platform === 'windows'
  const command = windows ? winget : apt
  const confirm = report?.source === 'choice' && report.state === 'found'
  const ready = !!report?.ready
  const override = report?.source === 'environment'
  const checking = busy === 'check' || busy === 'use'
  const invalid = report?.state === 'invalid' || report?.state === 'changed'
  const changed = report?.state === 'changed'
  const downloading = busy === 'download'
  const heading = confirm
    ? 'Check this program'
    : ready
      ? 'Ready to record'
      : invalid
        ? 'Check your FFmpeg build'
        : report?.state === 'found'
          ? 'FFmpeg found'
          : 'Set up screen recording'
  const install = !confirm && !ready && !override && (!report || report.state !== 'found')
  const offer = windows && install ? report?.package : undefined
  const sources = {
    environment: 'STILLCUT_FFMPEG',
    system: 'Detected program',
    selected: 'Your selection',
    choice: 'Chosen file',
  }
  const backend =
    report?.backend === 'gdigrab' ? 'Windows' : report?.backend === 'rawvideo' ? 'Wayland' : 'X11'

  function cancel(job: Transfer) {
    job.stopping = true
    if (alive.current) waitForCancel(true)
    void invoke('encoder_cancel', { id: job.id }).catch(() => {
      if (transfer.current !== job || !alive.current) return
      job.stopping = false
      waitForCancel(false)
      fail('Couldn’t stop setup. Try cancelling again.')
    })
  }

  async function download() {
    const job = { id: crypto.randomUUID(), stopping: false }
    transfer.current = job
    const channel = new Channel<number>()
    channel.onmessage = value => {
      if (transfer.current !== job) return
      // The panel may have closed before the async native handler started.
      if (job.stopping && value === 0) cancel(job)
      if (alive.current) advance(value)
    }
    return invoke<EncoderReport>('encoder_install', { id: job.id, progress: channel })
  }

  async function run(op: Operation) {
    if (pending.current || ((op === 'download' || op === 'source') && !offer)) return
    pending.current = true
    working(op)
    fail('')
    mark(false)
    ask(false)
    markCancelled(false)
    tryAgain(false)
    waitForCancel(false)
    advance(0)
    try {
      if (op === 'copy') {
        await copy(command)
        if (alive.current) mark(true)
      } else if (op === 'link') {
        await openBrowser('https://ffmpeg.org/download.html#build-' + (windows ? 'windows' : 'linux'))
      } else if (op === 'source' && offer) {
        await openBrowser(offer.source)
      } else {
        let value: EncoderReport | null
        if (op === 'download') {
          body.current?.scrollTo(0, 0)
          value = await download()
        } else if (op === 'check' || op === 'use') {
          value = await invoke<EncoderReport>('encoder_check', { selected: op === 'use', force: true })
        } else value = await invoke<EncoderReport | null>('encoder_' + op)
        if (value && alive.current) {
          update(value)
          body.current?.scrollTo(0, 0)
        }
      }
    } catch (e) {
      if (!alive.current) return
      if (op === 'use') update(undefined)
      if (op === 'download') {
        if (message(e) === 'Download cancelled.') {
          markCancelled(true)
          return
        }
        tryAgain(true)
      }
      fail(
        op === 'copy'
          ? 'Select the command and copy it manually.'
          : op === 'link'
            ? 'Visit ffmpeg.org/download.html in your browser.'
            : message(e),
      )
    } finally {
      transfer.current = undefined
      pending.current = false
      if (alive.current) working(undefined)
    }
  }

  useEffect(() => {
    alive.current = true
    back.current?.focus({ preventScroll: true })
    void run('status')
    return () => {
      alive.current = false
      if (transfer.current) cancel(transfer.current)
    }
  }, [])
  useEffect(() => {
    if (!copied) return
    const id = window.setTimeout(() => mark(false), 1800)
    return () => window.clearTimeout(id)
  }, [copied])

  const stage = stopping
    ? 'Cancelling setup…'
    : progress >= 99
      ? 'Saving your selection…'
      : progress >= 98
        ? 'Testing FFmpeg…'
        : progress >= 95
          ? 'Verifying FFmpeg…'
          : progress
            ? 'Downloading FFmpeg…'
            : 'Connecting to GitHub…'
  const manual = (
    <div className="ec-install">
      {!offer && <strong>{windows ? 'Install with WinGet' : 'On Debian or Ubuntu'}</strong>}
      <p>
        Run this in {windows ? 'Windows Terminal' : 'your terminal'}, review any prompts, then check again.
      </p>
      <div className="ec-command">
        <code dir="ltr">{command}</code>
        <button
          type="button"
          className="cr-icon"
          aria-label="Copy install command"
          title="Copy install command"
          disabled={!!busy}
          onClick={() => void run('copy')}
        >
          {copied ? <Check /> : <Copy />}
        </button>
      </div>
      <span role="status" aria-live="polite">
        {copied
          ? 'Install command copied.'
          : windows && report?.arm64
            ? 'For Windows 11 on Arm with x64 emulation. You can also choose a compatible ARM64 build.'
            : windows
              ? 'Use FFmpeg 7 or later with libx264 and gdigrab.'
              : 'Use FFmpeg 5.1 or later with libx264.'}
      </span>
      <button type="button" className="ec-link" onClick={() => void run('link')} disabled={!!busy}>
        Other FFmpeg builds <ArrowUpRight />
      </button>
    </div>
  )

  return (
    <section className="cr-panel sc-encoder" aria-label="Screen recorder setup">
      <div className="cr-panel-head" data-tauri-drag-region="">
        <button
          type="button"
          ref={back}
          className="cr-icon"
          aria-label="Back"
          onClick={close}
          disabled={downloading}
        >
          <ArrowLeft />
        </button>
        <h3 data-tauri-drag-region="">Screen recorder setup</h3>
      </div>
      <div className="ec-main" ref={body}>
        <div className="ec-summary" data-ready={ready}>
          <div className="ec-mark">
            {checking || busy === 'status' || downloading ? (
              <Spinner size={22} />
            ) : confirm ? (
              <ShieldCheck />
            ) : ready ? (
              <FileCheck2 />
            ) : invalid ? (
              <CircleAlert />
            ) : (
              <Film />
            )}
          </div>
          <div role="status" aria-live="polite">
            <h4>
              {downloading
                ? stage
                : checking
                  ? 'Checking FFmpeg…'
                  : busy === 'status'
                    ? 'Looking for FFmpeg…'
                    : heading}
            </h4>
            <p>
              {downloading
                ? 'Your current encoder stays in place until the new copy passes its checks.'
                : checking
                  ? 'Checking local video support without opening your screen or devices.'
                  : busy === 'status'
                    ? 'Checking installed locations.'
                    : report?.message || 'Stillcut uses a local copy of FFmpeg to record your screen.'}
            </p>
          </div>
        </div>
        {report?.path && !downloading && (
          <div className="ec-path">
            <div>
              <strong>{sources[report.source]}</strong>
              {report.version && <span>FFmpeg {report.version}</span>}
            </div>
            <bdi dir="ltr">{report.path}</bdi>
          </div>
        )}
        {confirm ? (
          <p className="ec-note">
            Testing runs the selected file on this device. Stillcut remembers its path and fingerprint only if
            the check passes.
          </p>
        ) : ready ? (
          <div className="ec-list">
            <span>
              <Check />
              H.264 and MP4
            </span>
            <span>
              <Check />
              {backend} video input
            </span>
            {report?.audio && (
              <span>
                <Check />
                Audio support
              </span>
            )}
          </div>
        ) : (
          !install &&
          !override && (
            <p className="ec-note">
              The check runs FFmpeg to list supported formats and codecs. It doesn’t open the screen,
              microphone or camera.
            </p>
          )
        )}
        {offer && (
          <div className="ec-package">
            <div className="ec-package-title">
              <strong>FFmpeg {offer.version}</strong>
              <span>
                {report?.arm64 ? 'ARM64' : 'x64'} · {size(offer.bytes)}
              </span>
            </div>
            {downloading ? (
              <>
                <progress aria-label="FFmpeg setup progress" max={100} value={progress} />
                <span>{progress}% complete</span>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="ec-link"
                  onClick={() => void run('source')}
                  disabled={!!busy}
                >
                  BtbN on GitHub · GPL build <ArrowUpRight />
                </button>
                <p>
                  Stillcut will verify and run this copy for screen recording. Allow{' '}
                  {size(offer.bytes + offer.installedBytes)} of free space.
                </p>
                {cancelled && <p role="status">Download cancelled. Your selection is unchanged.</p>}
                {retry && (
                  <p className="ec-failure" role="alert">
                    {error}
                  </p>
                )}
                <button
                  type="button"
                  className="cr-primary"
                  disabled={!!busy}
                  onClick={() => void run('download')}
                >
                  {retry ? <RotateCw /> : <Download />} {retry ? 'Retry download' : 'Download and use'}
                </button>
              </>
            )}
          </div>
        )}
        {install &&
          busy !== 'status' &&
          !downloading &&
          (offer ? (
            <details className="ec-manual">
              <summary>Install with WinGet</summary>
              {manual}
            </details>
          ) : (
            manual
          ))}
        {report?.source === 'selected' &&
          !downloading &&
          (reset ? (
            <div className="ec-reset">
              <p>Return to automatic detection? Your FFmpeg file stays on this device.</p>
              <button type="button" className="ec-link" disabled={!!busy} onClick={() => ask(false)}>
                Keep selection
              </button>
              <button type="button" className="ec-link" disabled={!!busy} onClick={() => void run('forget')}>
                Use automatic detection
              </button>
            </div>
          ) : (
            <button type="button" className="ec-link" disabled={!!busy} onClick={() => ask(true)}>
              Forget selection
            </button>
          ))}
        {!!error && !retry && (
          <p className="ec-failure" role="alert">
            {error}
          </p>
        )}
        {ready && (
          <button type="button" className="ec-link" disabled={!!busy} onClick={() => void run('check')}>
            <RotateCw /> Check again
          </button>
        )}
      </div>
      {downloading ? (
        <div className="ec-actions">
          <button
            type="button"
            className="cr-secondary"
            onClick={() => transfer.current && cancel(transfer.current)}
            disabled={stopping || progress >= 99}
          >
            {stopping ? 'Cancelling…' : 'Cancel download'}
          </button>
        </div>
      ) : (
        <div className="ec-actions">
          {!override && (
            <button
              type="button"
              className="cr-secondary"
              disabled={!!busy}
              onClick={() => void run(confirm ? 'status' : 'choose')}
            >
              {!confirm && <FolderOpen />}
              {confirm ? 'Cancel' : 'Choose FFmpeg'}
            </button>
          )}
          <button
            type="button"
            className={offer ? 'cr-secondary' : 'cr-primary'}
            disabled={!!busy || (changed && !override)}
            onClick={() => (ready ? close() : void run(confirm ? 'use' : 'check'))}
          >
            {checking || busy === 'status' ? (
              <Spinner />
            ) : ready ? (
              <Check />
            ) : confirm ? (
              <ShieldCheck />
            ) : (
              <RotateCw />
            )}
            {checking ? 'Checking…' : ready ? 'Done' : confirm ? 'Test and use' : 'Check again'}
          </button>
        </div>
      )}
    </section>
  )
}
