import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import {
  copyImage,
  desktop,
  finishWindowClose,
  forgetFile,
  href,
  layout,
  message,
  onAction,
  openLibrary,
  save,
  settleWindowInput,
  ServerError,
  titleFor,
  type Library,
  type Config,
  type Item,
} from './platform'
import {
  clearConsent,
  consentKey,
  createWork,
  deleteProject,
  grantConsent,
  listProjects,
  makeThumb,
  pendingOriginal,
  persist,
  projectById,
  readConsent,
  readPrefs,
  retainOriginal,
  savePrefs,
  type Consent,
  type Preferences,
  type Saved,
  type Work,
} from './projects'
import { Dialog, Confirm, Spinner, useConfig, useToast } from './ui'
import { Publish, RecordingLink, type Publishing, type RecordingLinkOutcome } from './Publish'
import { LibraryView } from './Library'
import type { Section } from './dashboard/collections'
import type { StarterRequest } from './dashboard/starters'
import { Settings } from './Settings'
import { useUpdateChecks } from './updater'
import type { CaptureResult, RecorderProps } from './capture/types'
import { isReplaying, saveReplay, stopReplay, useReplayBridge, useReplaying } from './capture/replay'
import { describeCapture } from './capture/defaults'
import { shouldRender } from './capture/effects'
import './workspace.css'
import './dashboard.css'
const Studio = lazy(() => import('./studio/Studio').then(x => ({ default: x.Studio })))
const Recorder = lazy(() => import('./capture').then(x => ({ default: x.Recorder })))
const Onboarding = lazy(() => import('./capture/Onboarding'))
const Migration = lazy(() => import('./imports'))
const setupKey = 'stillcut-setup-v1'
function needsSetup() {
  if (!desktop) return false
  try {
    return localStorage.getItem(setupKey) !== 'done'
  } catch {
    return true
  }
}
type RecorderMode = 'image' | 'video' | 'camera'
type Screen = 'launcher' | 'workspace' | 'editor'
const initialUrl = new URL(location.href)
const newCapture = initialUrl.searchParams.get('new')
const startMode: RecorderMode =
  newCapture === 'video' ? 'video' : newCapture === 'camera' ? 'camera' : 'image'

function currentDevice(library?: Library) {
  return library?.devices.find(device => device.current)?.id
}

export default function Workspace({
  ready,
  unavailable,
  refresh,
}: {
  ready: boolean
  unavailable: string
  refresh: () => Promise<Config | null>
}) {
  const cfg = useConfig(),
    toast = useToast()
  const [defaults, setPrefs] = useState(readPrefs)
  const [consent, setConsent] = useState<Consent>()
  const prefs = { ...defaults, auto: ready && consent?.origin === href() }
  const [screen, navigate] = useState<Screen>(desktop ? 'launcher' : 'workspace')
  const [projects, updateProjects] = useState<Saved[]>([])
  const [library, setLibrary] = useState<Library>()
  const [locked, setLocked] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [networkError, networkFail] = useState('')
  const [settings, showSettings] = useState(location.pathname === '/app/settings')
  const [integrations, showIntegrations] = useState(!desktop && initialUrl.searchParams.has('integrations'))
  const [setup, showSetup] = useState(needsSetup)
  const [migration, showMigration] = useState(!desktop && initialUrl.searchParams.get('import') === 'library')
  const [publisher, offer] = useState<Publishing>()
  const [recordingLink, showRecordingLink] = useState<RecordingLinkOutcome>()
  const [open, launch] = useState<RecorderMode | undefined>(desktop || newCapture ? startMode : undefined)
  const [trigger, setTrigger] = useState<RecorderProps['trigger']>()
  const [recording, busy] = useState(false)
  const [selected, select] = useState<Work>()
  const [temporaryReview, setTemporaryReview] = useState<string>()
  const previousReview = useRef<Work | undefined>(undefined)
  useEffect(() => {
    // Keep a temporary original around for playback and export. A saved
    // edit owns a different, durable path. Never remove the player's source
    // on a StrictMode remount or while a publication is still reading it.
    const previous = previousReview.current
    previousReview.current = selected
    if (
      previous?.cacheRecording &&
      typeof previous.source === 'string' &&
      previous.source !== selected?.source
    )
      void forgetFile(previous.source).catch(() => {})
  }, [selected])
  useEffect(() => {
    if (desktop || !publisher?.background) return
    const guard = (event: BeforeUnloadEvent) => {
      if (selected?.stored) return
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [publisher, selected])
  const [drop, showDrop] = useState(false)
  const [importing, loading] = useState('')
  const [delivering, announce] = useState('')
  const deliveringRef = useRef(false)
  const captureDefaults = useRef(prefs.captureDefaults)
  const [enableAuto, setEnable] = useState(false)
  const [localError, storageFail] = useState('')
  const [section, viewSection] = useState<Section>(
    !desktop && initialUrl.searchParams.has('cloud')
      ? 'cloud'
      : !desktop && initialUrl.searchParams.has('templates')
        ? 'templates'
        : 'local',
  )
  const shared = section === 'remote' || section === 'cloud'
  const input = useRef<HTMLInputElement>(null)
  const beforeSwitch = useRef<((localOnly?: boolean) => Promise<boolean>) | null>(null)
  const switching = useRef(false)
  const coordinator = useRef({
    recording,
    screen,
    settings,
    setup,
    migration,
    publisher,
    open,
    importing,
    selected,
  })
  const replayLive = useReplaying()
  const update = useUpdateChecks(
    !!prefs.updates && !recording && !replayLive && !setup && !publisher && screen !== 'editor' && !settings,
  )
  coordinator.current = {
    recording,
    screen,
    settings,
    setup,
    migration,
    publisher,
    open,
    importing,
    selected,
  }
  const recordingRef = useRef(false)
  const captureConsent = useRef<Consent | undefined>(undefined)
  const libraryRequest = useRef(0)
  const consentChannel = useRef<BroadcastChannel | undefined>(undefined)
  const storageBlocked = useRef(false)
  const called = useRef(false)
  const disableAuto = useCallback(() => {
    setConsent(undefined)
    captureConsent.current = undefined
    storageBlocked.current = !clearConsent()
    if (storageBlocked.current) {
      // Other tabs may still have working storage and an active capture.
      consentChannel.current?.postMessage('disable')
      toast('Preferences couldn’t be saved. Auto-upload is off in this tab.', true)
    }
  }, [toast])
  function stillAllowed(expected: Consent) {
    if (storageBlocked.current) return false
    const saved = readConsent()
    if (saved?.grant !== expected.grant) {
      setConsent(saved)
      return false
    }
    if (expected.origin !== href() || saved.origin !== expected.origin || saved.device !== expected.device) {
      disableAuto()
      return false
    }
    return true
  }
  useEffect(() => {
    if (!ready) return
    function sync() {
      if (storageBlocked.current) return
      const current = readConsent()
      if (current && current.origin !== href()) {
        disableAuto()
        return
      }
      if (captureConsent.current?.grant !== current?.grant) captureConsent.current = undefined
      setConsent(current)
    }
    function storage(e: StorageEvent) {
      if (e.key === null || e.key === consentKey) sync()
      if (e.key === null || e.key === 'sc-prefs' || e.key === 'sc-theme') setPrefs(readPrefs())
    }
    sync()
    try {
      const channel = new BroadcastChannel(consentKey)
      consentChannel.current = channel
      channel.onmessage = event => {
        if (event.data !== 'disable') return
        setConsent(undefined)
        captureConsent.current = undefined
        storageBlocked.current = !clearConsent()
      }
    } catch {
      // Storage events and the pre-upload check also work without BroadcastChannel.
    }
    window.addEventListener('storage', storage)
    window.addEventListener('pageshow', sync)
    return () => {
      consentChannel.current?.close()
      consentChannel.current = undefined
      window.removeEventListener('storage', storage)
      window.removeEventListener('pageshow', sync)
    }
  }, [ready, cfg.origin, disableAuto])
  const changePrefs = useCallback(
    (patch: Partial<Preferences>) => {
      const next = { ...defaults, ...patch }
      setPrefs(next)
      if (!savePrefs(next)) {
        disableAuto()
        if (!storageBlocked.current) toast('Preferences couldn’t be saved. Auto-upload is off.', true)
      }
    },
    [defaults, disableAuto, toast],
  )
  const refreshLocal = useCallback(async () => {
    try {
      updateProjects(await listProjects())
      storageFail('')
    } catch {
      storageFail('Local storage is unavailable. Export your work before leaving.')
    }
  }, [])
  const refreshLibrary = useCallback(
    async (accessKey = '') => {
      const request = ++libraryRequest.current
      const server = href()
      setConnecting(true)
      try {
        const data = await openLibrary(accessKey)
        if (request !== libraryRequest.current || server !== href()) return null
        const stored = readConsent()
        if (!stored) setConsent(undefined)
        else if (stored.origin !== server || stored.device !== currentDevice(data)) disableAuto()
        setLibrary(data)
        setLocked(false)
        networkFail('')
        return data
      } catch (e) {
        if (request !== libraryRequest.current || server !== href()) return null
        if (e instanceof ServerError && e.status === 401) {
          disableAuto()
          setLocked(true)
          setLibrary(undefined)
          networkFail(accessKey ? 'The upload key didn’t match.' : '')
        } else networkFail(message(e))
        return null
      } finally {
        if (request === libraryRequest.current) setConnecting(false)
      }
    },
    [disableAuto],
  )
  useEffect(() => {
    if (ready && !unavailable && ((screen === 'workspace' && shared) || settings)) void refreshLibrary()
    if (unavailable) setLibrary(undefined)
  }, [ready, unavailable, screen, shared, settings, cfg.origin, refreshLibrary])
  useEffect(() => {
    // Keep the compact recorder independent of library size and thumbnail data.
    if (screen !== 'workspace') return
    void refreshLocal()
  }, [screen, refreshLocal])
  useEffect(() => {
    const listener = () => {
      if (document.visibilityState === 'visible' && coordinator.current.screen === 'workspace') {
        void refreshLocal()
        if (coordinator.current.settings || coordinator.current.publisher) return
        if (!unavailable && ready) {
          if (shared) void refreshLibrary()
        } else void refresh()
      }
    }
    document.addEventListener('visibilitychange', listener)
    return () => document.removeEventListener('visibilitychange', listener)
  }, [refreshLocal, refreshLibrary, unavailable, ready, refresh, shared])
  useEffect(() => {
    layout(settings && screen === 'launcher' ? 'workspace' : screen)
    document.title =
      screen === 'editor'
        ? (selected?.title || 'Editor') + ' — Stillcut'
        : 'Stillcut – ' +
          (setup ? 'Setup' : settings ? 'Settings' : screen === 'launcher' ? 'Capture' : 'Library')
  }, [screen, settings, setup])
  const openWork = useCallback((value: Work) => {
    launch(undefined)
    setTrigger(undefined)
    showRecordingLink(undefined)
    showSettings(false)
    select(value)
    navigate('editor')
  }, [])
  function openSettings() {
    if (!recordingRef.current) {
      showIntegrations(false)
      if (!desktop) launch(undefined)
      showSettings(true)
    }
  }
  const home = useCallback(() => {
    if (recordingRef.current) return
    navigate('workspace')
    showSettings(false)
    launch(undefined)
    setTrigger(undefined)
    select(undefined)
  }, [])
  function recorder(mode: RecorderMode) {
    showSettings(false)
    launch(mode)
    setTrigger(undefined)
    if (desktop) navigate('launcher')
  }
  useReplayBridge(() => {
    if (coordinator.current.screen === 'workspace') void refreshLocal()
  })
  useEffect(() => {
    if (!desktop) return
    const off = onAction(async action => {
      const state = coordinator.current
      // These shortcuts can arrive via the focused-window fallback on
      // Wayland. Saving must not close an editor or change its selection.
      if (action === 'replay' || action === 'toggle-replay') {
        if (isReplaying()) {
          try {
            await (action === 'replay' ? saveReplay() : stopReplay())
          } catch (e) {
            toast(message(e), true)
          }
          return
        }
        action = 'replay'
      }
      if (action === 'record' && isReplaying()) {
        toast('Turn off Instant replay to start a recording.', 'info')
        action = 'replay'
      }
      if (/^close\/\d+$/.test(action)) {
        const ticket = Number(action.slice(6))
        let saved = false
        try {
          if (switching.current || deliveringRef.current || state.screen !== 'editor') return
          if (document.querySelector('dialog[open]') || state.publisher || state.settings) {
            toast(
              state.publisher?.background && !document.querySelector('dialog[open]')
                ? 'Finish or cancel the upload before closing.'
                : 'Close the open dialog first.',
              'info',
            )
            return
          }
          if (!(await settleWindowInput())) {
            toast('Finish typing before closing.', 'info')
            return
          }
          const current = coordinator.current
          if (
            current.screen !== 'editor' ||
            current.selected !== state.selected ||
            current.settings ||
            current.publisher ||
            document.querySelector('dialog[open]') ||
            switching.current ||
            deliveringRef.current
          )
            return
          // A native close may arrive during decoding, before the editing
          // controls are mounted. Keep the original in that case as well.
          if (beforeSwitch.current) {
            saved = await beforeSwitch.current(true)
          } else if (state.selected) {
            await pendingOriginal(state.selected)
            saved = !!state.selected.stored
          }
        } catch {
          toast('The original couldn’t be saved. Export a copy before closing.', true)
        } finally {
          await finishWindowClose(ticket, saved).catch(e => toast(message(e), true))
        }
        return
      }
      if (deliveringRef.current && action !== 'show') return
      // Shortcuts must not capture a screen behind the permission guide.
      if (state.setup) {
        layout('launcher')
        return
      }
      if (action === 'show') {
        layout(state.screen)
        return
      }
      if ((action === 'stop' || action === 'pause') && state.screen === 'launcher') {
        setTrigger({ action, nonce: Date.now(), issuedAt: performance.now() })
        return
      }
      if (
        document.querySelector('dialog[open]') ||
        state.settings ||
        state.migration ||
        state.publisher ||
        state.importing
      )
        return
      if (action === 'stop' || (action === 'record' && state.recording)) {
        if (state.recording) setTrigger({ action: 'stop', nonce: Date.now(), issuedAt: performance.now() })
        return
      }
      if (state.recording || switching.current) return
      if (state.screen === 'editor') {
        if (!['library', 'settings', 'screenshot', 'display', 'record', 'replay'].includes(action)) return
        switching.current = true
        try {
          if (!(await beforeSwitch.current?.())) {
            toast('Finish the current edit before switching.', 'info')
            layout('editor')
            return
          }
          select(undefined)
          if (action === 'settings') navigate('workspace')
        } finally {
          switching.current = false
        }
      }
      if (action === 'library') home()
      if (action === 'settings') openSettings()
      if (action === 'screenshot' || action === 'display' || action === 'record' || action === 'replay') {
        launch(action === 'record' ? 'video' : 'image')
        navigate('launcher')
        setTrigger({ action, nonce: Date.now(), issuedAt: performance.now() })
      }
    })
    return () => {
      void off.then(fn => fn())
    }
  }, [home, toast])
  async function example() {
    loading('Opening example…')
    try {
      const value = await (await import('./sample')).sample()
      openWork(value)
    } catch (e) {
      toast(message(e), true)
    } finally {
      loading('')
    }
  }
  async function startDesign(request: StarterRequest) {
    if (importing || deliveringRef.current || recordingRef.current) return
    if (
      request.id !== 'blank' &&
      request.source &&
      (!request.source.size || !/^image\/(?:png|jpeg|webp|bmp|heic|avif)$/i.test(request.source.type))
    ) {
      toast('Choose a PNG, JPEG, WebP, BMP, HEIC or AVIF image.', true)
      return
    }
    loading(request.id === 'blank' ? 'Preparing canvas…' : 'Opening template…')
    try {
      const { makeStarter } = await import('./dashboard/recipes')
      const work = await makeStarter(request)
      if (
        coordinator.current.screen === 'workspace' &&
        !recordingRef.current &&
        !coordinator.current.open &&
        !coordinator.current.settings &&
        !coordinator.current.migration
      )
        openWork(work)
    } catch (e) {
      toast(message(e), true)
    } finally {
      loading('')
    }
  }
  function finishSetup(next: 'recorder' | 'sample') {
    try {
      localStorage.setItem(setupKey, 'done')
    } catch {
      toast('Setup is complete for this session. Device storage is unavailable.', 'info')
    }
    showSetup(false)
    if (next === 'sample') void example()
  }
  function reviewSetup() {
    if (!desktop || recordingRef.current || publisher) return
    recorder('image')
    showSetup(true)
  }
  async function handleFile(file: Blob): Promise<boolean> {
    if (!(file instanceof Blob) || !file.size) {
      toast('This file is empty.', true)
      return false
    }
    const fileName = file instanceof File ? file.name : ''
    const video = file.type.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(fileName)
    if (
      (!video && !/^image\/(png|jpeg|webp|gif|bmp|heic|avif)/.test(file.type)) ||
      file.type === 'image/svg+xml'
    ) {
      toast('Choose a screenshot or a video file.', true)
      return false
    }
    const title = (fileName.replace(/\.[^.]+$/, '') || titleFor(video)).slice(0, 100)
    try {
      const work = await createWork(file, title, video)
      const saving = retainOriginal(work)
      openWork(work)
      await saving
      return true
    } catch (e) {
      toast(message(e), true)
      return false
    }
  }
  useEffect(() => {
    const params = initialUrl.searchParams
    const key = params.get('import')
    if (key === 'sample' && !desktop && window.opener && /^#[a-zA-Z0-9-]{36}$/.test(initialUrl.hash)) {
      if (!ready) return
      const nonce = initialUrl.hash.slice(1)
      const parent = window.opener
      loading('Opening your sample…')
      const clear = () => {
        history.replaceState(null, '', '/app')
        window.removeEventListener('message', receiveSample)
        clearTimeout(timer)
      }
      const receiveSample = (event: MessageEvent) => {
        if (
          event.origin !== cfg.origin ||
          event.source !== parent ||
          event.data?.type !== 'stillcut-sample' ||
          event.data?.nonce !== nonce
        )
          return
        clear()
        void (async () => {
          try {
            const { validate } = await import('./cloud/validate')
            const edits = validate(event.data.edits)
            const sample = await (await import('./sample')).sample()
            const title = typeof event.data.title === 'string' ? event.data.title.trim().slice(0, 100) : ''
            const project = { ...sample, ...edits, title: title || sample.title }
            await persist(project)
            openWork(project)
            parent.postMessage({ type: 'stillcut-sample-saved', nonce }, cfg.origin)
            window.opener = null
          } catch (e) {
            toast(message(e), true)
          } finally {
            loading('')
          }
        })()
      }
      const timer = window.setTimeout(() => {
        clear()
        loading('')
        toast('The example could not be transferred. Reopen it from the website.', true)
      }, 20000)
      window.addEventListener('message', receiveSample)
      parent.postMessage({ type: 'stillcut-sample-ready', nonce }, cfg.origin)
      return () => {
        window.removeEventListener('message', receiveSample)
        clearTimeout(timer)
      }
    }
    if (key === 'extension' && !desktop && /^#[a-f0-9]{32}$/.test(initialUrl.hash)) {
      const nonce = initialUrl.hash.slice(1)
      loading('Receiving your page capture…')
      const stop = () => {
        window.removeEventListener('message', onMessage)
        clearTimeout(timer)
        loading('')
        history.replaceState(null, '', '/app')
      }
      function onMessage(evt: MessageEvent) {
        if (
          evt.source !== window ||
          evt.origin !== location.origin ||
          evt.data?.type !== 'stillcut-extension-v1' ||
          evt.data?.nonce !== nonce
        )
          return
        const file = evt.data?.file
        if (!(file instanceof Blob) || file.type !== 'image/png' || file.size < 1 || file.size > cfg.limit)
          return
        stop()
        window.postMessage({ type: 'stillcut-extension-received-v1', nonce }, location.origin)
        void handleFile(file)
      }
      const timer = window.setTimeout(() => {
        stop()
        toast('No page received. Try opening the capture from the extension again.', true)
      }, 60000)
      window.addEventListener('message', onMessage)
      return stop
    }
    if (called.current || desktop) return
    called.current = true
    const project = params.get('project')
    if (project) {
      loading('Opening project…')
      void projectById(project)
        .then(openWork)
        .catch(e => toast(message(e), true))
        .finally(() => loading(''))
    } else if (params.has('scene')) {
      loading('Opening selection…')
      void import('./site/scene')
        .then(s => s.sceneWork(initialUrl.hash))
        .then(openWork)
        .catch(e => toast(message(e), true))
        .finally(() => loading(''))
    } else if (params.has('demo')) void example()
    if (params.has('invalid')) toast('Share an image or a video to open it here.', true)
    if (key && /^[a-f0-9-]{36}$/.test(key)) {
      const path = '/import-' + key
      loading('Opening shared file…')
      void (async () => {
        try {
          const cache = await caches.open('stillcut-import')
          const file = await cache.match(path)
          if (!file) {
            toast('Open Stillcut and share the file again.', true)
          } else {
            // Retain the import and its URL for retry until the editor accepts it.
            if (!(await handleFile(await file.blob()))) return
            await cache.delete(path)
          }
          history.replaceState(null, '', '/app')
        } catch {
          toast('Couldn’t open the shared file. Reload to try again.', true)
        } finally {
          loading('')
        }
      })()
      return
    }
    if (params.size || settings) history.replaceState(null, '', '/app')
  }, [initialUrl.searchParams.get('import') === 'sample' && ready])
  useEffect(() => {
    function paste(e: ClipboardEvent) {
      if (
        deliveringRef.current ||
        coordinator.current.setup ||
        coordinator.current.migration ||
        coordinator.current.screen === 'editor' ||
        recordingRef.current ||
        document.querySelector('dialog[open]') ||
        (e.target as Element)?.closest('input,textarea')
      )
        return
      const file = e.clipboardData?.files[0]
      if (file) {
        e.preventDefault()
        void handleFile(file)
      }
    }
    function key(e: KeyboardEvent) {
      const state = coordinator.current
      if (
        deliveringRef.current ||
        state.screen !== 'workspace' ||
        state.settings ||
        state.migration ||
        state.open ||
        document.querySelector('dialog[open]') ||
        (e.target as Element)?.closest('input,textarea,select')
      )
        return
      if (e.key.toLowerCase() === 'i' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        input.current?.click()
      }
      if (e.key === 'n' && !e.ctrlKey && !e.metaKey) recorder('image')
    }
    document.addEventListener('paste', paste)
    window.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('paste', paste)
      window.removeEventListener('keydown', key)
    }
  }, [])
  function toggleAuto(enabled: boolean) {
    if (enabled) setEnable(true)
    else disableAuto()
  }
  async function confirmAuto() {
    const origin = href()
    const previous = currentDevice(library)
    if (!ready || unavailable) throw new Error('Connect to your server before enabling auto-upload.')
    const current = await refreshLibrary()
    const device = currentDevice(current ?? undefined)
    if (!device) throw new Error('Connect to your library in Settings → Server and try again.')
    if (origin !== href() || (previous && previous !== device))
      throw new Error('Your library changed. Review it before enabling auto-upload.')
    const permission = grantConsent(origin, device)
    setConsent(permission)
    if (!permission) throw new Error('Allow site storage to enable auto-upload.')
    storageBlocked.current = false
  }
  async function receive(value: CaptureResult) {
    if (deliveringRef.current) return
    const permission = captureConsent.current
    const video = value.kind === 'video'
    const { title, style, tags } = describeCapture(value, captureDefaults.current)
    const auto = !value.interrupted && !value.action && !!permission && stillAllowed(permission)
    const share = !value.interrupted && (value.action === 'share' || auto)
    const render = !!style || shouldRender(value)
    const compose: Publishing['compose'] = render
      ? async (source, signal, progress) =>
          (await import('./capture/composite')).renderTracked(source, value, signal, progress, style)
      : undefined
    const output = () =>
      compose
        ? Promise.resolve(value.source).then(input => compose(input, new AbortController().signal, () => {}))
        : value.source
    // Keep clipboard.write in the original click, including when a look is
    // applied. Permission can be denied before the PNG encoder finishes.
    const copying = value.action === 'copy' ? copyImage(output()) : undefined
    if (copying && value.source instanceof Promise) {
      void copying.catch(() => {})
      try {
        await value.source
      } catch {
        // The picker reports the error and keeps the selection for retry.
        return
      }
    }
    deliveringRef.current = true
    captureConsent.current = undefined
    setTrigger(undefined)
    if (!desktop) launch(undefined)
    announce(
      value.action === 'copy'
        ? 'Copying image…'
        : value.action === 'save'
          ? 'Saving image…'
          : share && !video
            ? 'Preparing upload…'
            : 'Opening editor…',
    )
    try {
      if (value.interrupted) toast(value.interrupted, true)
      if (value.action === 'copy' || value.action === 'save') {
        let completed = false
        try {
          if (copying) {
            await copying
            toast('Image copied')
            completed = true
          } else if (await save(await output(), title)) {
            toast(desktop ? 'File saved' : 'Download started')
            completed = true
          }
        } catch (e) {
          toast(message(e), true)
        }
        if (completed) {
          if (desktop && typeof value.source === 'string') void forgetFile(value.source).catch(() => {})
          return
        }
      }
      const source = await value.source
      // Publish calls this after its own library request, immediately before
      // sending bytes. A new session or later opt-in cannot inherit this job.
      const verifyAuto = (current?: Library) => {
        if (!permission || !stillAllowed(permission)) return false
        if (currentDevice(current) === permission.device) return true
        disableAuto()
        setLibrary(current)
        setLocked(!current)
        return false
      }
      const temporary = video && share && !prefs.saveLocal
      let effectsFailed = false
      const prepare = async () => {
        let work: Work
        try {
          work = await createWork(source, title, video, value.duration, value.points, temporary)
        } catch (e) {
          if (!desktop || !video || temporary || typeof source !== 'string') throw e
          // A failed move to the project folder must not strand the recording.
          work = await createWork(source, title, video, value.duration, value.points, true)
        }
        work.tags = tags
        if ((render || (video && !!value.effects?.blur)) && (!video || work.seconds > 0)) {
          try {
            const { trackedProject } = await import('./capture/composite')
            work.doc = trackedProject({ video, width: 0, height: 0, duration: work.seconds }, value, style)
          } catch (e) {
            if (!video) throw e
            effectsFailed = true
            toast('Opened the original without effects. Review it before sharing.', true)
          }
        }
        return work
      }
      const review = (work: Work) => {
        void retainOriginal(work).catch(() =>
          toast('Couldn’t save the original. Export a copy before closing.', true),
        )
        openWork(work)
      }
      if (video) {
        // Stop always ends in the editor. Auto-upload reads the capture as
        // recorded, independent of subsequent edits and of the save setting.
        const work = await prepare()
        if (temporary && !effectsFailed) {
          setTemporaryReview(work.id)
          openWork(work)
        } else review(work)
        if (share && !effectsFailed)
          offer({
            source: work.source,
            title: work.title,
            video,
            compose,
            instant: true,
            background: link => {
              const { selected, publisher } = coordinator.current
              if (selected?.id === work.id && (!publisher || publisher.background)) showRecordingLink(link)
            },
            auto,
            verifyAuto,
            recover: async () => {
              if (!temporary) return
              setTemporaryReview(undefined)
              // A mounted editor owns its autosave queue. If the media is
              // still decoding, retain it now just like an ordinary stop.
              if (!beforeSwitch.current && !work.stored)
                await retainOriginal(work).catch(() =>
                  toast('Couldn’t save the original. Export a copy before closing.', true),
                )
            },
          })
        return
      }
      if (share && !prefs.saveLocal) {
        const path = source
        offer({
          source: path,
          compose,
          title,
          video,
          instant: true,
          auto,
          verifyAuto,
          recover: () =>
            prepare()
              .then(review)
              .catch(e => toast(message(e), true)),
          cleanup: () => {
            if (desktop && typeof path === 'string') void forgetFile(path).catch(() => {})
          },
        })
        return
      }
      const work = await prepare()
      if (share) {
        if (prefs.saveLocal) {
          try {
            await persist(work)
            if (coordinator.current.screen === 'workspace') void refreshLocal()
          } catch {
            toast('Couldn’t keep a local copy. Opening it in the editor.', true)
            openWork(work)
            return
          }
        }
        offer({ source: work.source, title: work.title, video, instant: true, auto, verifyAuto, compose })
        if (prefs.saveLocal)
          void import('./projectMedia')
            .then(async ({ loadProjectMedia }) => {
              const m = await loadProjectMedia(work.source, video)
              try {
                const live = await projectById(work.id)
                if (!live.thumb && live.revision === work.revision && live.updated === work.updated) {
                  await persist({
                    ...live,
                    width: m.width,
                    height: m.height,
                    seconds: m.duration,
                    thumb: makeThumb(m.element),
                  })
                  if (coordinator.current.screen === 'workspace') void refreshLocal()
                }
              } finally {
                m.dispose()
              }
            })
            .catch(() => {})
      } else review(work)
    } catch (e) {
      // A native selection may already have resized to the editor. Return
      // to the recorder if the capture cannot be opened.
      if (desktop && coordinator.current.screen === 'launcher') void layout('launcher')
      toast(message(e), true)
    } finally {
      deliveringRef.current = false
      announce('')
      recordingRef.current = false
      busy(false)
    }
  }
  function finishJob(item: Item) {
    if (library)
      setLibrary({
        ...library,
        items: [item, ...library.items.filter(i => i.id !== item.id)],
        used: library.used + item.bytes,
      })
    else void refreshLibrary()
  }
  const launcher = open ? (
    <Recorder
      desktop={desktop}
      canReopen={screen === 'launcher' && !publisher && !delivering && !importing && !recording}
      autoUpload={prefs.auto && (!recording || captureConsent.current?.grant === consent?.grant)}
      initial={open}
      trigger={trigger}
      maxBytes={cfg.limit}
      maxSeconds={cfg.seconds}
      onCapture={receive}
      onAutoUpload={toggleAuto}
      onImport={() => input.current?.click()}
      onSettings={openSettings}
      onLibrary={home}
      onBusy={v => {
        if (v && !recordingRef.current) {
          captureDefaults.current = prefs.captureDefaults
          captureConsent.current = prefs.auto && consent && stillAllowed(consent) ? consent : undefined
        }
        recordingRef.current = v
        busy(v)
      }}
      onClose={() => {
        if (!desktop) launch(undefined)
        else void import('@tauri-apps/api/window').then(m => m.getCurrentWindow().close())
      }}
    />
  ) : null
  function uploaded(updated: Item | null, key: string) {
    setLibrary(prev =>
      prev
        ? {
            ...prev,
            items: prev.items.flatMap(x => (x.id === key ? (updated ? [updated] : []) : [x])),
            used: Math.max(0, prev.used - (updated ? 0 : prev.items.find(x => x.id === key)?.bytes || 0)),
          }
        : prev,
    )
  }
  return (
    <div
      onDragOver={e => {
        if (
          delivering ||
          setup ||
          migration ||
          recording ||
          screen === 'editor' ||
          settings ||
          publisher ||
          importing ||
          document.querySelector('dialog[open]') ||
          !e.dataTransfer.types.includes('Files')
        )
          return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        showDrop(true)
      }}
      onDragLeave={e => {
        if (!e.relatedTarget) showDrop(false)
      }}
      onDrop={e => {
        e.preventDefault()
        showDrop(false)
        if (
          !delivering &&
          !setup &&
          !migration &&
          !recording &&
          screen !== 'editor' &&
          !settings &&
          !publisher &&
          !importing &&
          !document.querySelector('dialog[open]') &&
          e.dataTransfer.files[0]
        )
          void handleFile(e.dataTransfer.files[0])
      }}
    >
      <input
        type="file"
        hidden
        ref={input}
        accept="image/png,image/jpeg,image/webp,image/avif,image/heic,video/mp4,video/quicktime,video/webm,.mov,.m4v"
        onChange={e => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void handleFile(f)
        }}
      />
      <div inert={!!delivering || undefined} style={{ display: 'contents' }}>
        <Suspense
          fallback={
            <div className="screen-load">
              <Spinner />
            </div>
          }
        >
          {setup ? (
            <Onboarding onFinish={finishSetup} />
          ) : screen === 'launcher' ? (
            launcher
          ) : screen === 'editor' && selected ? (
            <Studio
              key={selected.id}
              work={selected}
              temporary={temporaryReview === selected.id}
              uploading={!!publisher?.background}
              beforeSwitch={beforeSwitch}
              settings={() => {
                showIntegrations(true)
                showSettings(true)
              }}
              done={home}
              destroy={async () => {
                if (selected.stored) await deleteProject(selected)
                else if (desktop && !selected.cacheRecording && typeof selected.source === 'string')
                  await forgetFile(selected.source)
                home()
              }}
              share={(source, title, video, guide) => {
                showRecordingLink(undefined)
                offer({ source, title, video, guide, instant: false })
              }}
            />
          ) : (
            <>
              <LibraryView
                projects={projects}
                library={library}
                error={networkError || unavailable}
                localError={localError}
                locked={locked}
                connecting={connecting}
                section={section}
                viewSection={viewSection}
                prefs={prefs}
                open={openWork}
                refreshLocal={refreshLocal}
                refreshServer={async () => {
                  if (await refresh()) await refreshLibrary()
                }}
                settings={openSettings}
                upload={() => input.current?.click()}
                migrate={() => showMigration(true)}
                capture={recorder}
                sample={example}
                start={startDesign}
                updated={uploaded}
              />
              {open && !desktop && (
                <Dialog
                  title="Capture"
                  header={false}
                  locked={recording}
                  onClose={() => launch(undefined)}
                  className="launcher-popup"
                >
                  {launcher}
                </Dialog>
              )}
            </>
          )}
        </Suspense>
      </div>
      {delivering && (
        <div className="sc-delivery" role="status" aria-live="polite">
          <span>
            <Spinner />
            {delivering}
          </span>
        </div>
      )}
      {migration && (
        <Suspense
          fallback={
            <div className="screen-load">
              <Spinner />
            </div>
          }
        >
          <Migration
            close={() => showMigration(false)}
            finished={count => {
              showMigration(false)
              viewSection('local')
              void refreshLocal()
              if (count) toast(`Imported ${count} project${count === 1 ? '' : 's'}`)
            }}
          />
        </Suspense>
      )}
      {settings && (
        <Settings
          update={update}
          integrations={integrations}
          close={() => showSettings(false)}
          reviewSetup={desktop ? reviewSetup : undefined}
          prefs={prefs}
          change={changePrefs}
          toggleAuto={toggleAuto}
          library={library}
          locked={locked}
          refresh={refresh}
          refreshLibrary={refreshLibrary}
          error={networkError || unavailable}
          setLibrary={data => {
            ++libraryRequest.current
            setConnecting(false)
            setLibrary(data)
          }}
          connecting={connecting}
        />
      )}
      {enableAuto && (
        <Confirm
          title="Auto-upload future captures?"
          label="Enable auto-upload"
          danger={false}
          body={
            <>
              Stillcut will upload each capture to <strong>{new URL(href()).host}</strong> before you edit it,
              then try to copy the link. Anyone with the link can see that version. Imported files still open
              for review.
            </>
          }
          onConfirm={confirmAuto}
          onClose={() => setEnable(false)}
        />
      )}
      {screen === 'editor' && recordingLink && !publisher && (
        <RecordingLink result={recordingLink} dismiss={() => showRecordingLink(undefined)} />
      )}
      {publisher && (
        <Publish
          job={publisher}
          prefs={prefs}
          connected={!!library}
          complete={finishJob}
          close={() => offer(undefined)}
          settings={openSettings}
        />
      )}
      {(drop || importing) && (
        <div className="drop-layer" role="status">
          {drop ? (
            <>
              <Upload />
              Drop to edit
            </>
          ) : (
            <>
              <Spinner />
              {importing}
            </>
          )}
        </div>
      )}
    </div>
  )
}
