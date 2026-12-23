import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type Ref,
} from 'react'
import {
  ChevronDown,
  ChevronLeft,
  Cloud,
  CloudCheck,
  Clapperboard,
  CloudUpload,
  Copy,
  Crop as CropIcon,
  Download,
  Image as ImageSymbol,
  Film,
  Share2,
  Check,
  Maximize2,
  Keyboard,
  Pin,
  ScanSearch,
  Scissors,
  Captions,
  QrCode,
  PanelRight,
  Redo2,
  SlidersHorizontal,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import {
  createProject,
  loadMedia,
  duration,
  exportMedia,
  outputSize,
  Preview,
  type Annotation,
  type Media,
  type Point,
  type Project,
  type Tool,
} from '../engine'
import {
  copyImage,
  desktop,
  desktopMac,
  mac,
  id,
  message,
  save,
  fmtBytes,
  fmtTime,
  href,
  ServerError,
} from '../platform'
import { presentProgress } from '../capture/image-action'
import { loadProjectMedia } from '../projectMedia'
import { invoke } from '@tauri-apps/api/core'
import { syncProject, localAssistant, transcribe, propose } from '../cloud/client'
import { Eye } from 'lucide-react'
import { locate } from '../engine/model'
import { useFrameStep } from './useFrameStep'
import {
  makeThumb,
  pendingOriginal,
  persist,
  ProjectChanged,
  saveCopy,
  type Mode,
  type Work,
} from '../projects'
import { Confirm, Dialog, ErrorText, IconButton, Options, Spinner, useToast, useConfig } from '../ui'
import { Inspector, Tools, toolSize, type Ink, sections, tools } from './Inspector'
import type { Command } from './FindTool'
import { Crop } from './Crop'
import ReadText from './ReadText'
import PixelTool from './PixelTool'
import { Export } from './Export'
import { guideSeed, type GuideSeed } from '../guides/model'
import { Timeline, playbackClock } from './Timeline'
import {
  autoZoom,
  changeClip,
  changeZoom,
  clamp,
  emptyTime,
  hit,
  split,
  translated,
  updateIn,
  type Edit,
  type Section,
  type Selection,
} from './edit'
import './studio.css'
import './header.css'
import './dock.css'
const CloudSave = lazy(() => import('../cloud/CloudSave'))
const Clips = lazy(() => import('./Clips'))
const Scan = lazy(() => import('../codes/Scan'))
const FindTool = lazy(() => import('./FindTool'))

interface EditorProps {
  work: Work
  temporary?: boolean
  uploading?: boolean
  settings?: () => void
  beforeSwitch?: Ref<(localOnly?: boolean) => Promise<boolean>>
  done: (saved?: Work) => void
  destroy: () => void | Promise<void>
  share: (source: Work['source'], title: string, video: boolean, guide?: GuideSeed) => void
  embedded?: boolean
  expand?: (work: Work) => void
}
export function Studio(props: EditorProps) {
  const [media, set] = useState<Media>(),
    [error, fail] = useState('')
  const [attempt, retry] = useState(0)
  const [slow, markSlow] = useState(false)
  const [backup, setBackup] = useState<'pending' | 'ready' | 'missing'>(
    props.work.stored ? 'ready' : 'pending',
  )
  const [discard, askDiscard] = useState(false)
  const toast = useToast()
  const { source, video } = props.work
  useEffect(() => {
    let active = true
    void pendingOriginal(props.work).then(
      () => active && setBackup(props.work.stored ? 'ready' : 'missing'),
      () => active && setBackup('missing'),
    )
    return () => {
      active = false
    }
  }, [props.work, props.temporary])
  useEffect(() => {
    const abort = new AbortController()
    const timer = setTimeout(() => markSlow(true), 2500)
    let loaded: Media | undefined
    loadProjectMedia(source, video, abort.signal)
      .then(result => {
        if (abort.signal.aborted) result.dispose()
        else {
          loaded = result
          set(result)
        }
      })
      .catch(err => {
        if (!abort.signal.aborted) fail(message(err))
      })
      .finally(() => clearTimeout(timer))
    return () => {
      clearTimeout(timer)
      abort.abort()
      loaded?.dispose()
    }
  }, [source, video, attempt])
  if (!media)
    return (
      <div className="studio-load">
        {error || slow ? (
          <>
            {error ? (
              <ErrorText error={error} />
            ) : (
              <div className="inline" role="status">
                <Spinner size={16} />
                {video ? 'Opening video…' : 'Opening image…'}
              </div>
            )}
            {error && backup === 'missing' && !props.embedded && (
              <p>Save your original before closing. There’s no local copy yet.</p>
            )}
            <div className="inline">
              {(error || backup === 'ready') && (
                <button
                  className="btn"
                  disabled={props.uploading || backup === 'pending'}
                  onClick={() => (backup === 'missing' && !props.embedded ? askDiscard(true) : props.done())}
                >
                  {backup === 'missing' && !props.embedded ? 'Discard' : 'Back to library'}
                </button>
              )}
              <button
                className="btn"
                onClick={() => save(source, props.work.title).catch(e => toast(message(e), true))}
              >
                Save original
              </button>
              {error && (
                <button
                  className="btn primary"
                  onClick={() => {
                    markSlow(false)
                    fail('')
                    retry(n => n + 1)
                  }}
                >
                  Try again
                </button>
              )}
            </div>
            {discard && (
              <Confirm
                title="Discard this original?"
                body="This file will be removed from Stillcut. Save a copy first if you need it."
                label="Discard"
                onClose={() => askDiscard(false)}
                onConfirm={async () => {
                  await props.destroy()
                }}
              />
            )}
          </>
        ) : (
          <Spinner />
        )}
      </div>
    )
  return <Editor {...props} media={media} />
}
function useHistory(initial: Project) {
  const [doc, update] = useState(initial)
  const current = useRef(doc),
    past = useRef<Project[]>([]),
    future = useRef<Project[]>([])
  const last = useRef({ group: '', time: 0 })
  const edit: Edit = useCallback((patch, group = '') => {
    const time = Date.now()
    const previous = current.current
    if (!group || group !== last.current.group || time - last.current.time > 1100) {
      past.current.push(previous)
      if (past.current.length > 70) past.current.shift()
    }
    last.current = { group, time }
    future.current = []
    current.current = { ...previous, ...patch }
    update(current.current)
  }, [])
  function go(from: Project[], to: Project[]) {
    if (!from.length) return
    last.current.group = ''
    to.push(current.current)
    current.current = from.pop()!
    update(current.current)
  }
  return {
    doc,
    edit,
    undo: () => go(past.current, future.current),
    redo: () => go(future.current, past.current),
    back: past.current.length > 0,
    forward: future.current.length > 0,
  }
}
type DragFn = (x: number, y: number) => void

function Editor({
  work,
  temporary = false,
  uploading = false,
  settings,
  beforeSwitch,
  done,
  share,
  destroy,
  media,
  embedded = false,
  expand,
}: EditorProps & { media: Media }) {
  const toast = useToast()
  const cfg = useConfig()
  const [cloudSheet, openCloudSheet] = useState<{ error: string; finishing?: boolean; conflict?: boolean }>()
  const [clips, showClips] = useState(false)
  const [cloud, trackCloud] = useState(work.cloud)
  const [transcript, trackTranscript] = useState(work.transcript)
  const [connected, useLocal] = useState(() => desktop && localAssistant())
  useEffect(() => {
    const check = () => useLocal(desktop && localAssistant())
    window.addEventListener('stillcut-assistant', check)
    return () => window.removeEventListener('stillcut-assistant', check)
  }, [])
  const ai = connected
    ? 'ChatGPT'
    : cfg.features?.plan === 'openai'
      ? 'OpenAI'
      : cfg.features?.plan === 'ollama'
        ? 'Ollama'
        : undefined
  const speech =
    cfg.features?.transcript === 'whisper'
      ? 'Whisper on your server'
      : cfg.features?.transcript === 'openai'
        ? 'OpenAI'
        : undefined
  const [initial] = useState(() => {
    const doc = work.doc ?? createProject(media)
    if (!work.doc && work.points?.length) doc.zooms = autoZoom(doc, work.points)
    return doc
  })
  const { doc, edit, undo, redo, back, forward } = useHistory(initial)
  const [title, rename] = useState(work.title)
  const [mode, setMode] = useState<Mode>(work.mode)
  const [section, sectionState] = useState<Section>(
    work.video && work.mode === 'motion' && work.points?.length ? 'selection' : 'background',
  )
  const [selection, choose] = useState<Selection>(null)
  const [ink, setInk] = useState<Ink>({ tool: 'select', color: '#ff3e37', size: 5, text: 'Text' })
  const [clock] = useState(() => playbackClock(work.cursor || 0))
  const [focus, focusState] = useState(false)
  const [cropping, crop] = useState(false),
    [original, showOriginal] = useState(false)
  const [drawer, openDrawer] = useState(false)
  const [toolbox, setToolbox] = useState<HTMLElement | null>(null)
  const [panel, panelState] = useState(true)
  const [intent, exportDialog] = useState<'save' | 'share' | 'copy'>()
  const [quick, setQuick] = useState<'copy' | 'save' | 'pin' | 'copied'>()
  const [scanTime, scan] = useState<number>()
  const directAction = useRef<AbortController | null>(null)
  const feedback = useRef(0)
  useEffect(
    () => () => {
      directAction.current?.abort()
      window.clearTimeout(feedback.current)
    },
    [],
  )
  const [menu, exportMenu] = useState(false),
    [removePrompt, setRemovePrompt] = useState(false)
  const [finder, showFinder] = useState(false)
  const [error, setError] = useState(''),
    [leaving, leave] = useState(false)
  const [value, setValue] = useState<{ pos: Point; text: string }>()
  const [box, setBox] = useState({ w: 640, h: 390 })
  const canvas = useRef<HTMLCanvasElement>(null),
    viewport = useRef<HTMLDivElement>(null),
    wrapper = useRef<HTMLDivElement>(null)
  const layers = useRef<HTMLDivElement>(null)
  const preview = useRef<Preview | null>(null),
    drag = useRef<DragFn | null>(null)
  const lastSave = useRef(pendingOriginal(work)),
    active = useRef(true)
  const savedTime = useRef(work.updated)
  const committed = useRef({
    doc: temporary ? initial : work.stored ? work.doc : undefined,
    title: work.title,
    mode: work.mode,
  })
  const inFlight = useRef(0)
  const focusPrev = useRef<number>(0)
  const total = duration(doc)
  const motion = mode === 'motion'
  const directBusy = !!quick && quick !== 'copied'
  const canEdit = !cropping && !leaving && !directBusy
  // The crop surface needs the entire source, including its privacy masks.
  const viewDoc = cropping
    ? {
        ...createProject(media),
        clips: doc.clips,
        annotations: doc.annotations.filter(a => a.type === 'redact' || a.type === 'pixelate'),
      }
    : focus && selection?.kind === 'zooms'
      ? { ...doc, zooms: doc.zooms.filter(z => z.id !== selection.id) }
      : doc
  const dim = outputSize(media, viewDoc)
  const factor = Math.min(box.w / dim.width, box.h / dim.height)
  const titleBar = desktopMac ? { 'data-tauri-drag-region': '' } : {}
  const plainTitle = title.trim() || work.title

  useLayoutEffect(() => {
    const el = viewport.current!
    const onSize = () => setBox({ w: Math.max(1, el.clientWidth), h: Math.max(1, el.clientHeight) })
    onSize()
    const o = new ResizeObserver(onSize)
    o.observe(el)
    const p = new Preview(canvas.current!, media, clock.publish, e => toast(message(e), true), layers.current)
    preview.current = p
    p.update(initial)
    p.seek(work.cursor || 0)
    return () => {
      p.dispose()
      preview.current = null
      o.disconnect()
    }
  }, [media])
  useLayoutEffect(() => {
    preview.current?.update(viewDoc)
  }, [doc, cropping, focus, selection?.id])
  useEffect(() => {
    if (!menu) return
    const close = () => exportMenu(false)
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [menu])
  function snapshot(): Work {
    const thumb = canvas.current && !cropping && preview.current?.flush(doc) ? makeThumb(canvas.current) : ''
    const trimmed =
      media.video && (doc.clips.length > 1 || doc.clips[0].start > 0 || doc.clips[0].end < media.duration)
    const masked =
      trimmed ||
      doc.crop.width !== 1 ||
      doc.crop.height !== 1 ||
      doc.annotations.some(a => a.type === 'redact' || a.type === 'pixelate')
    return {
      ...work,
      title: plainTitle,
      mode,
      doc,
      thumb: thumb || (masked ? '' : work.thumb),
      cursor: preview.current?.time || 0,
      width: dim.width,
      height: dim.height,
      seconds: motion ? total : 0,
      updated: Date.now() / 1000,
    }
  }
  function saveProject() {
    const unchanged = () =>
      (temporary || work.stored) &&
      doc === committed.current.doc &&
      plainTitle === committed.current.title &&
      mode === committed.current.mode
    // Merely opening and closing a project must not overwrite edits made elsewhere.
    if (!inFlight.current && unchanged()) return Promise.resolve()
    const next = snapshot()
    inFlight.current++
    lastSave.current = lastSave.current
      .catch(() => {})
      .then(async () => {
        if (!active.current || unchanged()) return
        next.stored = work.stored
        next.revision = work.revision
        next.cloud = work.cloud
        next.transcript = work.transcript
        await persist(next)
        savedTime.current = next.updated
        work.stored = true
        work.revision = next.revision
        committed.current = { doc, title: plainTitle, mode }
      })
      .finally(() => {
        inFlight.current--
      })
    return lastSave.current
  }
  function showSaveError(e: unknown) {
    setError(
      e instanceof ProjectChanged
        ? e.message
        : 'Can’t save this project locally. Export a copy before closing.',
    )
  }
  useEffect(() => {
    if (embedded || cropping || leaving || removePrompt) return
    const handle = window.setTimeout(
      () =>
        saveProject()
          .then(() => setError(''))
          .catch(showSaveError),
      660,
    )
    return () => clearTimeout(handle)
  }, [title, doc, mode, cropping, removePrompt, leaving, temporary])
  async function preparePrivate() {
    await saveProject()
    await lastSave.current
    return { ...snapshot(), updated: savedTime.current }
  }
  async function remember(next: Work) {
    // Queue metadata writes with autosaves to preserve the local revision.
    const result = lastSave.current
      .catch(() => {})
      .then(async () => {
        const current = { ...next, stored: work.stored, revision: work.revision }
        await persist(current)
        work.revision = current.revision
        work.stored = true
        work.cloud = next.cloud
        work.transcript = next.transcript
        savedTime.current = next.updated
        trackCloud(next.cloud)
        trackTranscript(next.transcript)
      })
    lastSave.current = result
    await result
  }
  function showSync() {
    if (uploading) {
      toast('Finish or cancel the recording upload before saving to the cloud.', 'info')
      return
    }
    preview.current?.pause()
    openCloudSheet({ error: '' })
  }
  async function commit(localOnly = false) {
    if (uploading) {
      toast('Finish or cancel the upload before closing.', 'info')
      return false
    }
    if (!canEdit || drag.current || directAction.current || embedded || (localOnly && value)) {
      if (localOnly)
        toast(
          cropping ? 'Apply or cancel the crop first.' : 'Finish the current edit before closing.',
          'info',
        )
      return false
    }
    preview.current?.pause()
    leave(true)
    try {
      const data = await preparePrivate()
      // The window controls save to this device. Only Done or switching
      // projects initiates a sync for an existing cloud project.
      if (localOnly) {
        leave(false)
        return true
      }
      if (data.cloud && data.updated > data.cloud.syncedAt) {
        try {
          const current = await syncProject(data, false, href(), new AbortController().signal, () => {})
          await remember({ ...data, cloud: current })
        } catch (e) {
          const conflict = e instanceof ServerError && [409, 404].includes(e.status)
          openCloudSheet({ error: message(e), finishing: true, conflict })
          leave(false)
          return false
        }
      }
      return true
    } catch (e) {
      showSaveError(e)
      leave(false)
      return false
    }
  }
  useImperativeHandle(beforeSwitch, () => commit)
  async function finish() {
    if (!canEdit || drag.current) return
    if (embedded) {
      expand?.(snapshot())
      return
    }
    if (await commit()) done()
  }
  async function keepCopy() {
    if (!canEdit || drag.current || uploading) return
    preview.current?.pause()
    leave(true)
    try {
      await lastSave.current.catch(() => {})
      const copy = await saveCopy(snapshot())
      toast('Saved as ' + copy.title)
      done(copy)
    } catch (e) {
      showSaveError(e)
      leave(false)
    }
  }
  function showSection(next: Section, mobile = true) {
    sectionState(next)
    panelState(true)
    if (mobile) openDrawer(true)
  }
  function select(s: Selection, mobile = true) {
    choose(s)
    setInk(v => ({ ...v, tool: 'select' }))
    focusState(false)
    if (s) showSection(s.kind === 'annotations' ? 'draw' : 'selection', mobile)
  }
  function seek(t: number) {
    preview.current?.pause()
    preview.current?.seek(t)
  }
  const stepFrame = useFrameStep(media, doc, clock, () => preview.current?.pause(), seek)
  function toggle() {
    const p = preview.current
    if (!p) return
    if (p.playing) p.pause()
    else p.play()
  }
  function tool(t: Ink['tool']) {
    choose(null)
    focusState(false)
    preview.current?.pause()
    setInk(old => ({ ...old, tool: t, size: toolSize(t) }))
    if (t !== 'select') showSection('draw', false)
    openDrawer(false)
  }
  function remove() {
    if (!selection) return
    if (selection.kind === 'clips') {
      if (doc.clips.length === 1) {
        toast('Keep at least one clip in the project.', true)
        return
      }
      edit(changeClip(doc, selection.id))
    } else if (selection.kind === 'annotations')
      edit({ annotations: doc.annotations.filter(x => x.id !== selection.id) })
    else if (selection.kind === 'captions')
      edit({ captions: doc.captions.filter(x => x.id !== selection.id) })
    else edit({ zooms: doc.zooms.filter(x => x.id !== selection.id) })
    select(null)
  }
  function onSplit() {
    const result = split(doc, preview.current?.time ?? clock.read().time)
    if (!result) {
      toast('Move the playhead inside a clip first.')
      return
    }
    edit({ clips: result.clips })
    select({ kind: 'clips', id: result.selected }, false)
  }
  function addEffect(kind: 'zooms' | 'captions') {
    const span = emptyTime(doc[kind], total, clock.read().time, Math.min(2.2, Math.max(0.4, total * 0.35)))
    if (!span) {
      toast('Make room on this track by shortening an existing effect.', true)
      return
    }
    if (kind === 'zooms')
      edit({ zooms: [...doc.zooms, { ...span, x: 0.5, y: 0.5, ease: 0.36, scale: 1.75 }] })
    else
      edit({
        captions: [
          ...doc.captions,
          {
            ...span,
            text: 'Your text',
            x: 0.5,
            y: 0.8,
            background: '#13151b',
            color: '#ffffff',
            size: 53,
            effect: 'rise',
          },
        ],
      })
    select({ kind, id: span.id })
    seek((span.start + span.end) / 2)
  }
  function auto() {
    const manual = doc.zooms.filter(z => !z.auto)
    const zooms = autoZoom(doc, work.points || []).filter(
      z => !manual.some(m => m.start < z.end && m.end > z.start),
    )
    if (!zooms.length) {
      toast(
        manual.length
          ? 'No clicks fit outside your manual zooms.'
          : 'This capture has no clicks in the selected range.',
      )
      return
    }
    edit({ zooms: [...manual, ...zooms].sort((a, b) => a.start - b.start) })
    select({ kind: 'zooms', id: zooms[0].id })
    seek((zooms[0].start + zooms[0].end) / 2)
  }
  const deselect = () => {
    select(null)
    tool('select')
    sectionState('background')
  }
  const switchMode = (next: Mode) => {
    if (!canEdit || drag.current) return
    preview.current?.pause()
    deselect()
    setMode(next)
    openDrawer(false)
  }
  async function quickImage(which: 'save' | 'copy' | 'pin') {
    if (motion || !canEdit || drag.current || directAction.current || intent) return
    const task = new AbortController()
    directAction.current = task
    preview.current?.pause()
    exportMenu(false)
    window.clearTimeout(feedback.current)
    setQuick(which)
    let copied = false
    try {
      const time = clock.read().time
      const png = presentProgress().then(() =>
        exportMedia(media, doc, { format: 'png', resolution: 'original', time, signal: task.signal }),
      )
      if (which === 'copy') {
        await copyImage(png, task.signal)
        if (!active.current || task.signal.aborted) return
        copied = true
        toast('Image copied')
        setQuick('copied')
        feedback.current = window.setTimeout(() => setQuick(undefined), 1400)
      } else if (which === 'pin') {
        const image = await png
        if (image.size > 24 * 1024 * 1024) throw new Error('Try a smaller crop to pin an image under 24 MB.')
        const bytes = await image.arrayBuffer()
        task.signal.throwIfAborted()
        await invoke<void>('pin_image', bytes)
        if (!task.signal.aborted) toast('Image pinned')
      } else if (await save(await png, plainTitle, task.signal)) {
        toast(desktop ? 'File saved' : 'Download started')
      }
    } catch (e) {
      if (!active.current || task.signal.aborted) return
      if (which === 'copy') toast('Clipboard unavailable. Save a PNG or retry in Export.', true)
      else toast(message(e), true)
      if (which !== 'pin') exportDialog(which)
    } finally {
      if (directAction.current === task) directAction.current = null
      if (!copied && active.current) setQuick(undefined)
    }
  }
  function exportFile(which: 'save' | 'share' | 'copy') {
    if (which === 'share' && uploading) {
      toast('A recording is already uploading.', 'info')
      return
    }
    if (cropping) {
      toast('Apply or cancel the crop before exporting.', 'info')
      return
    }
    if (leaving || drag.current || directAction.current) return
    preview.current?.pause()
    exportMenu(false)
    exportDialog(which)
  }
  function focusZoom() {
    const z = doc.zooms.find(x => x.id === selection?.id)
    if (!z) return
    if (!focus) focusPrev.current = clock.read().time
    focusState(!focus)
    seek(focus ? focusPrev.current : z.start)
    openDrawer(false)
  }
  function start(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (!canEdit || e.button !== 0) return
    const p = preview.current!
    p.pause()
    const point = (x: number, y: number) => {
      const a = p.point(x, y)
      return {
        x: clamp(a.x, doc.crop.x, doc.crop.x + doc.crop.width),
        y: clamp(a.y, doc.crop.y, doc.crop.y + doc.crop.height),
      }
    }
    const a = point(e.clientX, e.clientY)
    if (focus && selection?.kind === 'zooms') {
      const z = doc.zooms.find(x => x.id === selection.id)
      edit({ zooms: changeZoom(doc.zooms, selection.id, a) })
      focusState(false)
      if (z) seek((z.start + z.end) / 2)
      return
    }
    const group = 'draw-' + e.timeStamp
    e.currentTarget.setPointerCapture(e.pointerId)
    if (section === 'pointer' && doc.pointer?.enabled && !doc.pointer.follow && !doc.pointer.hidden) {
      const pointer = doc.pointer
      edit({ pointer: { ...pointer, ...a } }, group)
      drag.current = (x, y) => edit({ pointer: { ...pointer, ...point(x, y) } }, group)
      return
    }
    if (ink.tool === 'select') {
      const v = p.canvasPoint(e.clientX, e.clientY)
      const time = p.time
      const cap = doc.captions.find(
        x =>
          x.start <= time &&
          x.end >= time &&
          Math.abs(v.y - x.y) < x.size / 1000 &&
          Math.abs(v.x - x.x) < Math.max(0.08, (x.text.length * x.size) / 2400),
      )
      if (cap) {
        select({ kind: 'captions', id: cap.id }, false)
        drag.current = (x, y) => {
          const pos = p.canvasPoint(x, y)
          edit(
            { captions: updateIn(doc.captions, cap.id, { x: clamp(pos.x, 0, 1), y: clamp(pos.y, 0, 1) }) },
            group,
          )
        }
        return
      }
      const mark = doc.annotations
        .slice()
        .reverse()
        .find(x => hit(x, a))
      if (mark) {
        select({ kind: 'annotations', id: mark.id }, false)
        drag.current = (x, y) => {
          const b = point(x, y)
          edit(
            { annotations: updateIn(doc.annotations, mark.id, translated(mark, b.x - a.x, b.y - a.y)) },
            group,
          )
        }
      } else if (section === 'transform') {
        drag.current = (x, y) => {
          const b = p.canvasPoint(x, y)
          edit({ x: clamp(doc.x + b.x - v.x, -0.6, 0.6), y: clamp(doc.y + b.y - v.y, -0.6, 0.6) }, group)
        }
      } else {
        choose(null)
        if (section === 'selection') sectionState('background')
      }
      return
    }
    if (ink.tool === 'text') {
      setValue({ pos: a, text: ink.text === 'Text' ? '' : ink.text })
      return
    }
    const type: Tool = ink.tool
    const base: Annotation = { id: id(), type, ...a, color: ink.color, size: ink.size }
    if (type === 'pin') {
      base.text = String(doc.annotations.filter(x => x.type === 'pin').length + 1)
      edit({ annotations: [...doc.annotations, base] })
      return
    }
    const free = type === 'pen' || type === 'highlighter'
    const points = [a]
    drag.current = (x, y) => {
      const b = point(x, y)
      if (free) points.push(b)
      const item = free ? { ...base, points: points.slice() } : { ...base, x2: b.x, y2: b.y }
      edit({ annotations: [...doc.annotations, item] }, group)
    }
    drag.current(e.clientX, e.clientY)
  }
  function findTool() {
    preview.current?.pause()
    exportMenu(false)
    openDrawer(false)
    showFinder(true)
  }
  function editorCommands(): Command[] {
    const aliases: Record<Section, string> = {
      background: 'looks presets theme color gradient image wallpaper padding grain noise blur',
      style: 'border corner radius browser mac window shadow',
      transform: 'rotate tilt skew angle position offset',
      layout: 'aspect ratio canvas size logo',
      draw: 'drawing markup shape color',
      pointer: 'mouse highlights clicks smooth position halo',
      selection: 'speed audio sound volume mute motion blur effects',
    }
    const rows: Command[] = [
      {
        label: 'Crop',
        icon: CropIcon,
        terms: 'trim image',
        run: () => {
          focusState(false)
          crop(true)
        },
      },
      ...sections
        .filter(([id]) => motion || id !== 'selection')
        .map(([id, label, icon]) => ({
          label: id === 'selection' ? 'Motion and audio' : label,
          icon,
          terms: aliases[id],
          run: () => {
            select(null)
            showSection(id)
          },
        })),
    ]
    if (motion) {
      rows.splice(
        1,
        0,
        {
          label: 'Add zoom',
          icon: ScanSearch,
          terms: 'zoom in camera focus',
          keys: 'Z',
          run: () => addEffect('zooms'),
        },
        {
          label: 'Add caption',
          icon: Captions,
          terms: 'text subtitles',
          keys: 'T',
          run: () => addEffect('captions'),
        },
        { label: 'Split clip', icon: Scissors, terms: 'cut edit trim', keys: 'S', run: onSplit },
      )
      if (media.video)
        rows.push({
          label: 'Clips and transcript',
          icon: Clapperboard,
          terms: 'subtitles transcription ranges',
          run: () => showClips(true),
        })
    }
    for (const [id, label, icon] of tools) {
      rows.push({
        label: label.replace(/ \([A-Z]\)$/, ''),
        terms:
          id === 'redact'
            ? 'redact private cover block'
            : id === 'pixelate'
              ? 'obscure mosaic'
              : id === 'pin'
                ? 'steps'
                : '',
        icon,
        keys: id === 'text' && !motion ? 'T' : label.match(/\(([A-Z])\)$/)?.[1],
        run: () => tool(id),
      })
    }
    rows.push(
      { label: 'Read QR code', icon: QrCode, terms: 'scan', run: () => scan(clock.read().time) },
      { label: 'View original', icon: Eye, terms: 'source inspect', run: () => showOriginal(true) },
      {
        label: motion ? 'Switch to Static' : 'Switch to Motion',
        icon: motion ? ImageSymbol : Film,
        terms: 'mode screenshot video',
        run: () => switchMode(motion ? 'static' : 'motion'),
      },
      {
        label: 'Export',
        icon: Download,
        terms: 'download save png mp4 gif webm',
        keys: mac ? '⌘ ⇧ S' : 'Ctrl ⇧ S',
        run: () => exportFile('save'),
      },
      { label: 'Share', icon: Share2, terms: 'upload link', run: () => exportFile('share') },
    )
    return rows
  }
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      e.isComposing ||
      finder ||
      document.querySelector('dialog[open]') ||
      (embedded && !wrapper.current?.contains(document.activeElement))
    )
      return
    const k = e.key.toLowerCase(),
      mod = e.ctrlKey || e.metaKey
    if (mod && k === 's') {
      e.preventDefault()
      if (e.repeat) return
      if (motion || cropping || e.shiftKey) exportFile('save')
      else void quickImage('save')
      return
    }
    if (leaving || drag.current || directAction.current) return
    if (cropping) {
      if (k === 'escape') crop(false)
      return
    }
    if ((e.target as Element)?.closest('input,textarea,select,[contenteditable=true]')) return
    if (!embedded && !e.altKey && ((mod && k === 'k') || (!mod && (k === '/' || k === '?')))) {
      e.preventDefault()
      if (!e.repeat) findTool()
      return
    }
    if (mod && !motion && k === 'c' && !e.shiftKey && !e.altKey && !window.getSelection()?.toString()) {
      e.preventDefault()
      if (!e.repeat) void quickImage('copy')
      return
    }
    if (mod && k === 'z') {
      e.preventDefault()
      e.shiftKey ? redo() : undo()
      return
    }
    if (mod || e.altKey) return
    if (k === 'escape') {
      if (menu) exportMenu(false)
      else if (focus) focusZoom()
      else if (drawer) openDrawer(false)
      else deselect()
    } else if (k === 'backspace' || k === 'delete') {
      e.preventDefault()
      remove()
    } else if (motion && k === ' ' && !(e.target as Element)?.closest('button')) {
      e.preventDefault()
      toggle()
    } else if (motion && k === 'arrowleft') {
      e.preventDefault()
      if (e.shiftKey) seek(clock.read().time - 1)
      else stepFrame(-1)
    } else if (motion && k === 'arrowright') {
      e.preventDefault()
      if (e.shiftKey) seek(clock.read().time + 1)
      else stepFrame(1)
    } else if (motion && k === 'z') addEffect('zooms')
    else if (motion && k === 't') addEffect('captions')
    else if (motion && k === 's') onSplit()
    else {
      const picked = tools.find(t => t[1].toLowerCase().includes('(' + k + ')'))
      if (picked) tool(picked[0])
      else if (k === 't') tool('text')
    }
  })
  useEffect(() => {
    const key = (e: KeyboardEvent) => onKey(e)
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  return (
    <div
      ref={wrapper}
      className={
        'sc-studio' +
        (embedded ? ' embedded' : '') +
        (motion ? ' motion' : ' static') +
        (drawer ? ' show-inspector' : '') +
        (panel ? '' : ' closed-inspector') +
        (desktopMac ? ' native-mac' : '')
      }
      tabIndex={-1}
    >
      <header className="st-header" {...titleBar}>
        <div className="st-crumb" {...titleBar}>
          <button
            type="button"
            className="st-back"
            title={embedded ? 'Open full editor' : 'Back to library'}
            aria-label={embedded ? 'Stillcut — open full editor' : 'Back to library'}
            onClick={() => finish()}
            disabled={!canEdit || uploading}
          >
            {embedded ? <img src="/stillcut.svg" width="21" height="21" alt="" /> : <ChevronLeft size={17} />}
            <span>{embedded ? 'Stillcut' : 'Library'}</span>
          </button>
          <span className="st-slash" aria-hidden="true" />
          <input
            aria-label="Project name"
            disabled={!canEdit}
            maxLength={100}
            spellCheck={false}
            value={title}
            onChange={e => rename(e.target.value)}
            onBlur={() => rename(plainTitle)}
            onKeyDown={e => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
            style={{ width: clamp(title.length * 0.58 + 1, 6, 28) + 'em' }}
          />
          {!embedded && (
            <IconButton
              className={'st-sync' + (cloud ? ' synced' : '')}
              label={cloud ? 'Cloud settings' : 'Save to cloud'}
              disabled={!canEdit || uploading}
              onClick={showSync}
            >
              {cloud ? <CloudCheck size={17} /> : <Cloud size={17} />}
            </IconButton>
          )}
          {!embedded && (
            <IconButton
              className="danger st-delete"
              label="Delete local project"
              disabled={!canEdit || uploading}
              onClick={() => setRemovePrompt(true)}
            >
              <Trash2 size={16} />
            </IconButton>
          )}
        </div>
        <Options<Mode>
          label="Editor mode"
          disabled={!canEdit}
          value={mode}
          onChange={switchMode}
          options={[
            {
              id: 'static',
              content: (
                <>
                  <ImageSymbol size={15} />
                  Static
                </>
              ),
            },
            {
              id: 'motion',
              content: (
                <>
                  <Film size={15} />
                  Motion
                </>
              ),
            },
          ]}
        />
        <div className="st-actions">
          {!embedded && motion && media.video && (
            <button
              type="button"
              className="st-crop st-clips"
              title="Clips"
              aria-label="Clips"
              disabled={!canEdit}
              onClick={() => {
                preview.current?.pause()
                showClips(true)
              }}
            >
              <Clapperboard size={16} />
              <span>Clips</span>
            </button>
          )}
          <button
            type="button"
            title="Crop"
            className="st-crop"
            disabled={leaving || directBusy}
            aria-pressed={cropping}
            onClick={() => {
              preview.current?.pause()
              exportMenu(false)
              openDrawer(false)
              crop(!cropping)
              focusState(false)
            }}
          >
            <CropIcon size={16} />
            <span>Crop</span>
          </button>
          <i className="separator" />
          {!embedded && !motion && (
            <button
              type="button"
              className="st-crop st-quick"
              aria-label="Quick copy image"
              disabled={!canEdit}
              aria-keyshortcuts="Meta+C Control+C"
              title={mac ? 'Copy image (⌘C)' : 'Copy image (Ctrl+C)'}
              onClick={() => void quickImage('copy')}
            >
              {quick === 'copy' ? (
                <Spinner size={16} />
              ) : quick === 'copied' ? (
                <Check size={16} />
              ) : (
                <Copy size={16} />
              )}
              <span>{quick === 'copied' ? 'Copied' : 'Copy'}</span>
            </button>
          )}
          {!embedded && (
            <button
              type="button"
              className="st-crop st-share"
              aria-label="Share capture"
              title="Share capture"
              disabled={!canEdit || uploading}
              onClick={() => exportFile('share')}
            >
              <Share2 size={16} />
              <span>Share</span>
            </button>
          )}
          <div className="export-split" onPointerDown={e => e.stopPropagation()}>
            <button type="button" disabled={!canEdit} aria-label="Export" onClick={() => exportFile('save')}>
              {quick === 'save' || quick === 'pin' ? <Spinner size={16} /> : <Download size={16} />}
              <span>Export</span>
            </button>
            <button
              type="button"
              disabled={!canEdit}
              aria-label="Export options"
              onClick={() => exportMenu(!menu)}
              aria-expanded={menu}
            >
              <ChevronDown size={16} />
            </button>
            {menu && (
              <div className="st-menu">
                <button
                  type="button"
                  onClick={() => {
                    if (embedded && cfg.webOrigin && cfg.webOrigin !== location.origin) {
                      exportMenu(false)
                      void finish()
                    } else exportFile('share')
                  }}
                  disabled={uploading}
                >
                  <CloudUpload size={16} />
                  {embedded && cfg.webOrigin && cfg.webOrigin !== location.origin
                    ? 'Open dashboard to share'
                    : 'Create share link'}
                </button>
                <button type="button" onClick={() => exportFile('save')}>
                  <Download size={16} />
                  {desktop ? 'Save as…' : 'Download…'}
                </button>
                {!motion && (
                  <button type="button" onClick={() => void quickImage('copy')}>
                    <Copy size={16} />
                    Copy image
                  </button>
                )}
                {!motion && (
                  <button type="button" onClick={() => void quickImage('save')}>
                    <Download size={16} />
                    {desktop ? 'Save PNG' : 'Download PNG'}
                  </button>
                )}
                {!motion && desktop && !embedded && (
                  <button type="button" onClick={() => void quickImage('pin')}>
                    <Pin size={16} />
                    Pin on top
                  </button>
                )}
                {!embedded && (
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    onClick={() => {
                      preview.current?.pause()
                      exportMenu(false)
                      scan(clock.read().time)
                    }}
                  >
                    <QrCode size={16} />
                    Read QR code
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    preview.current?.pause()
                    exportMenu(false)
                    showOriginal(true)
                  }}
                >
                  <Eye size={16} />
                  View original
                </button>
                {!embedded && (
                  <button
                    type="button"
                    className="st-find"
                    onClick={findTool}
                    aria-label="Find a tool"
                    aria-keyshortcuts="Meta+K Control+K /"
                    aria-haspopup="dialog"
                  >
                    <Keyboard size={16} />
                    Find a tool <kbd aria-hidden>{mac ? '⌘K' : 'Ctrl K'}</kbd>
                  </button>
                )}
              </div>
            )}
          </div>
          <button
            className="btn primary"
            disabled={!canEdit || uploading}
            title={
              embedded
                ? 'Open full editor'
                : uploading
                  ? 'Finish or cancel the upload first'
                  : 'Save and close'
            }
            aria-label={embedded ? 'Open editor' : 'Done'}
            onClick={() => finish()}
          >
            {leaving ? (
              <Spinner size={15} />
            ) : embedded ? (
              <>
                <Maximize2 size={14} />
                <span>Open editor</span>
              </>
            ) : (
              'Done'
            )}
          </button>
        </div>
      </header>
      {error && (
        <div className="studio-alert">
          <ErrorText error={error} />
          <button className="link" disabled={!canEdit || uploading} onClick={keepCopy}>
            Save a copy
          </button>
          <button className="link" disabled={!canEdit || uploading} onClick={() => done()}>
            Close without saving
          </button>
        </div>
      )}
      <div className="st-middle" inert={leaving}>
        <div className="st-main">
          <button
            className="st-controls-open"
            aria-label="Inspector"
            disabled={!canEdit}
            onClick={() => {
              panelState(true)
              openDrawer(true)
            }}
          >
            <SlidersHorizontal size={17} />
          </button>
          <div className="st-view" ref={viewport}>
            <div
              className="st-art"
              style={{ width: Math.floor(dim.width * factor), height: Math.floor(dim.height * factor) }}
            >
              <canvas
                ref={canvas}
                aria-label="Project preview"
                style={{
                  cursor:
                    ink.tool === 'select' && !focus
                      ? section === 'transform' ||
                        (section === 'pointer' &&
                          doc.pointer?.enabled &&
                          !doc.pointer.follow &&
                          !doc.pointer.hidden)
                        ? 'move'
                        : 'default'
                      : 'crosshair',
                }}
                onPointerDown={start}
                onPointerMove={e => drag.current?.(e.clientX, e.clientY)}
                onLostPointerCapture={() => (drag.current = null)}
                onPointerUp={() => (drag.current = null)}
                onPointerCancel={() => (drag.current = null)}
              />
              <div className="st-live" aria-hidden="true" ref={layers} />
              {cropping && toolbox && (
                <Crop
                  toolbox={toolbox}
                  initial={doc.crop}
                  width={media.width}
                  height={media.height}
                  onCancel={() => crop(false)}
                  onApply={rect => {
                    edit({ crop: rect })
                    crop(false)
                  }}
                />
              )}
            </div>
          </div>
          {focus && (
            <div className="st-focus">
              <span>Choose a point to zoom in on</span>
              <IconButton label="Cancel focus" onClick={focusZoom}>
                <X size={14} />
              </IconButton>
            </div>
          )}
        </div>
        {drawer && <div aria-hidden="true" className="st-dismiss" onClick={() => openDrawer(false)} />}
        {panel && !cropping && (
          <Inspector
            motion={motion}
            inactive={leaving}
            doc={doc}
            edit={edit}
            section={section}
            setSection={s => {
              showSection(s)
              if (s !== 'draw') setInk(v => ({ ...v, tool: 'select' }))
            }}
            selected={selection}
            select={s => {
              select(s)
              const z = doc.zooms.find(v => v.id === s?.id)
              if (z) seek((z.start + z.end) / 2)
            }}
            remove={remove}
            media={media}
            ink={ink}
            setInk={setInk}
            tool={tool}
            focusZoom={focusZoom}
            focus={focus}
            close={() => openDrawer(false)}
            onZoom={() => addEffect('zooms')}
            onCaption={() => addEffect('captions')}
            auto={auto}
            canAuto={!!work.points?.length}
            currentTime={() => clock.read().time}
            pause={() => preview.current?.pause()}
            onSplit={onSplit}
          />
        )}
      </div>
      <footer ref={setToolbox} className="st-bottom" inert={leaving}>
        {cropping ? null : motion ? (
          <Timeline
            doc={doc}
            edit={edit}
            media={media}
            selection={selection}
            select={select}
            clock={clock}
            toggle={toggle}
            seek={seek}
            stepFrame={stepFrame}
            undo={undo}
            redo={redo}
            back={back}
            forward={forward}
            onSplit={onSplit}
            onCaption={() => addEffect('captions')}
            onZoom={() => addEffect('zooms')}
            selectedTool={ink.tool === 'select'}
            onPointer={() => tool('select')}
          />
        ) : (
          <div className="st-static">
            {!embedded && !media.video ? (
              <PixelTool
                doc={viewDoc}
                media={media}
                size={dim}
                disabled={!canEdit}
                currentTime={() => clock.read().time}
              />
            ) : (
              <div className="static-info">
                {dim.width} × {dim.height}
              </div>
            )}
            <Tools value={ink.tool} choose={tool} />
            <div className="st-history">
              {desktop && !embedded && !media.video && (
                <ReadText
                  disabled={!canEdit}
                  doc={doc}
                  media={media}
                  currentTime={() => clock.read().time}
                  render={signal =>
                    exportMedia(media, doc, {
                      format: 'png',
                      resolution: 'original',
                      time: clock.read().time,
                      signal,
                    })
                  }
                  apply={masks => {
                    edit({ annotations: [...doc.annotations, ...masks] })
                    deselect()
                    toast(masks.length === 1 ? 'One mask added' : masks.length + ' masks added')
                  }}
                />
              )}
              <IconButton label="Undo" onClick={undo} disabled={!back}>
                <Undo2 size={17} />
              </IconButton>
              <IconButton label="Redo" onClick={redo} disabled={!forward}>
                <Redo2 size={17} />
              </IconButton>
              <i className="separator" />
              <IconButton
                label="Toggle inspector"
                onClick={() => {
                  if (window.innerWidth <= 800) openDrawer(!drawer)
                  else panelState(!panel)
                }}
              >
                <PanelRight size={17} />
              </IconButton>
            </div>
          </div>
        )}
      </footer>
      {value && (
        <Dialog title="Add text" onClose={() => setValue(undefined)}>
          <form
            onSubmit={e => {
              e.preventDefault()
              if (!value.text.trim()) return
              const a: Annotation = {
                ...value.pos,
                id: id(),
                type: 'text',
                text: value.text,
                color: ink.color,
                size: ink.size,
              }
              edit({ annotations: [...doc.annotations, a] })
              setValue(undefined)
              select({ kind: 'annotations', id: a.id }, false)
            }}
          >
            <input
              className="textbox"
              autoFocus
              aria-label="Text"
              placeholder="Type a note"
              value={value.text}
              maxLength={240}
              onChange={e => setValue({ ...value, text: e.target.value })}
            />
            <div className="dialog-actions">
              <button className="btn primary" disabled={!value.text.trim()}>
                Add text
              </button>
            </div>
          </form>
        </Dialog>
      )}
      {removePrompt && (
        <Confirm
          title="Delete local project?"
          body="This removes the original and your edits from this device. Existing share links will stay active."
          label="Delete project"
          onClose={() => setRemovePrompt(false)}
          onConfirm={async () => {
            active.current = false
            await lastSave.current.catch(() => {})
            try {
              await destroy()
            } catch (e) {
              active.current = true
              throw e
            }
          }}
        />
      )}
      <Suspense
        fallback={
          <div className="screen-load">
            <Spinner />
          </div>
        }
      >
        {finder && (
          <FindTool
            commands={editorCommands()}
            close={() => {
              showFinder(false)
              wrapper.current?.focus({ preventScroll: true })
            }}
          />
        )}
        {cloudSheet && (
          <CloudSave
            work={work}
            error={cloudSheet.error}
            conflict={cloudSheet.conflict}
            close={() => openCloudSheet(undefined)}
            settings={() => settings?.()}
            prepare={preparePrivate}
            remember={remember}
            complete={(info, failed) => {
              toast(info, failed)
              openCloudSheet(undefined)
              if (cloudSheet.finishing) done()
            }}
            leaveLocal={cloudSheet.finishing ? () => done() : undefined}
          />
        )}
        {clips && (
          <Clips
            doc={doc}
            time={clock.read().time}
            mode={mode}
            title={plainTitle}
            preview={() => canvas.current}
            close={() => showClips(false)}
            seek={seek}
            apply={next => {
              edit(next)
              choose(null)
              focusState(false)
              showClips(false)
              seek(0)
            }}
            saveClip={async (next, name) => {
              const data = await preparePrivate()
              let thumb = ''
              try {
                // Render the kept frames and masks. A thumbnail of the
                // playhead or the unedited source can reveal discarded content.
                const signal = AbortSignal.timeout(6000)
                const still = await exportMedia(media, next, {
                  format: 'jpeg',
                  resolution: 720,
                  time: 0,
                  quality: 0.85,
                  signal,
                })
                const image = await loadMedia(still, false, signal)
                try {
                  thumb = makeThumb(image.element)
                } finally {
                  image.dispose()
                }
              } catch {
                /* Keep the clip usable even if preview decoding fails. */
              }
              await saveCopy(
                { ...data, clip: true, doc: next, mode: 'motion', seconds: duration(next), thumb, cursor: 0 },
                name,
              )
            }}
            transcript={transcript}
            transcriptionProvider={speech}
            provider={ai}
            transcribe={
              cloud && speech
                ? async signal => {
                    const cues = await transcribe(cloud, signal)
                    signal.throwIfAborted()
                    const data = await preparePrivate()
                    signal.throwIfAborted()
                    await remember({ ...data, transcript: cues, updated: Date.now() / 1000 })
                    return cues
                  }
                : undefined
            }
            plan={
              ai ? (cues, instruction, signal) => propose(cues, instruction, signal, connected) : undefined
            }
            connect={(target?: 'edit' | 'transcribe') => {
              showClips(false)
              if (target !== 'edit' && speech && !cloud) showSync()
              else settings?.()
            }}
          />
        )}
      </Suspense>
      {scanTime !== undefined && (
        <Suspense
          fallback={
            <Dialog title="Read QR code" onClose={() => scan(undefined)}>
              <Spinner />
            </Dialog>
          }
        >
          <Scan media={media} doc={doc} time={scanTime} close={() => scan(undefined)} />
        </Suspense>
      )}
      {intent && (
        <Export
          doc={doc}
          media={media}
          mode={mode}
          time={clock.read().time}
          title={plainTitle}
          original={work.source}
          active={intent}
          uploading={uploading}
          close={() => exportDialog(undefined)}
          share={(source, name, video) =>
            share(
              source,
              name,
              video,
              video ? guideSeed(doc, transcript, work.importDetails?.chapters) : undefined,
            )
          }
        />
      )}
      {original && (
        <Dialog title="Original capture" className="st-original" onClose={() => showOriginal(false)}>
          {media.video ? (
            <video
              aria-label="Original recording"
              controls
              playsInline
              src={media.element.currentSrc || media.element.src}
              onLoadedMetadata={e =>
                (e.currentTarget.currentTime = locate(doc, clock.read().time).sourceTime)
              }
            />
          ) : (
            <img src={media.element.currentSrc || media.element.src} alt={plainTitle} />
          )}
          <p className="sub">
            {media.width} × {media.height}
            {media.video ? ' · ' + fmtTime(media.duration) : ''}
            {typeof work.source === 'string' ? '' : ' · ' + fmtBytes(work.source.size)}
          </p>
          {work.importDetails && (
            <details className="import-notes">
              <summary>Import details</summary>
              <b>{work.importDetails.fileName}</b>
              <p>{work.importDetails.description}</p>
              {work.importDetails.chapters?.map((c, i) => (
                <div key={i}>
                  {fmtTime(c.time)} · {c.title}
                </div>
              ))}
              {work.importDetails.transcript && <p>{work.importDetails.transcript}</p>}
            </details>
          )}
          <div className="dialog-actions">
            <span className="sub">The original includes hidden areas.</span>
            <button
              className="btn"
              onClick={() => save(work.source, plainTitle).catch(err => toast(message(err), true))}
            >
              <Download size={15} />
              Save original
            </button>
          </div>
        </Dialog>
      )}
    </div>
  )
}
