import { memo, useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronRight,
  CircleStop,
  History,
  LoaderCircle,
  LockKeyhole,
  Mic,
  MicOff,
  Monitor,
  Save,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { fmtBytes, shortcutLabel } from '../platform'
import { useShortcuts } from '../ui'
import { checkEncoder } from './native'
import { describeError } from './web'
import { Choose, Inputs, PanelHeader, Row, Switch } from './Panels'
import { qualities, rateChoices, rateLimits } from './recording'
import {
  lengths,
  sizes,
  useReplayStatus,
  saveReplay,
  startReplay,
  stopReplay,
  type ReplaySetup,
} from './replay'
import type { RecorderState } from './controller'
import './replay.css'

function amount(seconds: number) {
  return seconds >= 60 && seconds % 60 === 0 ? seconds / 60 + ' min' : seconds + 's'
}
function size(height: number) {
  return height === 2160 ? '4K' : height + 'p'
}

export function ReplayOptions({ state }: { state: RecorderState }) {
  const {
    caps,
    replay: { values, change },
  } = state
  const rates = rateLimits(true, values.height, caps, state.screenSource)
  const back = () => state.setPane('main')
  function toggle(key: 'cursor' | 'systemAudio' | 'mic', title: string, details?: string) {
    return (
      <Row name={title} details={details}>
        <Switch title={title} checked={values[key]} onChange={v => change({ [key]: v })} />
      </Row>
    )
  }
  return (
    <section className="cr-panel" aria-label="Instant replay options">
      <PanelHeader title="Replay options" back={back} />
      <div className="cr-option-list">
        <Row name="Resolution">
          <Choose
            name="Replay resolution"
            value={values.height}
            onChange={v => change({ height: Number(v) })}
          >
            {sizes.map(h => (
              <option key={h} value={h}>
                {size(h)}
              </option>
            ))}
          </Choose>
        </Row>
        <Row name="Frame rate" details={'Up to ' + rates.limit + ' fps on this display'}>
          <Choose name="Replay frame rate" value={values.fps} onChange={v => change({ fps: Number(v) })}>
            {rateChoices(rates.limit, values.fps).map(f => (
              <option key={f} value={f}>
                {f ? f + ' fps' : 'Auto · ' + rates.auto + ' fps'}
              </option>
            ))}
          </Choose>
        </Row>
        {caps?.supportsQuality && (
          <Row name="Video quality">
            <Choose
              name="Replay quality"
              value={values.quality}
              onChange={v => change({ quality: v as ReplaySetup['quality'] })}
            >
              {Object.entries(qualities).map(([v, name]) => (
                <option key={v} value={v}>
                  {name}
                </option>
              ))}
            </Choose>
          </Row>
        )}
        {caps?.supportsCursorToggle && toggle('cursor', 'Show cursor')}
        {caps?.supportsSystemAudio &&
          toggle('systemAudio', 'System audio', 'Includes other apps and notifications.')}
        {caps?.supportsMic && toggle('mic', 'Microphone')}
        {caps?.supportsMic && values.mic && (
          <Inputs
            state={{
              ...state,
              native: true,
              options: {
                ...state.options,
                source: 'display',
                mode: 'video',
                bubble: false,
                mic: true,
                micId: values.microphoneId || '',
              },
              update: p => change({ microphoneId: p.micId || null }),
            }}
          />
        )}
        <p className="rp-about">
          Replay keeps up to 512 MiB of recent video on this device. High frame rates and larger displays can
          shorten the available history.
        </p>
      </div>
      <button type="button" className="cr-primary" onClick={back}>
        Done <ArrowRight />
      </button>
    </section>
  )
}

const Ticks = memo(function Ticks() {
  return Array.from({ length: 60 }, (_, i) => (
    <path
      key={i}
      d={i % 5 === 0 ? 'M55 10v6' : 'M55 10v2.5'}
      stroke="currentColor"
      opacity={i % 5 === 0 ? 0.85 : 0.45}
      strokeWidth={i % 5 === 0 ? 1.6 : 1.1}
      transform={'rotate(' + i * 6 + ' 55 55)'}
    />
  ))
})

function Clock({ available, seconds, on }: { available: number; seconds: number; on: boolean }) {
  const buffered = Math.min(seconds, Math.max(0, on ? available : seconds))
  const n = Math.floor(buffered)
  return (
    <div className={'rp-clock' + (on ? ' rp-ticking' : '')} aria-hidden="true">
      <svg viewBox="0 0 110 110">
        <circle cx="55" cy="55" r="51" fill="none" stroke="currentColor" opacity=".14" strokeWidth="5" />
        <circle
          cx="55"
          cy="55"
          r="51"
          fill="none"
          stroke="currentColor"
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray="320.44"
          strokeDashoffset={320.44 * (1 - buffered / seconds)}
          transform="rotate(-90 55 55)"
        />
        <Ticks />
      </svg>
      <strong>
        {Math.floor(n / 60)}:{String(n % 60).padStart(2, '0')}
      </strong>
    </div>
  )
}

export function ReplayPanel({ state }: { state: RecorderState }) {
  const {
    screenSource,
    caps,
    replay: { values, change },
  } = state
  const status = useReplayStatus()
  const [pending, setPending] = useState(false)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  const shortcuts = useShortcuts()
  const shortcut = shortcutLabel(shortcuts, 'replay')
  const foreground = shortcuts?.replay?.global === false
  const shortcutHint = shortcut ? (foreground ? 'With Stillcut in front · ' : '') + shortcut : undefined
  const armed = status.active || status.starting || status.stopping
  const source = screenSource?.name || (caps?.requiresDisplaySelection ? 'Choose a display' : 'Main display')
  const seconds = status.seconds || values.seconds
  const rates = rateLimits(true, values.height, caps, screenSource)
  const speed = values.fps ? Math.min(values.fps, rates.limit) : rates.auto
  const starting = pending || status.starting
  const ready = status.active && !status.stopping && !status.saving && status.available > 0
  async function run(task: () => Promise<void>) {
    try {
      await task()
    } catch (e) {
      if (live.current) state.setError(describeError(e))
    }
  }
  async function arm() {
    if (pending || !caps || armed) return
    if (!screenSource && caps.requiresDisplaySelection) {
      state.setPane('sources')
      return
    }
    setPending(true)
    try {
      await state.dropPreview()
      if (caps.platform !== 'macos' && !(await checkEncoder()).ready) {
        if (live.current) state.setPane('encoder')
        return
      }
      if (!live.current) return
      await startReplay(
        {
          ...values,
          id: screenSource?.id || 'primary',
          mic: !!caps.supportsMic && values.mic,
          systemAudio: !!caps.supportsSystemAudio && values.systemAudio,
          microphoneId: values.mic ? values.microphoneId : null,
          cursor: caps.supportsCursorToggle ? values.cursor : true,
        },
        source,
      )
    } finally {
      if (live.current) setPending(false)
    }
  }
  const available = Math.min(seconds, Math.floor(status.available))
  const heading = status.stopping
    ? 'Stopping replay'
    : starting
      ? 'Starting replay'
      : status.active
        ? 'Replay is on'
        : 'Instant replay'
  return (
    <section className={'rp-panel' + (armed ? ' rp-on' : '')} aria-label="Instant replay">
      <div className="rp-hero">
        <Clock on={armed} seconds={seconds} available={status.available} />
        <div>
          <h3 aria-live="polite">{heading}</h3>
          <p>
            {status.stopping
              ? 'Clearing unsaved footage…'
              : starting
                ? 'Waiting for your display…'
                : status.active
                  ? 'Up to ' + amount(seconds) + ' of recent activity. Save a clip without stopping.'
                  : 'Save up to ' + amount(seconds) + ' of recent screen activity as a clip.'}
          </p>
        </div>
      </div>
      {armed ? (
        <>
          <div className="rp-meter">
            <span>
              {available
                ? amount(available) + ' buffered'
                : status.available > 0
                  ? '<1s buffered'
                  : 'Buffering…'}
            </span>
            <span>{fmtBytes(status.bytes)} used</span>
          </div>
          <div className="rp-source">
            <Monitor />
            <strong title={status.displayLabel}>{status.displayLabel || 'Selected display'}</strong>
            <span className="rp-audio">
              {status.mic ? <Mic aria-label="Microphone on" /> : <MicOff aria-label="Microphone off" />}
              {status.systemAudio ? (
                <Volume2 aria-label="System audio on" />
              ) : (
                <VolumeX aria-label="System audio off" />
              )}
            </span>
          </div>
          <button
            type="button"
            className="rp-stop"
            onClick={() => void run(stopReplay)}
            disabled={status.stopping || status.saving || starting}
          >
            <CircleStop />
            Turn off replay
          </button>
        </>
      ) : (
        <>
          <ToggleGroup
            className="rp-lengths"
            aria-label="Replay length"
            disabled={pending}
            value={[String(seconds)]}
            onValueChange={([v]) => {
              if (v) change({ seconds: Number(v) })
            }}
          >
            {lengths.map(s => (
              <Toggle key={s} value={String(s)}>
                {amount(s)}
              </Toggle>
            ))}
          </ToggleGroup>
          <button
            type="button"
            className="rp-source"
            aria-label={'Replay display, ' + source}
            disabled={pending}
            onClick={() => state.setPane('sources')}
          >
            <Monitor />
            <strong>{source}</strong>
            <ChevronRight />
          </button>
          <div className="cr-quick">
            <div className="cr-inputs">
              {caps?.supportsMic && (
                <button
                  type="button"
                  className="cr-icon"
                  aria-label="Replay microphone"
                  title={values.mic ? 'Mute microphone' : 'Enable microphone'}
                  disabled={pending}
                  aria-pressed={values.mic}
                  onClick={() => change({ mic: !values.mic })}
                >
                  {values.mic ? <Mic /> : <MicOff />}
                </button>
              )}
              {caps?.supportsSystemAudio && (
                <button
                  type="button"
                  className="cr-icon"
                  aria-label="Replay system audio"
                  title={
                    values.systemAudio ? 'Mute system audio' : 'Capture system audio, including notifications'
                  }
                  disabled={pending}
                  aria-pressed={values.systemAudio}
                  onClick={() => change({ systemAudio: !values.systemAudio })}
                >
                  {values.systemAudio ? <Volume2 /> : <VolumeX />}
                </button>
              )}
            </div>
            <button
              type="button"
              className="cr-more"
              aria-label="Replay options"
              disabled={pending}
              onClick={() => state.setPane('replayOptions')}
            >
              <span>
                {size(values.height)} <i /> {values.fps ? '' : 'Up to '}
                {speed} fps
              </span>
              <SlidersHorizontal />
            </button>
          </div>
        </>
      )}
      <div className="rp-details">
        {armed ? <Check /> : <LockKeyhole />}
        <div>
          <strong>{armed ? 'Clips save to your local library' : 'Only on this device'}</strong>
          <small>
            {armed
              ? 'Turning replay off clears unsaved footage.'
              : 'No auto-upload. Replay stays on until stopped or quit.'}
          </small>
        </div>
      </div>
      {armed ? (
        <button
          type="button"
          className="cr-primary"
          onClick={() => void run(saveReplay)}
          disabled={!ready || starting}
          title={shortcutHint}
          aria-description={shortcutHint}
        >
          {status.saving || starting ? <LoaderCircle className="cr-spin" /> : <Save />}
          {status.stopping
            ? 'Stopping…'
            : starting
              ? 'Starting…'
              : status.saving
                ? 'Saving…'
                : !ready
                  ? 'Buffering…'
                  : 'Save replay'}
          {shortcut && ready && (
            <kbd aria-hidden="true" className={shortcut.length > 10 ? 'cr-long-key' : ''}>
              {shortcut}
            </kbd>
          )}
        </button>
      ) : (
        <button
          type="button"
          className="cr-primary"
          onClick={() => void run(arm)}
          disabled={pending || !caps}
        >
          {pending ? <LoaderCircle className="cr-spin" /> : <History />}
          {pending
            ? 'Starting…'
            : !screenSource && caps?.requiresDisplaySelection
              ? 'Choose a display'
              : 'Turn on replay'}
        </button>
      )}
    </section>
  )
}
