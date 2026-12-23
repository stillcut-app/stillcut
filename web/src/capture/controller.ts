import { useCallback, useEffect, useRef, useState } from 'react'
import { mac, titleFor } from '../platform'
import { isReplaying, useReplaySetup } from './replay'
import { normalizeEffects } from './effects'
import { qualities, rateLimits, savedFrameRate } from './recording'
import {
  cameraScope,
  cameraIdle,
  cancelRecordingStart,
  capabilities,
  checkEncoder,
  discardFrame,
  imageSrc,
  macPicker,
  recordDesktop,
  resetWindow,
  revealFrame,
  takeStill,
  watchRecordingCountdown,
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
  caps?: NativeCaps
  pauseOnStart?: boolean
  pickerCountdown?: boolean
  cancelRequested?: boolean
  overlayInterrupted?: string
  stopOnStart?: boolean
  cancelOnStart?: boolean
  acquiringStill?: boolean
  cancelled?: boolean
  framePath?: string
  restoring?: Promise<void>
  overlay?: boolean
  web?: WebSource
  control?: VideoControls
}

type Phase = 'idle' | 'requesting' | 'countdown' | 'region' | 'starting' | 'cancelling' | 'live' | 'finishing'
type Pane = 'main' | 'sources' | 'windows' | 'options' | 'effects' | 'encoder' | 'replayOptions'
const mobile =
  /iPhone|iPad|Android|Mobile/i.test(navigator.userAgent) ||
  (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1)
const prefsKey = 'stillcut.capture.v1'
// A recorder can be unmounted while the system picker owns a native request.
// Never apply its delayed layout change to a later capture.
let captureSequence = 0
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
    magnifier: saved.magnifier !== false,
    quickCopy: saved.quickCopy === true,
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
  const [replayView, setReplayView] = useState(() => props.desktop && isReplaying())
  const replay = useReplaySetup(props.desktop)
  const [pane, setPane] = useState<Pane>('main')
  const [phase, setPhase] = useState<Phase>('idle')
  const [warning, setWarning] = useState('')
  const [{ error, failedCapture, failedScoped }, setProblem] = useState<{
    error: string
    failedCapture?: Mode
    failedScoped?: boolean
  }>({
    error: '',
  })
  function setError(error: string, failedCapture?: Mode, scoped = false) {
    setProblem({ error, failedCapture: error ? failedCapture : undefined, failedScoped: !!error && scoped })
  }
  const [still, setStill] = useState('')
  const [preview, setPreview] = useState<{ stream: WebSource; scope: Session }>()
  const [waiting, setWaiting] = useState(false)
  const [countdown, setCountdown] = useState(0)
  const [pickerSeconds, setPickerSeconds] = useState(0)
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
  const releasedAt = useRef(-Infinity)
  const busy = phase !== 'idle'
  const latest = useRef(props)
  latest.current = props
  const screenSource = !replayView && options.source === 'window' ? chosen.window : chosen.display
  const native = props.desktop && (replayView || options.source !== 'camera')
  const nativeBar = native && caps?.recordingBar
  const macDesktop = props.desktop && (caps ? caps.platform === 'macos' : mac)
  const displaysOnly = replayView || (options.mode === 'video' && caps?.supportsWindowRecording === false)
  const chooseDisplay =
    native && options.source !== 'window' && !chosen.display && !!caps?.requiresDisplaySelection
  const windowHint = replayView
    ? 'Instant replay records one display.'
    : 'Use the web app to record a single window on Wayland.'
  const cameraOnly = !props.desktop && !supportsDisplay()
  function changePhase(next: Phase) {
    setPhase(next)
    latest.current.onBusy(next !== 'idle')
  }

  function cancelStart(task: Running) {
    task.cancelOnStart = true
    changePhase('cancelling')
    if (task.pickerCountdown && !task.cancelRequested) {
      task.cancelRequested = true
      // Keep discard-on-confirmation armed too. The writer may already have
      // started by the time the cancellation crosses the native boundary.
      void cancelRecordingStart().catch(() => {})
    }
  }

  useEffect(() => {
    if (!macDesktop) return
    return watchRecordingCountdown(seconds => {
      const task = run.current
      if (!task?.native || !task.started || task.control || task.cancelled || task.options.mode !== 'video')
        return
      // This is a preparatory cue only. Only a successful start_recording
      // reply may switch on the live timer and expose recording controls.
      task.pickerCountdown = seconds > 0
      setPickerSeconds(seconds)
      if (seconds && (task.stopOnStart || task.cancelOnStart)) cancelStart(task)
    })
  }, [macDesktop])

  useEffect(() => {
    let mounted = true
    if (props.desktop)
      void capabilities()
        .then(c => {
          if (mounted) setCaps(c)
        })
        .catch(e => {
          if (mounted && !run.current) setError(describeError(e))
        })
    return () => {
      mounted = false
      warm.current?.release()
      const current = run.current
      run.current = null
      if (current) {
        current.lifetime.release()
        if (current.overlay && !current.restoring) void resetWindow().catch(() => {})
        if (current.control && !current.stopping) void current.control.stop().catch(() => {})
      }
    }
  }, [props.desktop])

  useEffect(() => {
    // Keep visual defaults, never persist microphone, camera, pointer or
    // click permissions. A new recorder always starts with tracking off.
    const {
      cursor,
      fps,
      quality,
      height,
      delay,
      result,
      crosshair,
      dimensions,
      effects,
      magnifier,
      quickCopy,
    } = options
    try {
      localStorage.setItem(
        prefsKey,
        JSON.stringify({
          cursor,
          fps,
          quality,
          height,
          delay,
          result,
          crosshair,
          dimensions,
          effects,
          magnifier,
          quickCopy,
        }),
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
    options.magnifier,
    options.quickCopy,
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

  function sourceFor(kind: Source['kind']) {
    return kind === 'display' && pane !== 'windows' && options.source === 'area' ? 'area' : kind
  }

  // Never write a picker token into the persistent choice. A recording keeps
  // its scoped filter from area selection to Stop, then all shortcuts and
  // Instant replay return to the last concrete source.
  const canPickOnce =
    macDesktop && !replayView && options.source !== 'camera' && (!options.bubble || !!options.overlayCameraId)
  function pickOnce(kind: Source['kind']) {
    if (run.current || !canPickOnce || (kind === 'window' && displaysOnly)) return
    const source = sourceFor(kind)
    update({ source })
    begin({ ...options, source }, macPicker(kind))
  }
  function select(src: Source) {
    if (run.current || src.id.startsWith('picker:')) return
    if (src.kind === 'window' && displaysOnly) {
      setError(windowHint)
      return
    }
    setChosen(prev => ({ ...prev, [src.kind]: src }))
    if (replayView) {
      setPane('main')
      return
    }
    const source = sourceFor(src.kind)
    update({ source })
    setPane('main')
  }

  function alive(task: Running) {
    return task === run.current && !task.lifetime.signal.aborted
  }
  function ensure(task: Running) {
    if (!alive(task) || task.cancelled) throw cancelled()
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
    setPickerSeconds(0)
    setError(
      reason || '',
      task.native && !task.control && !task.options.bubble ? task.options.mode : undefined,
      task.sourceId.startsWith('picker:'),
    )
    const done = () => {
      releasedAt.current = performance.now()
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

  function restore(task: Running, mode: 'editor' | 'launcher' = 'launcher') {
    return (task.restoring ??= resetWindow(mode)
      .then(() => {
        task.overlay = false
      })
      .finally(() => {
        task.restoring = undefined
      }))
  }

  function abort(task: Running, error?: unknown) {
    if (!alive(task) || task.cancelled) return
    // macOS and Wayland own their pickers. A client-side abort cannot
    // dismiss them. Keep this slot until the pending command settles, then
    // discard any returned pixels without opening an editor or uploading.
    if (task.acquiringStill) {
      task.cancelOnStart = true
      changePhase('cancelling')
      return
    }
    task.cancelled = true
    const reason = error && !task.cancelOnStart ? describeError(error) : ''
    if (!task.overlay) return finish(task, undefined, reason)
    changePhase('cancelling')
    void restore(task).then(
      () => finish(task, undefined, reason),
      e => finish(task, undefined, reason || describeError(e)),
    )
  }

  async function stop(discard = false, notice?: string) {
    const task = run.current
    if (!task || task.stopping) return
    if (!task.control) {
      if (task.native && task.pickerCountdown) cancelStart(task)
      else if (task.native && task.started) task.stopOnStart = true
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
    if (task?.native && task.started && !task.control && !task.cancelOnStart && !task.stopOnStart) {
      task.pauseOnStart = true
      return
    }
    if (!task?.control?.pause || task.pendingPause || task.stopping) return
    setPausing(true)
    try {
      const pressedAt = performance.now()
      const wasPaused = !!clock.current.paused
      task.pendingPause = task.control.pause(!wasPaused)
      await task.pendingPause
      if (!alive(task)) return
      const c = clock.current
      if (wasPaused) {
        c.pausedMs += performance.now() - c.paused
        c.paused = 0
      } else c.paused = pressedAt
      setPaused(!wasPaused)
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
    // macOS starts its single countdown after consent. Waiting here too
    // would count down twice and put the first one before the picker.
    const nativeDelay = task.caps?.platform === 'macos'
    if (!nativeDelay && task.native && task.overlay && task.options.delay > 0) {
      await restore(task)
      ensure(task)
    }
    if (!nativeDelay) await wait(task)
    ensure(task)
    changePhase('starting')
    task.started = true
    const { maxBytes, maxSeconds } = latest.current
    const control = task.native
      ? await recordDesktop(task.sourceId, task.options, region, maxBytes, maxSeconds, task.caps!)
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
    setPickerSeconds(0)
    task.overlay = false
    if (task.cancelOnStart) {
      await stop(true)
      return
    }
    clock.current = { started: performance.now(), paused: 0, pausedMs: 0 }
    changePhase('live')
    if (task.stopOnStart) void stop()
    else if (task.pauseOnStart) void pause()
  }

  async function prepare(task: Running) {
    const { mode, source } = task.options
    const area = source === 'area'
    if (task.native) {
      await cameraIdle()
      ensure(task)
    }
    // On Mac, the initial capabilities query can wait on video refresh-rate
    // metadata. A still uses neither that rate nor the Wayland display guard.
    const macStill = mode === 'image' && (caps ? caps.platform === 'macos' : mac)
    if (task.native && !macStill) {
      // Shortcuts can arrive before the first capabilities query resolves.
      // Never substitute a different display, or start a recorder for a
      // source the compositor cannot offer.
      const current = caps ?? (await capabilities())
      ensure(task)
      if (!caps) setCaps(current)
      task.caps = current
      if (current.requiresDisplaySelection && task.sourceId === 'primary') {
        finish(task)
        setPane('sources')
        return
      }
      if (mode === 'video') {
        const { platform } = current
        if (source === 'window' && current.supportsWindowRecording === false) {
          throw new Error(windowHint)
        }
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
      const request = captureSequence
      task.acquiringStill = true
      const path = await takeStill(task.sourceId, area, mode === 'video').finally(() => {
        task.acquiringStill = false
      })
      if (!alive(task)) {
        await discardFrame(path)
        if (area && request === captureSequence) await resetWindow()
        return
      }
      task.overlay = area
      task.framePath = path
      task.lifetime.add(() => {
        if (task.framePath === path) void discardFrame(path)
      })
      if (task.cancelOnStart) {
        abort(task)
        return
      }
      if (!area) {
        task.framePath = undefined
        finish(task, { source: path, kind: 'image', title: titleFor(false) })
        return
      }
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

  function begin(next = options, override?: Source) {
    if (run.current) return
    if (next.mode === 'video' && isReplaying()) {
      switchMode('replay')
      setError('Turn off Instant replay to start a recording.')
      return
    }
    const isNative = props.desktop && next.source !== 'camera'
    const overlay = isNative && next.mode === 'video' && next.bubble
    if (overlay && (!caps?.supportsCameraOverlay || !next.overlayCameraId)) {
      setPane('options')
      return
    }
    const selected = override ?? (next.source === 'window' ? chosen.window : chosen.display)
    if (isNative && !selected && (next.source === 'window' || caps?.requiresDisplaySelection)) {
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
    captureSequence++
    run.current = task
    changePhase('requesting')
    void prepare(task).catch(error => abort(task, error))
  }

  function retryCapture() {
    if (!failedCapture || failedCapture !== options.mode || run.current || !native || replayView) return
    begin()
  }

  async function acceptRegion(
    region: Region,
    blob?: Blob | Promise<Blob> | 'native-frame',
    action?: CaptureResult['action'],
  ) {
    const task = run.current
    if (!task || task.options.source !== 'area') return
    if (!task.native && action === 'copy' && blob instanceof Promise) {
      // WebKit requires the write in the original gesture. A rejected crop
      // must reach the picker without running abort() or revoking its frame.
      latest.current.onCapture({
        source: blob,
        sourceKind: task.options.source,
        kind: 'image',
        title: titleFor(false),
        action,
      })
      await blob
      finish(task)
      return
    }
    try {
      if (task.options.mode === 'video') {
        await record(task, region)
        return
      }
      const original = blob === 'native-frame'
      const source = original
        ? task.native && region.x === 0 && region.y === 0 && region.width === 1 && region.height === 1
          ? task.framePath
          : undefined
        : blob
      if (!source) throw new Error('Try selecting the region again.')
      if (task.overlay) {
        // Go directly from the selection to the destination window. Bouncing
        // through the launcher also overwrote the user's saved window position.
        const edit =
          action === 'edit' || (!action && !latest.current.autoUpload && task.options.result === 'edit')
        await restore(task, edit ? 'editor' : 'launcher')
      }
      ensure(task)
      // Only a pristine full frame may transfer ownership of the work file.
      // A crop or annotation always releases the original before handoff.
      if (original) task.framePath = undefined
      finish(task, { source, kind: 'image', title: titleFor(false), action })
    } catch (error) {
      abort(task, error)
    }
  }

  function cancel(error?: string) {
    const task = run.current
    if (!task || task.control || task.stopping) return
    if (task.native && task.started) {
      cancelStart(task)
      return
    }
    // A microphone or camera permission prompt may still be open. Release
    // the screen immediately and let Session stop any late device stream.
    abort(task, error)
  }

  function switchMode(mode: Mode | 'replay') {
    if (mode === 'replay') {
      if (!props.desktop) return
      void dropPreview()
      setPane('main')
      setError('')
      setReplayView(true)
      return
    }
    setReplayView(false)
    if (mode === options.mode) return
    previousSources.current[options.mode] = options.source
    update({ mode, source: cameraOnly ? 'camera' : previousSources.current[mode] })
  }

  useEffect(() => {
    if (!props.trigger || trigger.current === props.trigger.nonce) return
    trigger.current = props.trigger.nonce
    // A hotkey received during OS cancellation can commit after the IPC
    // response and a successful reset, when run.current is already null.
    if (props.trigger.issuedAt !== undefined && props.trigger.issuedAt <= releasedAt.current) return
    const { action } = props.trigger
    if (action === 'pause') {
      void pause()
      return
    }
    if (action === 'stop') {
      if (run.current) void stop()
      else dropPreview()
      return
    }
    if (run.current) {
      if (action === 'record' && run.current.started) void stop()
      return
    }
    if (action === 'replay') {
      switchMode('replay')
      return
    }
    setReplayView(false)
    const next: CaptureOptions =
      action === 'screenshot' || action === 'display'
        ? { ...options, mode: 'image', source: action === 'display' ? 'display' : 'area', delay: 0 }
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
    replayView,
    replay,
    areaSource: run.current?.sourceId,
    autoUpload: props.autoUpload,
    update,
    switchMode,
    begin,
    stop,
    cancel,
    pause,
    select,
    sourceFor,
    canPickOnce,
    pickOnce,
    macDesktop,
    canReopen: props.canReopen && !busy && !isReplaying(),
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
    displaysOnly,
    chooseDisplay,
    windowHint,
    screenSource,
    rates: rateLimits(native, options.height, caps, screenSource, options.source === 'area', options.bubble),
    still,
    revealStill: () => {
      const task = run.current
      if (!task?.framePath || !task.native || !task.overlay || !alive(task) || task.cancelled) return
      if (caps ? caps.platform !== 'macos' : !mac) return
      void revealFrame(task.framePath).catch(reason => {
        if (alive(task) && task.overlay) abort(task, reason)
      })
    },
    acceptRegion,
    busy,
    warning,
    error,
    retryCapture: failedCapture && !failedScoped ? retryCapture : undefined,
    failedScoped,
    failedCapture,
    setError,
    countdown,
    pickerSeconds,
    pickerConfirmed: run.current?.pickerCountdown !== undefined,
    elapsed,
    paused,
    pausing,
    discarding,
    setDiscarding,
    control: run.current?.control,
  }
}
export type RecorderState = ReturnType<typeof useRecorder>
