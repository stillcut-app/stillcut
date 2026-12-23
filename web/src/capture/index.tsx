import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  AppWindow,
  Camera,
  ChevronDown,
  ChevronRight,
  CircleStop,
  Clock3,
  CloudUpload,
  FolderOpen,
  GripVertical,
  History,
  ImagePlus,
  LoaderCircle,
  Mic,
  MicOff,
  Monitor,
  MousePointer2,
  Pause,
  Play,
  RotateCw,
  Scan,
  ScanLine,
  Settings,
  SlidersHorizontal,
  Square,
  Trash2,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  ScanSearch,
  SlidersVertical,
  X,
} from 'lucide-react'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { mac, shortcutKeys, shortcutLabel } from '../platform'
import { useShortcuts } from '../ui'
import { useReplaying } from './replay'
import { ReplayPanel, ReplayOptions } from './ReplayPanel'
import { useRecorder } from './controller'
import type { RecorderState } from './controller'
import { sourcePreview } from './native'
import { Choose, Message, OptionsPanel, ScreenAccess, SourcePanel, Switch } from './Panels'
import { RegionPicker } from './RegionPicker'
import { canRecord, describeError, screenAccessError, supportsCamera } from './web'
import type { RecorderProps, SourceKind } from './types'
const EffectsPanel = lazy(() => import('./RecordingPanel'))
const EncoderSetup = lazy(() => import('./EncoderSetup'))
import './recorder.css'

export type { CaptureResult, RecorderProps } from './types'

const sources = [
  ['display', 'Display', Monitor],
  ['window', 'Window', AppWindow],
  ['area', 'Area', Scan],
  ['camera', 'Camera', Video],
] as const

const sourceNames: Record<SourceKind, string> = {
  display: 'screen',
  window: 'window',
  area: 'area',
  camera: 'camera',
}
function time(seconds: number) {
  const mm = Math.floor(seconds / 60),
    ss = Math.floor(seconds % 60)
  return String(mm).padStart(2, '0') + ':' + String(ss).padStart(2, '0')
}

function Stream({ stream, mirror = false }: { stream: MediaStream; mirror?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const player = ref.current!
    player.srcObject = stream
    void player.play().catch(() => undefined)
    return () => {
      player.pause()
      player.srcObject = null
    }
  }, [stream])
  return <video muted playsInline ref={ref} style={mirror ? { transform: 'scaleX(-1)' } : undefined} />
}

function IconButton({
  title,
  description,
  children,
  onClick,
  pressed,
  disabled = false,
}: {
  title: string
  description?: string
  children: ReactNode
  onClick: () => void
  pressed?: boolean
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      className="cr-icon"
      onClick={onClick}
      aria-label={title}
      aria-description={description}
      aria-pressed={pressed}
      title={description ? title + ' · ' + description : title}
      disabled={disabled}
    >
      {children}
    </button>
  )
}

function Header({ props, state }: { props: RecorderProps; state: RecorderState }) {
  const nativeMac = props.desktop && mac
  function go(cb: () => void) {
    const done = state.dropPreview()
    if (props.desktop) void done.then(cb)
    else cb()
  }
  return (
    <header className={'cr-head' + (nativeMac ? ' cr-mac' : '')} data-tauri-drag-region="">
      <div className="cr-brand" data-tauri-drag-region="">
        <img src="/stillcut.svg" alt="" draggable={false} />
        Stillcut
      </div>
      <div className="cr-head-tools">
        <IconButton title="Import a file" onClick={() => go(props.onImport)}>
          <ImagePlus />
        </IconButton>
        <IconButton title="Library" onClick={() => go(props.onLibrary)}>
          <FolderOpen />
        </IconButton>
        <IconButton title="Settings" onClick={() => go(props.onSettings)}>
          <Settings />
        </IconButton>
        {!props.desktop && (
          <IconButton title="Close" onClick={() => go(props.onClose)}>
            <X />
          </IconButton>
        )}
      </div>
    </header>
  )
}

// A small illustration describes the capture type without suggesting that
// the app can see a display, window or camera before the user chooses one.
function Illustration({ source }: { source: SourceKind }) {
  if (source === 'camera')
    return (
      <span aria-hidden="true" className="cr-art cr-art-camera">
        <i>
          <span />
        </i>
      </span>
    )
  return (
    <span aria-hidden="true" className={'cr-art cr-art-' + source}>
      <span className="cr-art-frame">
        {source === 'window' && (
          <span className="cr-window-bar">
            <i />
            <i />
            <i />
          </span>
        )}
        <img className="cr-preview-image" loading="eager" src="/glacier.svg" alt="" draggable={false} />
        {source === 'area' && (
          <span className="cr-selection">
            <i />
            <i />
            <i />
            <i />
            <MousePointer2 />
          </span>
        )}
      </span>
    </span>
  )
}

function recordingHint({ native, options, caps }: RecorderState) {
  if (!native || options.mode !== 'video') return
  if (caps?.wayland) return 'Reopen Stillcut to pause or stop recording.'
  if (caps ? caps.platform === 'macos' : mac) return 'Stop recording to open the editor.'
}

function Preview({ state }: { state: RecorderState }) {
  const { native, options, preview, screenSource, waiting, enablePreview } = state
  const camera = options.source === 'camera',
    windowMode = options.source === 'window'
  const [thumb, setThumb] = useState<{ id: string; data: string }>()
  const [fetching, setFetching] = useState(false)
  // An extra still can open a permission dialog on macOS and Wayland.
  // Returning from Settings, a cancelled picker or a failed capture must
  // never take another screenshot in the background.
  const [request, setRequest] = useState<{ source: typeof screenSource }>()
  const manual = !!state.caps?.wayland || state.caps?.platform === 'macos'
  const previewRequested = !!state.caps && (!manual || request?.source === screenSource)
  useEffect(() => setRequest(undefined), [native, screenSource])
  useEffect(() => {
    let live = true
    if (native && previewRequested && screenSource && !screenSource.id.startsWith('picker:')) {
      setFetching(true)
      void sourcePreview(screenSource.id)
        .then(result => {
          if (live) setThumb({ id: screenSource.id, data: result })
        })
        .catch(e => {
          if (live) state.setError(describeError(e))
        })
        .finally(() => {
          if (live) setFetching(false)
        })
    } else {
      setFetching(false)
      setThumb(undefined)
    }
    return () => {
      live = false
    }
  }, [native, screenSource, request, previewRequested])
  const title = waiting
    ? 'Cancel preview'
    : preview
      ? 'Stop preview'
      : native
        ? screenSource?.name ||
          (windowMode ? 'Choose a window' : state.chooseDisplay ? 'Choose a display' : 'Main display')
        : camera
          ? 'Preview camera'
          : windowMode
            ? 'Preview window'
            : 'Preview screen'
  const name =
    native && title !== 'Choose a window' && !state.chooseDisplay
      ? title + ', ' + (windowMode ? 'choose a window' : 'choose display')
      : title
  const image = native && thumb && thumb.id === screenSource?.id ? thumb.data : ''
  const hasPreview = Boolean(preview || image)
  const reopen = recordingHint(state)
  return (
    <div className={'cr-preview' + (hasPreview ? ' cr-has-preview' : '') + (reopen ? ' cr-reopen' : '')}>
      <button
        className="cr-choose-source"
        type="button"
        aria-label={name}
        title={name}
        onClick={() => void enablePreview()}
      >
        <span className="cr-stage">
          {preview ? (
            <Stream stream={preview.input} mirror={camera && options.facing === 'user'} />
          ) : image ? (
            <img className="cr-preview-image" loading="eager" src={image} alt="" draggable={false} />
          ) : (
            <Illustration key={options.source} source={options.source} />
          )}
          {preview && (
            <span className="cr-preview-live">
              <i />
              Live
            </span>
          )}
          {image && <span className="cr-preview-live">Preview</span>}
        </span>
        <span className="cr-preview-foot">
          {waiting || fetching ? <LoaderCircle className="cr-spin" /> : preview ? <CircleStop /> : null}
          <span>{title}</span>
          {native ? <ChevronDown /> : !waiting && !preview ? <ChevronRight /> : null}
        </span>
      </button>
      {native && screenSource && !screenSource.id.startsWith('picker:') && (
        <button
          className="cr-refresh"
          type="button"
          aria-label={manual && !image ? 'Show preview' : 'Refresh preview'}
          title={manual && !image ? 'Show preview' : 'Refresh preview'}
          disabled={fetching}
          onClick={() => setRequest({ source: screenSource })}
        >
          <RotateCw />
        </button>
      )}
      {reopen && (
        <span id="recording-controls-hint" className="cr-reopen-hint">
          {reopen}
        </span>
      )}
    </div>
  )
}

function SourceButtons({ state }: { state: RecorderState }) {
  const { native, options, cameraOnly } = state
  if (cameraOnly)
    return (
      <button
        type="button"
        className="cr-import-row"
        onClick={() =>
          state.update({ facing: options.facing === 'environment' ? 'user' : 'environment', cameraId: '' })
        }
      >
        <RotateCw /> Switch to {options.facing === 'user' ? 'rear' : 'front'} camera
      </button>
    )
  return (
    <ToggleGroup className="cr-sources" aria-label="Capture source" value={[options.source]}>
      <span
        className="cr-source-track"
        aria-hidden="true"
        style={{ transform: 'translateX(' + sources.findIndex(s => s[0] === options.source) * 100 + '%)' }}
      />
      {sources.map(([id, label, Icon]) => (
        <Toggle
          key={id}
          value={id}
          disabled={(id === 'camera' && !supportsCamera()) || (id === 'window' && state.displaysOnly)}
          title={id === 'window' && state.displaysOnly ? state.windowHint : undefined}
          onClick={() => {
            const open = state.options.source === id
            if (id === 'window' && (native || state.caps)) {
              // Commit the source only once a window is picked. Back and
              // Escape keep the previous display, area or camera selected.
              void state.dropPreview()
              state.setPane('windows')
            } else if (!open) state.update({ source: id })
            else if (native) state.setPane('sources')
          }}
        >
          <Icon />
          {label}
        </Toggle>
      ))}
    </ToggleGroup>
  )
}

function QuickControls({ state }: { state: RecorderState }) {
  const { native, options, update, caps } = state
  const video = options.mode === 'video',
    camera = options.source === 'camera'
  const mic = !native ? supportsCamera() : caps?.supportsMic
  const sound = !camera && (!native || caps?.supportsSystemAudio)
  const bubble = !camera && (native ? !!caps?.supportsCameraOverlay : supportsCamera())
  const resolution = options.height === 2160 ? '4K' : options.height + 'p'
  const rate = options.fps
    ? Math.min(options.fps, state.rates.limit) + ' fps'
    : 'Up to ' + state.rates.auto + ' fps'
  return (
    <div className="cr-quick">
      {video ? (
        <div className="cr-inputs">
          {mic && (
            <IconButton
              title={options.mic ? 'Mute microphone' : 'Enable microphone'}
              pressed={options.mic}
              onClick={() => update({ mic: !options.mic })}
            >
              {options.mic ? <Mic /> : <MicOff />}
            </IconButton>
          )}
          {sound && (
            <IconButton
              title={options.systemAudio ? 'Mute system audio' : 'Enable system audio'}
              description={
                caps?.platform === 'windows'
                  ? 'Includes all apps and notifications on your default output.'
                  : undefined
              }
              pressed={options.systemAudio}
              onClick={() => update({ systemAudio: !options.systemAudio })}
            >
              {options.systemAudio ? <Volume2 /> : <VolumeX />}
            </IconButton>
          )}
          {bubble && (
            <IconButton
              title={options.bubble ? 'Remove camera overlay' : 'Add camera overlay'}
              pressed={options.bubble}
              onClick={() => {
                if (native && !options.bubble) {
                  update({ bubble: true, overlayCameraId: '' })
                  state.setPane('options')
                } else update({ bubble: !options.bubble })
              }}
            >
              {options.bubble ? <Video /> : <VideoOff />}
            </IconButton>
          )}
          {(options.delay > 0 || (!mic && !sound && !bubble)) && (
            <div className="cr-quick-timer">
              <Clock3 />
              <Choose
                name="Recording delay"
                value={options.delay}
                onChange={v => update({ delay: Number(v) })}
              >
                {[0, 3, 5, 10].map(s => (
                  <option key={s} value={s}>
                    {s ? s + 's' : 'Off'}
                  </option>
                ))}
              </Choose>
            </div>
          )}
        </div>
      ) : (
        <div className="cr-quick-timer">
          <Clock3 />
          <Choose name="Capture delay" value={options.delay} onChange={v => update({ delay: Number(v) })}>
            {[0, 3, 5, 10].map(s => (
              <option key={s} value={s}>
                {s ? s + 's timer' : 'No timer'}
              </option>
            ))}
          </Choose>
        </div>
      )}
      <button
        className="cr-more"
        type="button"
        onClick={() => state.setPane('options')}
        aria-label={video ? `Recording options, ${resolution} ${rate}` : 'Screenshot options'}
      >
        {video ? (
          <span>
            <span className="cr-resolution">
              {resolution} <i />{' '}
            </span>
            {rate}
          </span>
        ) : (
          <span>Options</span>
        )}
        <SlidersHorizontal />
      </button>
    </div>
  )
}

function Launcher({ props, state }: { props: RecorderProps; state: RecorderState }) {
  const { options, screenSource, waiting, cameraOnly } = state
  const { replayView } = state
  const replayLive = useReplaying()
  const shortcuts = useShortcuts()
  const video = options.mode === 'video',
    camera = options.source === 'camera'
  const selectedMode = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const button = selectedMode.current
    const dialog = button?.closest('dialog')
    if (!button || !dialog) return
    // Let showModal focus the selected mode. On return from a subpanel
    // the dialog is already open and its previously focused control is gone.
    if (dialog.open) button.focus({ preventScroll: true })
    else button.autofocus = true
  }, [])
  const unsupported = (!state.native && video && !canRecord()) || (camera && !supportsCamera())
  const selectWindow = state.native && options.source === 'window' && !screenSource
  const overlay = state.native && video && options.bubble
  const canZoom =
    state.native &&
    video &&
    (options.source === 'display' || options.source === 'area') &&
    !!state.caps?.supportsAutoZoom
  const label =
    overlay && !options.overlayCameraId
      ? 'Choose a camera'
      : state.chooseDisplay
        ? 'Choose a display'
        : selectWindow
          ? 'Choose a window'
          : camera
            ? video
              ? 'Record camera'
              : 'Take photo'
            : video
              ? 'Record ' + sourceNames[options.source] + (overlay ? ' + camera' : '')
              : options.source === 'area'
                ? 'Select area'
                : 'Capture ' + sourceNames[options.source]
  const action = video ? 'record' : options.source === 'display' ? 'display' : 'screenshot'
  const hotkey =
    props.desktop &&
    !unsupported &&
    !overlay &&
    !state.chooseDisplay &&
    !selectWindow &&
    ((!video && (options.source === 'area' || options.source === 'display')) ||
      (video && !camera && !replayLive)) &&
    shortcutLabel(shortcuts, action)
  const shortcutHint = hotkey
    ? (shortcuts?.[action]?.global === false ? 'With Stillcut in front · ' : '') + hotkey
    : undefined
  return (
    <div
      className={
        'cr-launch' +
        (replayView ? ' cr-with-replay' : video && !unsupported && !cameraOnly ? ' cr-with-fx' : '')
      }
    >
      <Header props={props} state={state} />
      <ToggleGroup
        className={'cr-segment' + (props.desktop ? ' cr-modes' : '')}
        aria-label="Capture mode"
        value={[replayView ? 'replay' : options.mode]}
        onValueChange={([mode]) => {
          if (mode) state.switchMode(mode)
        }}
      >
        <span
          className="cr-slide"
          aria-hidden="true"
          style={{ transform: replayView ? 'translateX(200%)' : video ? 'translateX(100%)' : 'none' }}
        />
        <Toggle value="image" ref={video || replayView ? undefined : selectedMode}>
          <ScanLine />
          Screenshot
        </Toggle>
        <Toggle value="video" ref={video && !replayView ? selectedMode : undefined}>
          <Video />
          Record
        </Toggle>
        {props.desktop && (
          <Toggle
            value="replay"
            ref={replayView ? selectedMode : undefined}
            aria-description={replayLive ? 'Instant replay is on' : undefined}
          >
            {replayLive ? <i className="rp-live" aria-hidden="true" /> : <History />} Replay
          </Toggle>
        )}
      </ToggleGroup>
      {replayView ? (
        <ReplayPanel state={state} />
      ) : (
        <>
          {cameraOnly && !unsupported ? (
            <button
              className="cr-mobile-import"
              type="button"
              onClick={() => {
                state.dropPreview()
                props.onImport()
              }}
            >
              <ImagePlus />
              <span>Import {video ? 'screen recording' : 'screenshot'}</span>
              <ChevronRight />
            </button>
          ) : null}
          {cameraOnly && unsupported ? (
            <div className="cr-empty cr-import-only">
              <ImagePlus size={32} />
              <p>Choose an existing {video ? 'recording' : 'screenshot'} from this device.</p>
            </div>
          ) : (
            <>
              <Preview state={state} />
              <SourceButtons state={state} />
              <QuickControls state={state} />
              {video && !unsupported && !cameraOnly && (
                <div className="cr-upload cr-effects-row">
                  <span className="cr-upload-symbol">{canZoom ? <ScanSearch /> : <SlidersVertical />}</span>
                  <button
                    type="button"
                    className="cr-open-fx"
                    title="Adjust recording effects"
                    onClick={() => state.setPane('effects')}
                  >
                    <strong>{canZoom ? 'Zoom on click' : 'Recording effects'}</strong>
                    <span>
                      {canZoom && options.autoZoom ? (options.effects?.zoom ?? 1.75) + '×' : 'Adjust'}{' '}
                      <ChevronRight />
                    </span>
                  </button>
                  {canZoom && (
                    <Switch
                      title="Zoom on click"
                      checked={options.autoZoom}
                      onChange={autoZoom => state.update({ autoZoom })}
                    />
                  )}
                </div>
              )}
            </>
          )}
          <div className="cr-upload">
            <span className="cr-upload-symbol">
              <CloudUpload />
            </span>
            <div>
              <strong>Auto-upload</strong>
              {props.autoUpload && <small>Anyone with the link can view</small>}
            </div>
            <Switch title="Auto-upload" checked={props.autoUpload} onChange={props.onAutoUpload} />
          </div>
          <button
            className="cr-primary"
            type="button"
            title={shortcutHint}
            aria-description={shortcutHint}
            aria-describedby={recordingHint(state) ? 'recording-controls-hint' : undefined}
            onClick={() =>
              unsupported
                ? props.onImport()
                : video && replayLive
                  ? state.switchMode('replay')
                  : state.begin()
            }
            disabled={waiting}
          >
            {unsupported ? (
              <ImagePlus />
            ) : video ? (
              replayLive ? (
                <History />
              ) : (
                <span className="cr-circle" />
              )
            ) : (
              <Camera />
            )}
            {unsupported ? 'Choose a file' : video && replayLive ? 'Manage active replay' : label}
            {hotkey && (
              <kbd aria-hidden="true" className={hotkey.length > 10 ? 'cr-long-key' : ''}>
                {hotkey}
              </kbd>
            )}
          </button>
        </>
      )}
    </div>
  )
}

function LiveView({ state, props }: { state: RecorderState; props: RecorderProps }) {
  const { discarding, setDiscarding, phase, warning, control, paused, pausing, nativeBar, elapsed } = state
  const live = phase === 'live'
  const overlayFinishing = !live && state.caps?.platform === 'macos' && state.options.bubble && state.native
  const remain = Math.max(0, props.maxSeconds - elapsed)
  const compact = nativeBar && (live || phase === 'finishing')
  if (compact && !live) {
    // Keep this state centered both in the floating strip and when the
    // native window expands to editor size. The timer has already stopped.
    return (
      <div className="cr-finalizing" data-tauri-drag-region="" role="status">
        <LoaderCircle className="cr-spin" size={16} aria-hidden />
        {overlayFinishing ? 'Finishing camera overlay…' : 'Finishing recording…'}
      </div>
    )
  }
  if (compact) {
    return (
      <div className="cr-native-timer" data-tauri-drag-region="" role="group" aria-label="Recording controls">
        <span className="cr-grip" data-tauri-drag-region="">
          <GripVertical />
        </span>
        {discarding ? (
          <>
            <span>Discard?</span>
            <button type="button" className="cr-timer-keep" onClick={() => setDiscarding(false)}>
              Keep
            </button>
            <button type="button" className="cr-timer-stop" onClick={() => void state.stop(true)}>
              Discard
            </button>
          </>
        ) : (
          <>
            <div
              role="timer"
              aria-label={paused ? 'Recording paused' : 'Recording time'}
              className={'cr-elapsed' + (paused ? ' cr-paused' : '')}
              data-tauri-drag-region=""
            >
              <i />
              {time(elapsed)}
            </div>
            {control?.pause && (
              <IconButton
                title={paused ? 'Resume' : 'Pause'}
                disabled={pausing}
                onClick={() => void state.pause()}
              >
                {pausing ? <LoaderCircle className="cr-spin" /> : paused ? <Play /> : <Pause />}
              </IconButton>
            )}
            <IconButton title="Discard recording" onClick={() => setDiscarding(true)}>
              <Trash2 />
            </IconButton>
            <button type="button" className="cr-timer-stop" onClick={() => void state.stop()}>
              <Square fill="currentColor" />
              Stop
            </button>
          </>
        )}
      </div>
    )
  }
  return (
    <section className="cr-live" aria-label="Recording controls">
      <div className="cr-live-preview">
        {control?.preview ? <Stream stream={control.preview} /> : <Monitor aria-hidden="true" size={40} />}
        <span>
          {overlayFinishing
            ? 'Finishing camera overlay…'
            : !live
              ? 'Saving recording…'
              : paused
                ? 'Paused'
                : state.native && state.options.bubble
                  ? 'Recording with camera'
                  : 'Recording'}
        </span>
      </div>
      <div
        role="timer"
        aria-label={paused ? 'Recording paused' : 'Recording time'}
        className={'cr-time' + (paused ? ' cr-paused' : '')}
      >
        <i />
        {time(elapsed)}
      </div>
      <p role={warning ? 'status' : undefined}>
        {warning || (remain < 60 ? time(remain) + ' remaining' : 'Limit ' + time(props.maxSeconds))}
      </p>
      {discarding ? (
        <div className="cr-end-actions">
          <button type="button" className="cr-secondary" onClick={() => setDiscarding(false)}>
            Keep recording
          </button>
          <button type="button" className="cr-danger" onClick={() => void state.stop(true)}>
            <Trash2 /> Discard
          </button>
        </div>
      ) : (
        <div className="cr-end-actions">
          <IconButton title="Discard recording" onClick={() => setDiscarding(true)} disabled={!live}>
            <Trash2 />
          </IconButton>
          {control?.pause && (
            <button
              type="button"
              className="cr-secondary"
              disabled={!live || pausing}
              onClick={() => void state.pause()}
            >
              {paused ? <Play /> : <Pause />}
              {paused ? 'Resume' : 'Pause'}
            </button>
          )}
          <button type="button" className="cr-primary" onClick={() => void state.stop()} disabled={!live}>
            <Square fill="currentColor" />
            {live ? 'Stop' : 'Saving'}
          </button>
        </div>
      )}
    </section>
  )
}

function Transition({ state }: { state: RecorderState }) {
  const { phase, countdown } = state
  const shortcuts = useShortcuts()
  const waiting = phase === 'countdown'
  const macPicker =
    state.native &&
    state.macDesktop &&
    state.areaSource?.startsWith('picker:') &&
    (phase === 'requesting' || phase === 'starting' || phase === 'cancelling')
  const [delayed, setDelayed] = useState(false)
  useEffect(() => {
    if (!macPicker) return
    const timer = window.setTimeout(() => setDelayed(true), 500)
    return () => clearTimeout(timer)
  }, [macPicker])
  if (phase === 'starting' && state.pickerSeconds) {
    // macOS may cover the floating controls on this display. Explain where
    // to stop before the native process puts away the launch window.
    const binding = shortcuts?.record.global ? shortcutLabel(shortcuts, 'record') : ''
    return (
      <div className="cr-transition cr-picker-countdown">
        <div className="cr-countdown-time" role="status" aria-atomic="true">
          <span>Recording starts in</span>
          <strong>{state.pickerSeconds}</strong>
        </div>
        <div className="cr-countdown-guide">
          <span className="cr-menu-clock" aria-hidden="true">
            <i /> 00:00
          </span>
          <p>
            Choose <b>Stop recording</b> from the menu bar timer to open the editor.
          </p>
          {binding && (
            <span className="cr-countdown-key">
              Or press <kbd aria-label={shortcutKeys(shortcuts, 'record', true).join(' + ')}>{binding}</kbd>
            </span>
          )}
        </div>
        <button
          type="button"
          className="cr-secondary"
          aria-keyshortcuts="Escape"
          onClick={() => state.cancel()}
        >
          Cancel
        </button>
      </div>
    )
  }
  return (
    <div className="cr-transition" role="status">
      {waiting ? <strong>{countdown}</strong> : <LoaderCircle className="cr-spin" size={28} />}
      <span>
        {waiting
          ? state.options.mode === 'video'
            ? 'Recording starts soon'
            : 'Capturing soon'
          : phase === 'starting'
            ? state.native && state.options.bubble
              ? 'Starting screen and camera…'
              : 'Starting recording…'
            : phase === 'cancelling'
              ? 'Cancelling…'
              : 'Preparing your capture…'}
      </span>
      {macPicker && delayed && !state.pickerConfirmed && (
        <small>
          {phase === 'cancelling'
            ? 'If the macOS picker is still open, press Esc there to close it.'
            : 'Choose one ' +
              (state.options.source === 'window' ? 'window' : 'display') +
              ' or press Esc to cancel.'}
        </small>
      )}
      {phase !== 'cancelling' && (
        <button type="button" className="cr-secondary" onClick={() => state.cancel()}>
          Cancel
        </button>
      )}
    </div>
  )
}

export function Recorder(props: RecorderProps) {
  const state = useRecorder(props)
  const { phase, pane, still, options, error, nativeBar } = state
  const recording = phase === 'live' || phase === 'finishing'
  const needsAccess = state.native && state.macDesktop && phase === 'idle' && error === screenAccessError
  return (
    <div
      data-mac-titlebar={
        props.desktop && (state.caps?.platform === 'macos' || (!state.caps && mac)) ? '' : undefined
      }
      className={
        'sc-recorder' +
        (props.desktop ? ' cr-desktop' : '') +
        (nativeBar && recording ? ' cr-compact' : '') +
        (state.cameraOnly ? ' cr-mobile' : '')
      }
    >
      {phase === 'region' && still ? (
        <RegionPicker
          native={state.native}
          src={still}
          video={options.mode === 'video'}
          autoUpload={props.autoUpload}
          result={options.result}
          areaSource={state.areaSource}
          magnifier={options.magnifier}
          onMagnifier={magnifier => state.update({ magnifier })}
          quickCopy={!!options.quickCopy && !props.autoUpload && options.mode === 'image'}
          crosshair={options.crosshair}
          dimensionsVisible={options.dimensions}
          onCancel={() => state.cancel()}
          onFrameReady={state.revealStill}
          onDone={state.acceptRegion}
          onError={state.cancel}
        />
      ) : recording ? (
        <LiveView state={state} props={props} />
      ) : phase !== 'idle' ? (
        <Transition state={state} />
      ) : needsAccess ? (
        <ScreenAccess
          state={state}
          kind={!state.displaysOnly && options.source === 'window' ? 'window' : 'display'}
          close={() => state.setError('')}
        />
      ) : pane === 'sources' || pane === 'windows' ? (
        <SourcePanel state={state} />
      ) : pane === 'options' ? (
        <OptionsPanel state={state} />
      ) : pane === 'replayOptions' ? (
        <ReplayOptions state={state} />
      ) : pane === 'encoder' && state.caps && state.caps.platform !== 'macos' ? (
        <Suspense
          fallback={
            <div className="cr-empty" role="status">
              <LoaderCircle className="cr-spin" />
              Opening encoder setup…
            </div>
          }
        >
          <EncoderSetup platform={state.caps.platform} close={() => state.setPane('main')} />
        </Suspense>
      ) : pane === 'effects' ? (
        <Suspense
          fallback={
            <div className="cr-empty" role="status">
              <LoaderCircle className="cr-spin" />
              Opening effects…
            </div>
          }
        >
          <EffectsPanel state={state} />
        </Suspense>
      ) : (
        <Launcher props={props} state={state} />
      )}
      {error && !needsAccess && <Message error={error} state={state} close={() => state.setError('')} />}
    </div>
  )
}
