import { useEffect, useRef, useState } from 'react'
import {
  AppWindow,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  FolderOpen,
  LoaderCircle,
  Monitor,
  RotateCw,
  Search,
  Settings2,
  ShieldCheck,
  X,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { Switch as BaseSwitch } from '@base-ui/react/switch'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import {
  checkScreenAccess,
  getMics,
  getOverlayCameras,
  getSources,
  privacySettings,
  reopenForAccess,
  revealRunningApp,
} from './native'
import { qualities, rateChoices } from './recording'
import { describeError, screenAccessError, supportsCamera } from './web'
import type { RecorderState } from './controller'
import type { CaptureOptions, Source } from './types'

export function Switch({
  checked,
  onChange,
  title,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  title: string
}) {
  return (
    <BaseSwitch.Root
      nativeButton
      render={<button type="button" />}
      className="cr-switch"
      aria-label={title}
      checked={checked}
      onCheckedChange={onChange}
    >
      <BaseSwitch.Thumb />
    </BaseSwitch.Root>
  )
}

export function PanelHeader({
  title,
  back,
  children,
}: {
  title: string
  back: () => void
  children?: ReactNode
}) {
  return (
    <div className="cr-panel-head" data-tauri-drag-region="">
      <button className="cr-icon" type="button" aria-label="Back to capture" onClick={back}>
        <ArrowLeft />
      </button>
      <h3 data-tauri-drag-region="">{title}</h3>
      {children || <span />}
    </div>
  )
}

// Only an explicit click here may start a one-off share. In particular,
// returning from Settings or Finder must never record, upload or open a picker.
function PickOnce({ state, kind }: { state: RecorderState; kind: Source['kind'] }) {
  if (!state.canPickOnce) return null
  const area = state.sourceFor(kind) === 'area'
  const video = state.options.mode === 'video'
  const action = area
    ? video
      ? 'Select an area to record'
      : 'Select an area'
    : (video ? 'Record' : 'Capture') + ' one ' + kind
  return (
    <button type="button" className="cr-picker cr-once" onClick={() => state.pickOnce(kind)}>
      {kind === 'window' ? <AppWindow /> : <Monitor />}
      <span>
        <strong>Use macOS picker once</strong>
        <small>
          {action}
          {video && state.options.bubble ? ' with camera' : ''}
          {state.autoUpload ? ' · Auto-upload on' : ''}
        </small>
      </span>
      <ChevronRight />
    </button>
  )
}

export function ScreenAccess({
  state,
  kind,
  close,
  resume,
}: {
  state: RecorderState
  kind: Source['kind']
  close: () => void
  resume?: () => Promise<void>
}) {
  const [allowed, setAllowed] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [listing, setListing] = useState(false)
  const [visitedSettings, setVisitedSettings] = useState(false)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const ticket = useRef(0)
  async function showSources() {
    if (!resume) return close()
    setListing(true)
    setNotice('')
    try {
      await resume()
    } catch (error) {
      if (describeError(error) === screenAccessError) setUnavailable(true)
      else setNotice(describeError(error))
    } finally {
      setListing(false)
    }
  }
  async function check(manual = false) {
    const current = ++ticket.current
    setBusy(true)
    try {
      const granted = await checkScreenAccess()
      if (current !== ticket.current) return
      setAllowed(granted)
      setNotice(!granted && manual ? 'Access is still unavailable. Reopen Stillcut after changing it.' : '')
    } catch {
      if (current === ticket.current) {
        setAllowed(false)
        setNotice('Couldn’t check access. Open System Settings to check it there.')
      }
    } finally {
      if (current === ticket.current) setBusy(false)
    }
  }
  useEffect(() => {
    const refresh = () => void check()
    window.addEventListener('focus', refresh)
    return () => {
      ticket.current++
      window.removeEventListener('focus', refresh)
    }
  }, [])

  // A positive preflight is only a permission report. The sharing service
  // can still fail when asked for real sources. Keep recovery available,
  // and never enumerate windows, take a frame or retry on focus.
  const settings = (
    <button
      type="button"
      className={allowed ? undefined : 'cr-primary'}
      onClick={() => {
        void privacySettings('screen').then(
          () => setVisitedSettings(true),
          () => setNotice('Open System Settings → Privacy & Security.'),
        )
      }}
    >
      <Settings2 /> Open System Settings <ArrowUpRight />
    </button>
  )

  return (
    <section className="cr-panel cr-access" data-reported={allowed || undefined} aria-label="Screen access">
      <PanelHeader title="Screen access" back={close}>
        <button
          type="button"
          className="cr-icon"
          aria-label="Check access again"
          title="Check access again"
          disabled={busy || listing}
          onClick={() => void check(true)}
        >
          <RotateCw className={busy ? 'cr-spin' : undefined} />
        </button>
      </PanelHeader>
      <div className="cr-access-body">
        <div className="cr-access-intro">
          <div className="cr-access-symbol" aria-hidden="true">
            {allowed && !unavailable ? <ShieldCheck /> : <Monitor />}
          </div>
          <h2 tabIndex={-1} ref={focusAccessHeading} aria-live="polite">
            {allowed
              ? unavailable
                ? 'Sources still unavailable'
                : 'Screen access detected'
              : 'Allow direct capture'}
          </h2>
          <p role="status">
            {notice ||
              (allowed ? (
                unavailable ? (
                  'macOS reports access but can’t list screens or windows. Quit and reopen Stillcut.'
                ) : (
                  'Try your capture again. If it still fails, quit and reopen Stillcut.'
                )
              ) : (
                <>
                  Turn on <strong>Stillcut</strong> in <strong>Screen &amp; System Audio Recording</strong> to
                  capture directly without the sharing dialog.
                </>
              ))}
          </p>
        </div>
        {allowed ? (
          <button
            type="button"
            className="cr-primary"
            disabled={listing || busy}
            onClick={() => void showSources()}
          >
            {listing ? 'Looking for sources…' : resume ? 'Show sources' : 'Back to Stillcut'}{' '}
            {listing ? <LoaderCircle className="cr-spin" /> : <ArrowRight />}
          </button>
        ) : (
          settings
        )}
        <div className="cr-access-fix">
          <strong>{allowed ? 'Still having trouble?' : 'Already switched on?'}</strong>
          <p>
            macOS may remember an older copy. Select Stillcut in the list, click <b>−</b>, then use <b>+</b>{' '}
            to add this copy. Quit and reopen Stillcut.
          </p>
          {allowed && settings}
          <div className="cr-access-actions">
            <button
              type="button"
              onClick={() =>
                void revealRunningApp().catch(() => setNotice('Look for Stillcut in Applications.'))
              }
            >
              <FolderOpen /> Show this copy in Finder
            </button>
            {(visitedSettings || allowed) && state.canReopen && (
              <button
                type="button"
                disabled={busy || listing}
                onClick={() => void reopenForAccess().catch(error => setNotice(describeError(error)))}
              >
                <RotateCw /> Quit &amp; reopen
              </button>
            )}
          </div>
        </div>
      </div>
      <PickOnce state={state} kind={kind} />
    </section>
  )
}

function focusAccessHeading(element: HTMLHeadingElement | null) {
  element?.focus({ preventScroll: true })
}

export function Message({ error, close, state }: { error: string; close: () => void; state: RecorderState }) {
  const mac = state.caps?.platform === 'macos' && state.native
  const device = /microphone/i.test(error) ? 'microphone' : /camera/i.test(error) ? 'camera' : 'screen'
  const settings =
    mac &&
    (device === 'screen'
      ? /Screen & System Audio|screen recording permission|macOS recording permissions/i.test(error)
      : /allow|System Settings|permission|Privacy & Security/i.test(error))
  const failedVideo = mac && state.failedCapture === 'video'
  const missingSource =
    mac &&
    device === 'screen' &&
    (state.failedScoped ||
      /disconnected|no longer (?:visible|available)|display changed|choose another (?:window|source|display)/i.test(
        error,
      ))
  const retry =
    state.retryCapture &&
    !missingSource &&
    !settings &&
    (state.failedCapture === 'image' || (failedVideo && device === 'screen'))
  return (
    <div className="cr-message" role="alert">
      <CircleAlert size={18} />
      <span>
        {error}
        {state.native &&
          state.caps?.platform !== 'macos' &&
          /ffmpeg|encoder|gdigrab|libx264/i.test(error) && (
            <span className="cr-recover">
              <button
                type="button"
                onClick={() => {
                  state.setPane('encoder')
                  close()
                }}
              >
                Check encoder
              </button>
            </span>
          )}
        {(retry || failedVideo || missingSource || settings) && (
          <span className="cr-recover">
            {missingSource ? (
              <button
                type="button"
                onClick={() => {
                  close()
                  state.setPane('sources')
                }}
              >
                Choose another source
              </button>
            ) : retry ? (
              <button type="button" onClick={state.retryCapture}>
                Try again
              </button>
            ) : null}
            {failedVideo && !retry && !missingSource && (
              <button
                type="button"
                onClick={() => {
                  close()
                  state.setPane('options')
                }}
              >
                Recording options
              </button>
            )}
            {settings && (
              <button
                type="button"
                onClick={() =>
                  void privacySettings(device).catch(() =>
                    state.setError(
                      'Open Privacy & Security in System Settings and check ' +
                        (device === 'screen'
                          ? 'Screen & System Audio Recording'
                          : device === 'microphone'
                            ? 'Microphone'
                            : 'Camera') +
                        '.',
                    ),
                  )
                }
              >
                {device === 'screen'
                  ? 'Open Settings'
                  : device === 'microphone'
                    ? 'Microphone settings'
                    : 'Camera settings'}
              </button>
            )}
          </span>
        )}
      </span>
      <button type="button" className="cr-icon" onClick={close} aria-label="Dismiss">
        <X />
      </button>
    </div>
  )
}

export function SourcePanel({ state }: { state: RecorderState }) {
  const [sources, setSources] = useState<Source[]>()
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [reload, setReload] = useState(0)
  const [preferred, setKind] = useState<'display' | 'window'>(
    state.pane === 'windows' || state.options.source === 'window' ? 'window' : 'display',
  )
  const kind = state.displaysOnly ? 'display' : preferred
  const mac = state.macDesktop
  const listEnabled = !!state.caps
  const includeWindows = mac ? kind === 'window' : !state.displaysOnly
  const search = useRef<HTMLInputElement>(null)
  useEffect(() => {
    let active = true
    setSources(undefined)
    setError('')
    if (!listEnabled) return
    void getSources(includeWindows)
      .then(result => {
        if (active) setSources(result)
      })
      .catch(error => {
        if (active) setError(describeError(error))
      })
    return () => {
      active = false
    }
  }, [reload, listEnabled, includeWindows])

  const list = sources?.filter(
    src => src.kind === kind && src.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  function retry() {
    setReload(i => i + 1)
  }
  const selected = state.screenSource
  if (mac && error === screenAccessError) {
    return (
      <ScreenAccess
        state={state}
        kind={kind}
        close={() => state.setPane('main')}
        resume={async () => {
          const available = await getSources(includeWindows)
          setSources(available)
          setError('')
        }}
      />
    )
  }
  return (
    <section className="cr-panel" aria-label="Choose a source">
      <PanelHeader title="Choose a source" back={() => state.setPane('main')}>
        {listEnabled && (
          <button
            className="cr-icon"
            type="button"
            title="Refresh sources"
            aria-label="Refresh sources"
            disabled={!sources && !error}
            onClick={retry}
          >
            <RotateCw />
          </button>
        )}
      </PanelHeader>
      {state.displaysOnly ? (
        <p className="cr-displays-only">{state.windowHint}</p>
      ) : (
        <ToggleGroup
          className="cr-segment"
          aria-label="Source type"
          value={[kind]}
          onValueChange={([next]) => {
            if (next && next !== kind) {
              setKind(next)
              setQuery('')
            }
          }}
        >
          <span
            className="cr-slide"
            aria-hidden="true"
            style={{ transform: kind === 'window' ? 'translateX(100%)' : 'none' }}
          />
          <Toggle value="display">
            <Monitor /> Displays
          </Toggle>
          <Toggle value="window">
            <AppWindow /> Windows
          </Toggle>
        </ToggleGroup>
      )}
      {listEnabled && kind === 'window' && !error && (
        <label className="cr-search">
          <Search size={16} />
          <input
            ref={search}
            autoFocus
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape' && query) {
                e.preventDefault()
                e.stopPropagation()
                setQuery('')
              }
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && list?.length === 1) {
                e.preventDefault()
                state.select(list[0])
              }
            }}
            placeholder="Find a window"
            aria-label="Find a window"
          />
        </label>
      )}
      {error ? (
        <div className="cr-empty" role="alert">
          <CircleAlert size={23} />
          <p>{error}</p>
          <button type="button" className="cr-secondary" onClick={retry}>
            Try again
          </button>
        </div>
      ) : !list ? (
        <div className="cr-empty">
          <LoaderCircle className="cr-spin" size={22} />
          Looking for sources…
        </div>
      ) : !list.length ? (
        <div className="cr-empty" role="status">
          {query
            ? 'No matching windows.'
            : kind === 'display'
              ? 'No display available.'
              : 'No visible windows found.'}
        </div>
      ) : (
        <div className="cr-source-list">
          {list.map((src, i) => {
            const checked = selected ? src.id === selected.id : src.primary && kind === 'display'
            return (
              <button type="button" key={src.id} onClick={() => state.select(src)} aria-pressed={checked}>
                <span className="cr-source-symbol">{kind === 'display' ? <Monitor /> : <AppWindow />}</span>
                <span>
                  <strong>{src.name || (kind === 'display' ? 'Display ' : 'Window ') + (i + 1)}</strong>
                  <small>
                    {src.width} × {src.height}
                    {src.refreshRate ? ` · ${src.refreshRate} Hz` : ''}
                    {src.primary && kind === 'display' ? ' · Main display' : ''}
                  </small>
                </span>
                {checked ? <Check className="cr-check" /> : <ChevronRight />}
              </button>
            )
          })}
        </div>
      )}
      {mac && <PickOnce state={state} kind={kind} />}
    </section>
  )
}

export function Row({ name, details, children }: { name: string; details?: string; children: ReactNode }) {
  return (
    <div className="cr-option-row">
      <div>
        <strong>{name}</strong>
        {details && <small>{details}</small>}
      </div>
      {children}
    </div>
  )
}

export function Choose({
  name,
  description,
  value,
  onChange,
  children,
}: {
  name: string
  description?: string
  value: string | number
  onChange: (selected: string) => void
  children: ReactNode
}) {
  return (
    <div className="cr-choose">
      <select
        aria-label={name}
        aria-description={description}
        value={value}
        onChange={e => onChange(e.target.value)}
      >
        {children}
      </select>
      <ChevronDown />
    </div>
  )
}

function OverlayCameraInput({ state }: { state: RecorderState }) {
  const [devices, setDevices] = useState<Array<{ id: string; name: string }>>()
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const { options, update } = state
  useEffect(() => {
    let active = true
    setDevices(undefined)
    setError('')
    void getOverlayCameras(state.caps?.platform)
      .then(items => {
        if (!active) return
        setDevices(items)
        if (options.overlayCameraId && !items.some(d => d.id === options.overlayCameraId)) {
          update({ overlayCameraId: '' })
        }
      })
      .catch(e => {
        if (active) setError(describeError(e))
      })
    return () => {
      active = false
    }
  }, [reload])
  if (!devices?.length) {
    const loading = !devices && !error
    return (
      <Row
        name="Camera input"
        details={loading ? 'Finding cameras…' : error || 'No compatible camera found.'}
      >
        {loading ? (
          <LoaderCircle aria-label="Finding cameras" size={16} />
        ) : (
          <button
            type="button"
            className="cr-icon"
            aria-label="Refresh cameras"
            onClick={() => setReload(n => n + 1)}
          >
            <RotateCw />
          </button>
        )}
      </Row>
    )
  }
  return (
    <Row name="Camera input" details="Starts when you record.">
      <Choose
        name="Camera input"
        value={options.overlayCameraId || ''}
        onChange={overlayCameraId => update({ overlayCameraId })}
      >
        <option value="" disabled>
          Choose camera
        </option>
        {devices.map((device, i) => (
          <option value={device.id} key={device.id}>
            {device.name}
            {devices.some(other => other.name === device.name && other.id !== device.id)
              ? ' (' + (i + 1) + ')'
              : ''}
          </option>
        ))}
      </Choose>
    </Row>
  )
}

export function Inputs({ state }: { state: RecorderState }) {
  const { options, update, native, caps } = state
  const [choices, setChoices] = useState<{ id: string; label: string; kind: string }[]>([])
  const [error, setError] = useState('')
  const camera = options.source === 'camera' || (!native && options.bubble)
  const mic = options.mode === 'video' && options.mic
  const nativeMics = native && (caps?.platform === 'macos' || caps?.platform === 'windows')
  useEffect(() => {
    if (!camera && !mic) return
    const media = navigator.mediaDevices
    let generation = 0
    const refresh = async () => {
      const active = ++generation
      try {
        const list = nativeMics
          ? (await getMics()).map((m, i, entries) => ({
              id: m.id,
              label: entries.some(other => other.id !== m.id && other.name === m.name)
                ? m.name + ' (' + (i + 1) + ')'
                : m.name,
              kind: 'audioinput',
            }))
          : !native && media?.enumerateDevices
            ? (await media.enumerateDevices())
                .filter(d => d.deviceId && d.deviceId !== 'default')
                .map(d => ({ id: d.deviceId, label: d.label, kind: d.kind }))
            : []
        if (generation === active) {
          setChoices(list)
          setError('')
        }
      } catch (e) {
        if (generation === active) setError(describeError(e))
      }
    }
    void refresh()
    media?.addEventListener?.('devicechange', refresh)
    return () => {
      generation++
      media?.removeEventListener?.('devicechange', refresh)
    }
  }, [nativeMics, native, camera, mic])
  if (!camera && !mic) return null
  const microphones = choices.filter(d => d.kind === 'audioinput')
  const cameras = choices.filter(d => d.kind === 'videoinput')
  return (
    <>
      {mic && (nativeMics || !native) && (
        <Row name="Microphone input">
          <Choose name="Microphone input" value={options.micId} onChange={micId => update({ micId })}>
            <option value="">{native && caps?.platform === 'windows' ? 'Automatic' : 'Default'}</option>
            {options.micId && !microphones.some(m => m.id === options.micId) && (
              <option value={options.micId} disabled>
                Unavailable microphone
              </option>
            )}
            {microphones.map((m, i) => (
              <option key={m.id} value={m.id}>
                {m.label || 'Mic ' + (i + 1)}
              </option>
            ))}
          </Choose>
        </Row>
      )}
      {camera && (
        <Row name="Camera input">
          <Choose
            name="Camera input"
            value={options.cameraId || options.facing}
            onChange={v =>
              update(v === 'user' || v === 'environment' ? { cameraId: '', facing: v } : { cameraId: v })
            }
          >
            <option value="user">Front / default</option>
            <option value="environment">Rear</option>
            {options.cameraId && !cameras.some(c => c.id === options.cameraId) && (
              <option value={options.cameraId} disabled>
                Unavailable camera
              </option>
            )}
            {cameras.map((c, i) => (
              <option key={c.id} value={c.id}>
                {c.label || 'Camera ' + (i + 1)}
              </option>
            ))}
          </Choose>
        </Row>
      )}
      {error && <small>{error}</small>}
    </>
  )
}

export function OptionsPanel({ state }: { state: RecorderState }) {
  const { options, update, caps, native, rates } = state
  const camera = options.source === 'camera'
  const video = options.mode === 'video'
  const qualityControl = !native || caps?.supportsQuality
  const nativeOverlay = native && video && !!caps?.supportsCameraOverlay
  let rateDetail: string | undefined
  if (options.fps > rates.limit) {
    rateDetail = `Limited to ${rates.limit} fps for this setup.`
  } else if (native && caps?.autoPixelBudget) {
    if (options.source === 'area' && rates.limit > 60) rateDetail = 'Depends on the area you select.'
    else if (!options.fps && rates.auto < rates.limit) rateDetail = 'Auto leaves CPU headroom.'
    else if ((options.fps || rates.auto) > 60) rateDetail = 'If motion stutters, try 60 fps.'
  }
  const toggle = (key: keyof CaptureOptions, name: string, details?: string) => (
    <Row name={name} details={details}>
      <Switch title={name} checked={Boolean(options[key])} onChange={value => update({ [key]: value })} />
    </Row>
  )
  return (
    <section className="cr-panel" aria-label="Capture options">
      <PanelHeader
        title={video ? 'Recording options' : 'Screenshot options'}
        back={() => state.setPane('main')}
      />
      <div className="cr-option-list">
        {nativeOverlay &&
          toggle(
            'bubble',
            'Camera overlay',
            state.caps?.platform === 'macos'
              ? 'Choose a camera for this take. Stillcut adds it after you stop.'
              : 'Add a camera circle to the bottom right for this recording only.',
          )}
        {nativeOverlay && options.bubble && <OverlayCameraInput state={state} />}
        <Row
          name="Start delay"
          details={
            native && video && caps?.platform === 'macos' && options.source !== 'window'
              ? 'One-time display sharing includes a 2-second minimum delay.'
              : undefined
          }
        >
          <Choose name="Start delay" value={options.delay} onChange={v => update({ delay: Number(v) })}>
            {[0, 3, 5, 10].map(s => (
              <option key={s} value={s}>
                {s ? s + ' seconds' : 'None'}
              </option>
            ))}
          </Choose>
        </Row>
        {!video && (
          <Row name="Without auto-upload">
            <Choose
              name="Without auto-upload"
              value={options.result}
              onChange={result => update({ result: result as CaptureOptions['result'] })}
            >
              <option value="edit">Open editor</option>
              <option value="copy">Copy image</option>
              <option value="save">Save image</option>
            </Choose>
          </Row>
        )}
        {options.source === 'area' && (
          <>
            {!video &&
              !state.autoUpload &&
              toggle('quickCopy', 'Copy on release', 'Drag to copy instantly. Hold Shift to mark up first.')}
            {toggle('magnifier', 'Pixel magnifier')}
            {toggle('crosshair', 'Crosshair guides')}
            {toggle('dimensions', 'Show selection size')}
          </>
        )}
        {(video || camera) && (
          <Row
            name="Resolution"
            details={
              video && !qualityControl && caps?.platform === 'macos'
                ? 'H.264 · Set quality on export.'
                : undefined
            }
          >
            <Choose name="Resolution" value={options.height} onChange={v => update({ height: Number(v) })}>
              {[720, 1080, 1440, 2160].map(h => (
                <option key={h} value={h}>
                  {h === 2160 ? '4K' : h + 'p'}
                </option>
              ))}
            </Choose>
          </Row>
        )}
        {video && (
          <Row name="Frame rate" details={rateDetail}>
            <Choose
              name="Frame rate"
              description={rateDetail}
              value={options.fps}
              onChange={v => update({ fps: Number(v) })}
            >
              {rateChoices(rates.limit, options.fps).map(fps => (
                <option key={fps} value={fps} disabled={fps > rates.limit}>
                  {fps ? `${fps} fps` : `Auto · up to ${rates.auto} fps`}
                </option>
              ))}
            </Choose>
          </Row>
        )}
        {video && qualityControl && (
          <Row name="Video quality">
            <Choose
              name="Video quality"
              value={options.quality}
              onChange={quality => update({ quality: quality as CaptureOptions['quality'] })}
            >
              {Object.entries(qualities).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </Choose>
          </Row>
        )}
        {video &&
          !camera &&
          caps?.supportsCursorToggle !== false &&
          !(options.trackCursor && (options.source === 'display' || options.source === 'area')) &&
          toggle('cursor', 'Show cursor', native ? undefined : 'Some browsers always show it.')}
        {video &&
          (options.source === 'display' || options.source === 'area') &&
          caps?.supportsCursorPath &&
          toggle(
            'trackCursor',
            'Editable cursor',
            'Keep pointer positions in the project instead of the video.',
          )}
        {video &&
          (options.source === 'display' || options.source === 'area') &&
          caps?.supportsClickPoints &&
          toggle('trackClicks', 'Highlight clicks', 'Keep click locations for animated rings.')}
        {video &&
          (options.source === 'display' || options.source === 'area') &&
          !!caps?.supportsAutoZoom &&
          toggle('autoZoom', 'Zoom on click', 'Create editable zooms from click locations.')}
        {video && (
          <button type="button" className="cr-picker cr-fx-link" onClick={() => state.setPane('effects')}>
            <strong>Recording effects</strong>
            <small>Motion, cursor and audio</small>
            <ChevronRight />
          </button>
        )}
        {video && (native ? caps?.supportsMic : supportsCamera()) && toggle('mic', 'Microphone')}
        {video &&
          !camera &&
          (!native || caps?.supportsSystemAudio) &&
          toggle(
            'systemAudio',
            'System audio',
            caps?.platform === 'windows'
              ? 'Includes all apps and notifications on the default output, even for one window.'
              : native
                ? undefined
                : 'Enable sound in the sharing prompt.',
          )}
        {video &&
          !camera &&
          !native &&
          supportsCamera() &&
          toggle('bubble', 'Camera overlay', 'Add your camera to the bottom right.')}
        <Inputs state={state} />
        {native && video && caps && caps.platform !== 'macos' && (
          <button type="button" className="cr-picker cr-fx-link" onClick={() => state.setPane('encoder')}>
            <strong>Screen recorder setup</strong>
            <small>
              {caps.platform === 'windows' ? 'Set up or choose FFmpeg' : 'Check or locate FFmpeg'}
            </small>
            <ChevronRight />
          </button>
        )}
      </div>
      <button
        type="button"
        className="cr-primary"
        disabled={nativeOverlay && options.bubble && !options.overlayCameraId}
        onClick={() => state.setPane('main')}
      >
        Done <ArrowRight />
      </button>
    </section>
  )
}
