import { useEffect, useMemo, useRef, useState } from 'react'
import { CloudUpload, Copy, Download, FileImage, Film, Link2 } from 'lucide-react'
import { duration, exportMedia, outputSize, type ExportOptions, type Media, type Project } from '../engine'
import { encoderRates, untouchedVideo } from '../engine/encoding'
import type { SourceInfo } from '../engine/motion'
import { Dialog, ErrorText, Select, Spinner, useToast } from '../ui'
import {
  copyImage,
  desktop,
  extensionOf,
  fmtBytes,
  isCancel,
  mac,
  message,
  nativeMP4,
  forgetFile,
  save,
  type Source,
} from '../platform'
import { presentProgress } from '../capture/image-action'
import type { Mode } from '../projects'
import { timecode } from './Timeline'
import { gifEdges, gifSize, type GifEdge, type GifSettings } from './gif/options'

type Compression = NonNullable<ExportOptions['compression']>
const profiles: [Compression, string][] = [
  ['compact', 'Compact'],
  ['balanced', 'Balanced'],
  ['high', 'High quality'],
]

export type CreateLink = (source: Source, title: string, video: boolean) => void
type Props = {
  doc: Project
  media: Media
  original: Source
  title: string
  mode: Mode
  time: number
  close: () => void
  share: CreateLink
  uploading?: boolean
  active: 'save' | 'share' | 'copy'
}
export function Export({ doc, media, original, title, mode, time, close, share, active, uploading }: Props) {
  const sourceFormat = extensionOf(original)
  const unchanged = useMemo(() => untouchedVideo(media, doc), [doc, media])
  const preferWebm =
    !desktop &&
    typeof VideoEncoder === 'undefined' &&
    !globalThis.MediaRecorder?.isTypeSupported?.('video/mp4') &&
    !(unchanged && sourceFormat === 'mp4')
  const [format, setFormat] = useState<ExportOptions['format']>(
    mode === 'static' ? 'png' : preferWebm || (unchanged && sourceFormat === 'webm') ? 'webm' : 'mp4',
  )
  const [gif, setGif] = useState(false)
  const [edge, setEdge] = useState<GifEdge>(720)
  const [gifRate, setGifRate] = useState<GifSettings['fps']>(15)
  const [colors, setColors] = useState<GifSettings['colors']>(128)
  const [size, setSize] = useState<ExportOptions['resolution']>('original')
  const [rate, setRate] = useState<number | 'source'>(media.video ? 'source' : 30)
  const [profile, setProfile] = useState<Compression | 'source'>('source')
  const [info, setInfo] = useState<SourceInfo>()
  const [support, setSupport] = useState<{ key: string; rates: number[] }>()
  const [progress, setProgress] = useState<number>()
  const [error, setError] = useState('')
  const [intent, setIntent] = useState(active)
  const [delivery, setDelivery] = useState<Props['active']>()
  const [committing, setCommitting] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const [notice, setNotice] = useState('')
  // Keep only the last successful still during this dialog. A denied copy
  // or dismissed save sheet can be retried without re-rendering the image.
  const prepared = useRef<
    | {
        media: Media
        doc: Project
        time: number
        size: ExportOptions['resolution']
        format: ExportOptions['format']
        image: Blob
      }
    | undefined
  >(undefined)
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])
  useEffect(() => {
    setError('')
    setNotice('')
    setCopyFailed(false)
  }, [format, size, rate, profile, intent, gif, edge, gifRate, colors])
  const motion = format === 'mp4' || format === 'webm'
  const localGif = gif && motion && intent === 'save'
  const shareVideo = motion && intent === 'share'
  const canCopy =
    motion &&
    !localGif &&
    unchanged &&
    size === 'original' &&
    (shareVideo ? sourceFormat === 'mp4' || sourceFormat === 'webm' : sourceFormat === format)
  const raw = canCopy && profile === 'source' && rate === 'source'
  const compression = profile === 'source' ? 'balanced' : profile
  const working = progress !== undefined
  const toast = useToast()
  const encoded = outputSize(media, doc, { format, resolution: size })
  const natural = outputSize(media, doc)
  const gifDimensions = gifSize(natural, edge)
  const availableEdges = gifEdges.filter(
    (_, i) => !i || gifEdges[i - 1] < Math.max(natural.width, natural.height),
  )
  const dim = localGif ? gifDimensions : raw ? media : encoded
  const audio = media.video && doc.clips.some(c => !c.muted && c.volume > 0)
  const key = [format, shareVideo, compression, audio, encoded.width, encoded.height].join('/')
  useEffect(() => {
    if (!motion || localGif) return
    const c = new AbortController()
    const unavailable = () => setInfo({ videoDecodable: false, audioDecodable: false, hasAudio: false })
    const timeout = setTimeout(() => {
      c.abort()
      unavailable()
    }, 5000)
    import('../engine/motion')
      .then(({ inspectSource }) => inspectSource(media, c.signal))
      .then(data => {
        if (!c.signal.aborted) setInfo(data)
      })
      .catch(() => {
        if (!c.signal.aborted) unavailable()
      })
      .finally(() => clearTimeout(timeout))
    return () => {
      clearTimeout(timeout)
      c.abort()
    }
  }, [media, motion, localGif])
  useEffect(() => {
    if (!info || !motion || localGif || working) return
    const c = new AbortController()
    const timeout = setTimeout(() => {
      c.abort()
      setSupport({ key, rates: [] })
    }, 5000)
    import('../engine/motion')
      .then(({ fastRates }) =>
        fastRates(info, encoded, audio, { format, forShare: shareVideo, compression, signal: c.signal }),
      )
      .then(rates => {
        if (!c.signal.aborted) setSupport({ key, rates })
      })
      .catch(() => {
        if (!c.signal.aborted) setSupport({ key, rates: [] })
      })
      .finally(() => clearTimeout(timeout))
    return () => {
      clearTimeout(timeout)
      c.abort()
    }
  }, [info, key, motion, localGif, working])
  const rates = support?.key === key ? support.rates : []
  const sourceRate = info?.fps
  const canMatch = sourceRate !== undefined && (sourceRate <= 60 || rates.includes(sourceRate))
  const maximum = rates.includes(120) ? 120 : rates.includes(90) ? 90 : 60
  const checking =
    motion &&
    !raw &&
    rate === 'source' &&
    (!info || (sourceRate !== undefined && sourceRate > 60 && support?.key !== key))
  const fps = rate === 'source' ? (canMatch && sourceRate ? sourceRate : sourceRate ? maximum : 30) : rate
  const blocked = !localGif && (!!checking || (fps > 60 && !rates.includes(fps)))
  const frameOptions: [string | number, string][] = []
  if ((canCopy && profile === 'source') || canMatch || checking)
    frameOptions.push([
      'source',
      sourceRate ? 'Source · ' + Number(sourceRate.toFixed(2)) + ' fps' : 'Source',
    ])
  for (const n of [24, 30, 60, 90, 120]) {
    if (n <= 60 || rates.includes(n) || rate === n) frameOptions.push([n, n + ' fps'])
  }
  const compressionOptions: [string, string][] = canCopy ? [['source', 'Original'], ...profiles] : profiles
  const target = encoderRates(encoded, fps, compression)
  const estimate = ((target.video + (audio && info?.hasAudio ? target.audio : 0)) * duration(doc)) / 8
  async function imageFor(which: Props['active'], signal: AbortSignal) {
    const wanted = which === 'copy' ? 'png' : format
    const cached = prepared.current
    if (
      cached &&
      cached.doc === doc &&
      cached.media === media &&
      cached.time === time &&
      cached.size === size &&
      cached.format === wanted
    )
      return cached.image
    prepared.current = undefined
    if (encoded.width * encoded.height >= 1024 * 1024) await presentProgress()
    signal.throwIfAborted()
    const image = await exportMedia(media, doc, { format: wanted, time, resolution: size, signal })
    signal.throwIfAborted()
    prepared.current = { media, doc, time, size, format: wanted, image }
    return image
  }
  async function run(which: Props['active'] = intent) {
    if (working || blocked || abort.current) return
    const ctl = new AbortController()
    abort.current = ctl
    setError('')
    setNotice('')
    setCopyFailed(false)
    setDelivery(which)
    setProgress(0)
    let converted: string | undefined
    try {
      if (!motion && which === 'copy') {
        const image = imageFor(which, ctl.signal)
        // Safari checks for a user gesture at clipboard.write. Calling it
        // after awaiting a PNG encoder can lose that gesture.
        if (desktop) {
          const bytes = await image
          ctl.signal.throwIfAborted()
          setCommitting(true)
          await copyImage(bytes, ctl.signal)
        } else {
          await copyImage(
            image.then(png => {
              ctl.signal.throwIfAborted()
              setCommitting(true)
              return png
            }),
            ctl.signal,
          )
        }
        if (!ctl.signal.aborted) {
          toast('Image copied')
          close()
        }
        return
      }
      const forNativeMP4 = desktop && !mac && which === 'save' && format === 'mp4' && !raw && !localGif
      const data = !motion
        ? await imageFor(which, ctl.signal)
        : localGif
          ? await (
              await import('./gif/export')
            ).exportGif(media, doc, { ...gifDimensions, fps: gifRate, colors }, ctl.signal, setProgress)
          : raw
            ? original
            : await exportMedia(media, doc, {
                format,
                forShare: shareVideo,
                forNativeMP4,
                time,
                resolution: size,
                fps,
                compression,
                signal: ctl.signal,
                onProgress: value => setProgress(forNativeMP4 ? value * 0.85 : value),
              })
      if (ctl.signal.aborted) return
      if (forNativeMP4 && data instanceof Blob && /^video\/webm\b/i.test(data.type)) {
        setNotice('Converting the edited video to MP4 on this device…')
        converted = await nativeMP4(data, duration(doc), compression, ctl.signal, n =>
          setProgress(0.85 + 0.15 * n),
        )
        if (ctl.signal.aborted) return
        setNotice('')
      }
      setProgress(1)
      setCommitting(true)
      if (which === 'share') {
        share(data, title, motion)
      } else if (await save(converted ?? data, title, ctl.signal)) {
        if (ctl.signal.aborted) return
        toast(desktop ? 'Export saved' : 'Download started')
      } else {
        setNotice('Save canceled. Your edits are unchanged.')
        return
      }
      close()
    } catch (e) {
      setNotice('')
      if (!isCancel(e) && !ctl.signal.aborted) {
        const denied = e instanceof DOMException && ['NotAllowedError', 'SecurityError'].includes(e.name)
        setCopyFailed(which === 'copy')
        setError(
          which === 'copy' && denied
            ? 'Clipboard access was denied. Allow access or save a PNG.'
            : message(e),
        )
        // A browser can deny the clipboard before its pending item resolves.
        ctl.abort()
      }
    } finally {
      if (converted) await forgetFile(converted).catch(() => {})
      setProgress(undefined)
      setDelivery(undefined)
      setCommitting(false)
      abort.current = null
    }
  }
  function dismiss() {
    if (committing) return
    if (abort.current) abort.current.abort()
    else close()
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if ((!e.metaKey && !e.ctrlKey) || e.defaultPrevented || e.altKey || e.isComposing) return
      if (!Array.from(document.querySelectorAll('dialog[open]')).at(-1)?.classList.contains('export-dialog'))
        return
      const k = e.key.toLowerCase()
      if (k !== 's' && k !== 'c') return
      if (
        k === 'c' &&
        (motion ||
          !window.getSelection()?.isCollapsed ||
          (e.target as Element)?.closest?.('input, textarea, [contenteditable=true]'))
      )
        return
      e.preventDefault()
      e.stopPropagation()
      if (e.repeat || motion || working || abort.current) return
      if (k === 'c') {
        setFormat('png')
        setIntent('copy')
        void run('copy')
      } else {
        setIntent('save')
        void run('save')
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })
  const progressLabel =
    delivery === 'copy'
      ? 'Copying image…'
      : delivery === 'share'
        ? 'Preparing link…'
        : committing
          ? desktop
            ? 'Saving…'
            : 'Downloading…'
          : 'Preparing image…'
  const modifier = mac ? 'Meta+' : 'Control+'
  const formatChoices: [string, string][] = motion
    ? [
        ['mp4', 'MP4'],
        ['webm', 'WebM'],
        ['gif', 'GIF'],
      ]
    : [
        ['png', 'PNG'],
        ['jpeg', 'JPEG'],
        ['webp', 'WebP'],
      ]
  return (
    <Dialog title="Export" onClose={dismiss} locked={committing} className="export-dialog">
      <div className="dialog-content">
        <div className="export-name">
          <span>{motion ? <Film size={19} /> : <FileImage size={19} />}</span>
          <div>
            <b>{title}</b>
            <small>
              {dim.width} × {dim.height}{' '}
              {motion ? ' · ' + timecode(duration(doc)) : media.video ? ' · Frame at ' + timecode(time) : ''}
            </small>
          </div>
        </div>
        {(!working || !motion) && (
          <>
            <div className="export-options">
              <button disabled={working} aria-pressed={intent === 'save'} onClick={() => setIntent('save')}>
                <Download size={18} />
                {desktop ? 'Save file' : 'Download'}
              </button>
              <button
                disabled={working || uploading}
                aria-pressed={intent === 'share'}
                onClick={() => setIntent('share')}
              >
                <Link2 size={18} />
                Share link
              </button>
              {!motion && (
                <button
                  disabled={working}
                  aria-pressed={intent === 'copy'}
                  onClick={() => {
                    setFormat('png')
                    setIntent('copy')
                  }}
                >
                  <Copy size={18} />
                  Clipboard
                </button>
              )}
            </div>
            <div className="export-settings">
              {intent !== 'copy' && !shareVideo && (
                <div>
                  <span>Format</span>
                  <Select
                    label="Format"
                    disabled={working}
                    value={localGif ? 'gif' : format}
                    options={formatChoices}
                    onChange={v => {
                      setGif(v === 'gif')
                      if (v !== 'gif') setFormat(v as ExportOptions['format'])
                    }}
                  />
                </div>
              )}
              {localGif ? (
                <>
                  <div>
                    <span>Resolution</span>
                    <Select
                      label="Resolution"
                      value={Math.min(edge, availableEdges.at(-1)!)}
                      options={availableEdges.map(limit => {
                        const { width, height } = gifSize(natural, limit)
                        return [limit, width + ' × ' + height]
                      })}
                      onChange={v => setEdge(Number(v) as GifEdge)}
                    />
                  </div>
                  <div>
                    <span>Frame rate</span>
                    <Select
                      label="Frame rate"
                      value={gifRate}
                      options={[
                        [15, '15 fps'],
                        [24, '24 fps'],
                      ]}
                      onChange={v => setGifRate(Number(v) as GifSettings['fps'])}
                    />
                  </div>
                  <div>
                    <span>Colors</span>
                    <Select
                      label="Colors"
                      value={colors}
                      options={[
                        [64, '64 · Small'],
                        [128, '128 · Balanced'],
                        [256, '256 · Full'],
                      ]}
                      onChange={v => setColors(Number(v) as GifSettings['colors'])}
                    />
                  </div>
                  <p className="sub">Loops without sound. Shorter clips make smaller GIFs.</p>
                </>
              ) : (
                <div>
                  <span>Resolution</span>
                  <Select
                    label="Resolution"
                    disabled={working}
                    value={size || 'original'}
                    options={[
                      ['original', 'Original'],
                      [1080, '1080p'],
                      [720, '720p'],
                    ]}
                    onChange={v => setSize(v === 'original' ? v : (Number(v) as 1080 | 720))}
                  />
                </div>
              )}
              {motion && !localGif && (
                <>
                  <div>
                    <span>Frame rate</span>
                    <Select
                      label="Frame rate"
                      value={raw || checking || (rate === 'source' && canMatch) ? 'source' : fps}
                      options={frameOptions}
                      onChange={v => setRate(v === 'source' ? 'source' : Number(v))}
                    />
                  </div>
                  <div>
                    <span>Compression</span>
                    <Select
                      label="Compression"
                      value={raw ? 'source' : compression}
                      options={compressionOptions}
                      onChange={v => {
                        if (v === 'source') setRate('source')
                        setProfile(v as Compression | 'source')
                      }}
                    />
                  </div>
                  <p className="sub">
                    {raw
                      ? 'Original quality. No re-encoding on this device.'
                      : blocked
                        ? !checking && support?.key === key
                          ? 'Choose a supported frame rate or a smaller resolution.'
                          : 'Checking frame rate support…'
                        : 'Target ' +
                          fmtBytes(estimate) +
                          ' · ' +
                          (target.video / 1e6).toFixed(1) +
                          ' Mbps' +
                          (support?.key === key
                            ? maximum > 60
                              ? ' · Up to ' + maximum + ' fps'
                              : ' · 90/120 fps unavailable here'
                            : '')}
                  </p>
                </>
              )}
            </div>
            {intent === 'share' && (
              <p className="note-box">
                {shareVideo
                  ? gif
                    ? 'Share links use MP4. Save a file to keep the GIF.'
                    : 'Your server prepares an MP4 for playback.'
                  : 'Your server receives the exported image.'}{' '}
                You’ll set the link expiry before uploading.
              </p>
            )}
            {motion && media.video && !raw && !localGif && (
              <p className="sub">Keep the editor open while exporting. Processing happens on this device.</p>
            )}
          </>
        )}
        {working && motion && (
          <>
            <p>
              {progress === 1
                ? 'Finishing…'
                : 'Exporting on this device · ' + Math.round(progress * 100) + '%'}
            </p>
            <div
              className="progress"
              role="progressbar"
              aria-label="Export progress"
              aria-valuenow={Math.round(progress * 100)}
            >
              <span style={{ transform: `scaleX(${progress})` }} />
            </div>
          </>
        )}
        {notice && (
          <p className="sub" role="status">
            {notice}
          </p>
        )}
        <ErrorText error={error} />
        {copyFailed && !working && (
          <button
            className="btn"
            type="button"
            onClick={() => {
              setIntent('save')
              void run('save')
            }}
          >
            <Download size={16} /> {desktop ? 'Save PNG instead' : 'Download PNG instead'}
          </button>
        )}
      </div>
      <div className="dialog-actions">
        <button className="btn quiet" disabled={committing} onClick={dismiss}>
          Cancel
        </button>
        <button
          className="btn primary"
          disabled={working || blocked}
          onClick={() => void run()}
          aria-busy={working}
          aria-live="polite"
          aria-keyshortcuts={
            !motion && intent !== 'share' ? modifier + (intent === 'copy' ? 'C' : 'S') : undefined
          }
        >
          {working ? (
            <Spinner size={16} />
          ) : intent === 'share' ? (
            <CloudUpload size={16} />
          ) : intent === 'copy' ? (
            <Copy size={16} />
          ) : (
            <Download size={16} />
          )}
          {working
            ? motion
              ? 'Exporting…'
              : progressLabel
            : intent === 'share'
              ? 'Continue'
              : intent === 'copy'
                ? 'Copy image'
                : 'Export ' + (localGif ? 'GIF' : format.toUpperCase())}
        </button>
      </div>
    </Dialog>
  )
}
