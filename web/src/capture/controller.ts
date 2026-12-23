import { useCallback, useEffect, useRef, useState } from 'react'
import { titleFor } from '../platform'
import { normalizeEffects } from './effects'
import { qualities, rateLimits, savedFrameRate } from './recording'
import {
  cameraScope,
  cameraIdle,
  capabilities,
  checkEncoder,
  discardFrame,
  imageSrc,
  recordDesktop,
  resetWindow,
  takeStill,
} from './native'
import { cancelled, describeError, freeze, openWebSource, recordWeb, Session, supportsDisplay } from './web'
import type { WebSource } from './web'
import type {
  CaptureOptions,
  CaptureResult,
  Mode,
  NativeCaps,
  RecorderProps,
  Region,
  Source,
  VideoControls,
} from './types'

interface Running {
  lifetime: Session
  options: CaptureOptions
  sourceId: string
  native: boolean
  started: boolean
  stopping: boolean
  pendingPause?: Promise<void>
  overlayInterrupted?: string
  stopOnStart?: boolean
  cancelOnStart?: boolean
  overlay?: boolean
  web?: WebSource
  control?: VideoControls
}

type Phase = 'idle' | 'requesting' | 'countdown' | 'region' | 'starting' | 'cancelling' | 'live' | 'finishing'
type Pane = 'main' | 'sources' | 'windows' | 'options' | 'effects' | 'encoder'
const mobile =
  /iPhone|iPad|Android|Mobile/i.test(navigator.userAgent) ||
  (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1)
const prefsKey = 'stillcut.capture.v1'
function initialOptions(props: RecorderProps): CaptureOptions {
  let saved: Partial<CaptureOptions> = {}
  try {
    saved = JSON.parse(localStorage.getItem(prefsKey) || '{}') || {}
  } catch {
    /* Ignore incompatible preferences. */
  }
  const mode = props.initial === 'image' ? 'image' : 'video'
  const cameraOnly = !props.desktop && !supportsDisplay()
  const source = props.initial === 'camera' || cameraOnly ? 'camera' : mode === 'image' ? 'area' : 'display'
  return {
    mode,
    source,
    mic: false,
    systemAudio: false,
    bubble: false,
    autoZoom: false,
    effects: normalizeEffects(saved.effects),
    micId: '',
    cameraId: '',
    facing: mobile && mode === 'image' ? 'environment' : 'user',
    height: [720, 1080, 1440, 2160].includes(saved.height ?? 0) ? saved.height! : 1080,
    fps: savedFrameRate(saved.fps),
    quality: saved.quality && Object.hasOwn(qualities, saved.quality) ? saved.quality : 'high',
    cursor: saved.cursor !== false,
    result: saved.result === 'copy' || saved.result === 'save' ? saved.result : 'edit',
    crosshair: saved.crosshair !== false,
    dimensions: saved.dimensions !== false,
    delay: [0, 3, 5, 10].includes(saved.delay ?? -1) ? saved.delay! : 0,
  }
}

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const id = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    function cancel() {
      clearTimeout(id)
      reject(cancelled())
    }
    signal.addEventListener('abort', cancel, { once: true })
  })
}

export function useRecorder(props: RecorderProps) {
  const [options, setOptions] = useState(() => initialOptions(props))
  const [caps, setCaps] = useState<NativeCaps>()
  const [chosen, setChosen] = useState<{ display?: Source; window?: Source }>({})
  const [pane, setPane] = useState<Pane>('main')
  const [phase, setPhase] = useState<Phase>('idle')
  const [warning, setWarning] = useState('')
  const [error, setError] = useState('')
  const [still, setStill] = useState('')
  const [preview, setPreview] = useState<{ stream: WebSource; scope: Session }>()
  const [waiting, setWaiting] = useState(false)
  const [countdown, setCountdown] = useState(0)
  const [paused, setPaused] = useState(false)
  const [pausing, setPausing] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [discarding, setDiscarding] = useState(false)
  const previousSources = useRef<{ image: CaptureOptions['source']; video: CaptureOptions['source'] }>({
    image: 'area',
    video: 'display',
  })
  const run = useRef<Running | null>(null)
  const warm = useRef<Session | null>(null)
  const clock = useRef({ started: 0, paused: 0, pausedMs: 0 })
  const trigger = useRef<number | null>(null)
  const busy = phase !== 'idle'
  const latest = useRef(props)
  latest.current = props
  const screenSource = options.source === 'window' ? chosen.window : chosen.display
  const native = props.desktop && options.source !== 'camera'
  const nativeBar = native && caps?.recordingBar
  const cameraOnly = !props.desktop && !supportsDisplay()
  function changePhase(next: Phase) {
    setPhase(next)
    latest.current.onBusy(next !== 'idle')
  }

  useEffect(() => {
    let mounted = true
    if (props.desktop)
      void capabilities()
        .then(c => {
          if (mounted) setCaps(c)
        })
        .catch(e => {
          if (mounted) setError(describeError(e))
        })
    return () => {
      mounted = false
      warm.current?.release()
      const current = run.current
      run.current = null
      if (current) {
        current.lifetime.release()
        if (current.overlay) void resetWindow().catch(() => {})
        if (current.control && !current.stopping) void current.control.stop().catch(() => {})
      }
    }
  }, [props.desktop])

  useEffect(() => {
    // Keep visual defaults, never persist microphone, camera, pointer or
    // click permissions. A new recorder always starts with tracking off.
    const { cursor, fps, quality, height, delay, result, crosshair, dimensions, effects } = options
    try {
      localStorage.setItem(
        prefsKey,
        JSON.stringify({ cursor, fps, quality, height, delay, result, crosshair, dimensions, effects }),
      )
    } catch {
      /* The choices still apply to this capture. */
    }
  }, [
    options.cursor,
    options.fps,
    options.quality,
    options.height,
    options.delay,
    options.result,
    options.crosshair,
    options.dimensions,
    options.effects,
  ])

  function dropPreview() {
    warm.current?.release()
    warm.current = null
    setWaiting(false)
    setPreview(undefined)
    return cameraIdle()
  }

  function update(patch: Partial<CaptureOptions>) {
    if (
      Object.keys(patch).some(k =>
        ['source', 'mode', 'cursor', 'height', 'fps', 'systemAudio', 'facing', 'cameraId'].includes(k),
      )
    )
      dropPreview()
    setOptions(prev => ({
      ...prev,
      ...patch,
      ...(props.desktop && patch.source && (patch.source === 'camera') !== (prev.source === 'camera')
        ? { micId: '' }
        : {}),
      ...(props.desktop && (patch.bubble === false || patch.mode === 'image' || patch.source === 'camera')
        ? { bubble: false, overlayCameraId: '' }
        : {}),
    }))
    setWarning('')
    setError('')
  }

  async function enablePreview() {
    if (warm.current) {
      dropPreview()
      return
    }
    if (native) {
      setPane('sources')
      return
    }
    setError('')
    const scope = new Session()
    warm.current = scope
    setWaiting(true)
    try {
      if (props.desktop) await cameraScope(scope.signal)
      const stream = await openWebSource(scope, options)
      scope.signal.throwIfAborted()
      stream.track.addEventListener(
        'ended',
        () => {
          if (warm.current === scope) dropPreview()
        },
        { once: true, signal: scope.signal },
      )
      setPreview({ stream, scope })
      setWaiting(false)
    } catch (e) {
      if (scope !== warm.current) return
      setError(describeError(e))
      dropPreview()
    }
  }

  function select(src: Source) {
    setChosen(prev => ({ ...prev, [src.kind]: src }))
    update({
      source: src.kind === 'display' && pane !== 'windows' && options.source === 'area' ? 'area' : src.kind,
    })
    setPane('main')
  }

  function alive(task: Running) {
    return task === run.current && !task.lifetime.signal.aborted
  }
  function ensure(task: Running) {
    if (!alive(task)) throw cancelled()
  }

  function finish(task: Running, result?: CaptureResult, reason?: string) {
    if (!alive(task)) return
    run.current = null
    task.lifetime.release()
    // Native camera access is armed for one take, including cancellation,
    // failed startup and discard. It is never a saved preference.
    if (task.native && task.options.bubble) {
      setOptions(prev => ({ ...prev, bubble: false, overlayCameraId: '' }))
    }
    setStill('')
    setDiscarding(false)
    setWarning('')
    setElapsed(0)
    setPaused(false)
    setPausing(false)
    setError(reason || '')
    const done = () => {
      changePhase('idle')
      if (result) {
        if (
          result.kind === 'image' &&
          !result.action &&
          !latest.current.autoUpload &&
          task.options.result !== 'edit'
        ) {
          result = { ...result, action: task.options.result }
        }
        latest.current.onCapture({
          ...result,
          sourceKind: task.options.source,
          effects: result.kind === 'video' ? task.options.effects : undefined,
        })
      }
    }
    if (props.desktop && !task.native) void cameraIdle().then(done)
    else done()
  }

  function abort(task: Running, error?: unknown) {
    if (!alive(task)) return
    if (task.overlay) void resetWindow().catch(() => {})
    finish(task, undefined, error ? describeError(error) : '')
  }

  async function stop(discard = false, notice?: string) {
    const task = run.current
    if (!task || task.stopping) return
    if (!task.control) {
      if (task.native && task.started) task.stopOnStart = true
      else abort(task)
      return
    }
    task.stopping = true
    setDiscarding(false)
    changePhase('finishing')
    try {
      await task.pendingPause?.catch(() => {})
      const result = await task.control.stop(discard)
      if (!result || discard) {
        finish(task)
        return
      }
      const interrupted = notice || result.interrupted || task.overlayInterrupted
      finish(task, {
        kind: 'video',
        title: titleFor(true),
        ...result,
        points: task.options.autoZoom ? result.points : undefined,
        clicks: task.options.trackClicks ? result.points : undefined,
        ...(interrupted ? { action: 'edit' as const, interrupted } : {}),
      })
    } catch (error) {
      abort(task, error)
    }
  }

  async function pause() {
    const task = run.current
    if (!task?.control?.pause || task.pendingPause || task.stopping) return
    setPausing(true)
    try {
      const pressedAt = performance.now()
      task.pendingPause = task.control.pause(!paused)
      await task.pendingPause
      if (!alive(task)) return
      const c = clock.current
      if (paused) {
        c.pausedMs += performance.now() - c.paused
        c.paused = 0
      } else c.paused = pressedAt
      setPaused(!paused)
    } catch (error) {
      if (task.native && task.options.bubble) {
        task.overlayInterrupted =
          'The camera recording was interrupted. Review the saved video before sharing.'
      }
      setWarning(describeError(error))
    } finally {
      task.pendingPause = undefined
      setPausing(false)
    }
  }

  // A low-frequency UI clock, independent from device capture and playback.
  const tick = useCallback(() => {
    if (!run.current?.control) return
    const c = clock.current
    const elapsed = Math.max(0, ((c.paused || performance.now()) - c.started - c.pausedMs) / 1000)
    setElapsed(Math.floor(elapsed))
    if (elapsed >= latest.current.maxSeconds) void stop(false, 'Recording reached the duration limit.')
  }, [])
  useEffect(() => {
    if (phase !== 'live') return
    tick()
    const id = setInterval(tick, 250)
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    if (!props.desktop) window.addEventListener('beforeunload', guard)
    return () => {
      clearInterval(id)
      window.removeEventListener('beforeunload', guard)
    }
  }, [phase, tick, props.desktop])

  async function wait(task: Running) {
    for (let i = task.options.delay; i > 0; i--) {
      setCountdown(i)
      changePhase('countdown')
      await delay(1000, task.lifetime.signal)
      ensure(task)
    }
  }

  async function record(task: Running, region: Region | null) {
    ensure(task)
    setStill('')
    if (task.native && task.overlay && task.options.delay > 0) {
      await resetWindow()
      task.overlay = false
      ensure(task)
    }
    await wait(task)
    ensure(task)
    changePhase('starting')
    task.started = true
    const { maxBytes, maxSeconds } = latest.current
    const control = task.native
      ? await recordDesktop(task.sourceId, task.options, region, maxBytes, maxSeconds, !!caps?.supportsPause)
      : await recordWeb(
          task.lifetime,
          task.web!,
          task.options,
          region,
          maxBytes,
          reason => {
            if (alive(task)) void stop(false, reason)
          },
          message => {
            if (alive(task)) setWarning(message)
          },
        )
    if (!alive(task)) {
      void control.stop(true).catch(() => {})
      return
    }
    task.control = control
    task.overlay = false
    if (task.cancelOnStart) {
      await stop(true)
      return
    }
    clock.current = { started: performance.now(), paused: 0, pausedMs: 0 }
    changePhase('live')
    if (task.stopOnStart) void stop()
  }

  async function prepare(task: Running) {
    const { mode, source } = task.options
    const area = source === 'area'
    if (task.native) {
      await cameraIdle()
      ensure(task)
      if (mode === 'video') {
        const platform = (caps ?? (await capabilities())).platform
        ensure(task)
        if (platform === 'windows' || platform === 'linux') {
          const status = await checkEncoder()
          ensure(task)
          if (!status.ready) {
            finish(task)
            setPane('encoder')
            return
          }
        }
      }
    }
    if (!task.native) {
      if (props.desktop && !task.web) await cameraScope(task.lifetime.signal)
      task.web ??= await openWebSource(task.lifetime, task.options)
      ensure(task)
      task.web.track.addEventListener(
        'ended',
        () => {
          if (!alive(task)) return
          if (task.started) void stop(false, source === 'camera' ? 'Camera disconnected.' : undefined)
          else abort(task)
        },
        { once: true, signal: task.lifetime.signal },
      )
    }
    if (!area && mode === 'video') {
      await record(task, null)
      return
    }
    if (mode === 'image') await wait(task)
    ensure(task)
    changePhase('requesting')
    if (task.native) {
      const path = await takeStill(task.sourceId, area, mode === 'video')
      if (!alive(task)) {
        await discardFrame(path)
        if (area) await resetWindow()
        return
      }
      if (!area) {
        finish(task, { source: path, kind: 'image', title: titleFor(false) })
        return
      }
      task.overlay = true
      task.lifetime.add(() => {
        void discardFrame(path)
      })
      setStill(imageSrc(path))
    } else {
      const blob = await freeze(task.web!.player)
      ensure(task)
      if (!area) {
        finish(task, { source: blob, kind: 'image', title: titleFor(false) })
        return
      }
      if (mode === 'image') {
        // A still selection no longer needs authority over the source.
        // Track.stop() called locally does not fire the ended event.
        task.web!.input.getTracks().forEach(track => track.stop())
      }
      const url = URL.createObjectURL(blob)
      task.lifetime.add(() => URL.revokeObjectURL(url))
      setStill(url)
    }
    changePhase('region')
  }

  function begin(next = options) {
    if (run.current) return
    const isNative = props.desktop && next.source !== 'camera'
    const overlay = isNative && next.mode === 'video' && next.bubble
    if (overlay && (!caps?.supportsCameraOverlay || !next.overlayCameraId)) {
      setPane('options')
      return
    }
    const selected = next.source === 'window' ? chosen.window : chosen.display
    if (isNative && next.source === 'window' && !selected) {
      setPane('sources')
      return
    }
    setPane('main')
    setError('')
    setWarning('')
    let web: WebSource | undefined
    const session = new Session()
    if (
      !isNative &&
      preview &&
      warm.current === preview.scope &&
      next.mode === options.mode &&
      next.source === options.source
    ) {
      web = preview.stream
      const previous = preview.scope
      session.add(previous.release)
      warm.current = null
      setPreview(undefined)
    } else dropPreview()
    const sanitized = {
      ...next,
      mic: next.mode === 'video' && (!isNative || !!caps?.supportsMic) && next.mic,
      systemAudio: next.source !== 'camera' && (!isNative || !!caps?.supportsSystemAudio) && next.systemAudio,
      autoZoom:
        !!caps?.supportsAutoZoom && (next.source === 'display' || next.source === 'area') && next.autoZoom,
      trackCursor:
        !!caps?.supportsCursorPath &&
        (next.source === 'display' || next.source === 'area') &&
        !!next.trackCursor,
      trackClicks:
        !!caps?.supportsClickPoints &&
        (next.source === 'display' || next.source === 'area') &&
        !!next.trackClicks,
      bubble: overlay || (!isNative && next.source !== 'camera' && next.bubble),
      overlayCameraId: overlay ? next.overlayCameraId : undefined,
    }
    const task: Running = {
      lifetime: session,
      options: {
        ...sanitized,
        effects: next.effects && {
          ...next.effects,
          volume: sanitized.mic || sanitized.systemAudio ? next.effects.volume : 100,
        },
      },
      native: isNative,
      sourceId: selected?.id || 'primary',
      started: false,
      stopping: false,
      web,
    }
    run.current = task
    changePhase('requesting')
    void prepare(task).catch(error => abort(task, error))
  }

  async function acceptRegion(region: Region, blob?: Blob | Promise<Blob>, action?: CaptureResult['action']) {
    const task = run.current
    if (!task || task.options.source !== 'area') return
    try {
      if (task.options.mode === 'video') {
        await record(task, region)
        return
      }
      if (!blob) throw new Error('Try selecting the region again.')
      if (task.overlay) {
        // Go directly from the selection to the destination window. Bouncing
        // through the launcher also overwrote the user's saved window position.
        const edit =
          action === 'edit' || (!action && !latest.current.autoUpload && task.options.result === 'edit')
        await resetWindow(edit ? 'editor' : 'launcher')
        task.overlay = false
      }
      ensure(task)
      finish(task, { source: blob, kind: 'image', title: titleFor(false), action })
    } catch (error) {
      abort(task, error)
    }
  }

  function cancel(error?: string) {
    const task = run.current
    if (!task || task.control || task.stopping) return
    if (task.native && task.started) {
      // A native start call cannot be interrupted. Keep the launcher locked
      // until the native session can be stopped and its output discarded.
      task.cancelOnStart = true
      changePhase('cancelling')
      return
    }
    // A microphone or camera permission prompt may still be open. Release
    // the screen immediately and let Session stop any late device stream.
    abort(task, error)
  }

  function switchMode(mode: Mode) {
    if (mode === options.mode) return
    previousSources.current[options.mode] = options.source
    update({ mode, source: cameraOnly ? 'camera' : previousSources.current[mode] })
  }

  useEffect(() => {
    if (!props.trigger || trigger.current === props.trigger.nonce) return
    trigger.current = props.trigger.nonce
    const { action } = props.trigger
    if (action === 'stop') {
      if (run.current) void stop()
      else dropPreview()
      return
    }
    if (run.current) {
      if (action === 'record' && run.current.started) void stop()
      return
    }
    const next: CaptureOptions =
      action === 'screenshot'
        ? { ...options, mode: 'image', source: 'area', delay: 0 }
        : {
            ...options,
            mode: 'video',
            source: options.mode === 'video' && options.source !== 'camera' ? options.source : 'display',
          }
    // A tray or system shortcut can start screen capture while the
    // launcher is hidden. It must never turn on a camera.
    next.bubble = false
    next.overlayCameraId = ''
    update(next)
    begin(next)
  }, [props.trigger])

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (phase === 'region' || e.defaultPrevented) return
      if (e.key === 'Escape') {
        if (e.target instanceof HTMLInputElement && e.target.type === 'search' && e.target.value) return
        if (!busy && pane === 'main' && !error && !warm.current) return
        e.preventDefault()
        e.stopPropagation()
        if (phase === 'live') {
          setDiscarding(v => !v)
          return
        }
        if (busy) {
          cancel()
          return
        }
        if (error) setError('')
        else if (pane !== 'main') setPane('main')
        else dropPreview()
      }
      if (phase === 'live' && e.code === 'Space' && !(e.target instanceof HTMLButtonElement) && !e.repeat) {
        e.preventDefault()
        void pause()
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })
  return {
    options,
    update,
    switchMode,
    begin,
    stop,
    cancel,
    pause,
    select,
    phase,
    pane,
    setPane,
    preview: preview?.stream,
    enablePreview,
    dropPreview,
    waiting,
    caps,
    cameraOnly,
    native,
    nativeBar,
    screenSource,
    rates: rateLimits(native, options.height, caps, screenSource, options.source === 'area', options.bubble),
    still,
    acceptRegion,
    busy,
    warning,
    error,
    setError,
    countdown,
    elapsed,
    paused,
    pausing,
    discarding,
    setDiscarding,
    control: run.current?.control,
  }
}
export type RecorderState = ReturnType<typeof useRecorder>
