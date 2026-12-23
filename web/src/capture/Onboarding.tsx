import { useCallback, useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  ArrowRight,
  ArrowUpRight,
  Camera,
  Check,
  ChevronLeft,
  LoaderCircle,
  LockKeyhole,
  Mic,
  Monitor,
  MousePointer2,
  Play,
  RefreshCw,
  ScanLine,
  Video,
} from 'lucide-react'
import { mac, shortcutKeys, type ShortcutMap } from '../platform'
import { useShortcuts } from '../ui'
import { capabilities } from './native'
import type { NativeCaps } from './types'
import './onboarding.css'

type Props = { onFinish: (next: 'recorder' | 'sample') => void }
type Kind = 'screen' | 'microphone' | 'camera'
type Status = 'granted' | 'unknown' | 'denied' | 'restricted' | 'prompt' | 'onUse'
type Access = Record<Kind, Status>
type Action = { type: 'check' } | { type: 'request' | 'settings'; kind: Kind }
type Platform = NativeCaps['platform']
const steps = ['welcome', 'permissions', 'ready'] as const
const sources = [
  { kind: 'screen', name: 'Screen recording', note: 'Screenshots and video', Icon: Monitor },
  { kind: 'microphone', name: 'Microphone', note: 'Optional · Narrate clips', Icon: Mic },
  { kind: 'camera', name: 'Camera', note: 'Optional · Record yourself', Icon: Camera },
] as const
const known: Status[] = ['granted', 'unknown', 'denied', 'restricted', 'prompt', 'onUse']

function SelectionArt() {
  return (
    <span className="ob-selection">
      <i />
      <i />
      <i />
      <i />
      <MousePointer2 fill="#161c27" color="white" strokeWidth={1.6} />
    </span>
  )
}

function WelcomeArt() {
  return (
    <div className="ob-art" aria-hidden="true">
      <div className="ob-photo ob-still">
        <SelectionArt />
      </div>
      <div className="ob-photo ob-clip">
        <span>
          <Play size={16} fill="white" />
        </span>
        <i />
      </div>
      <span className="ob-app-icon">
        <img src="/stillcut.svg" alt="" width="58" height="58" draggable={false} />
      </span>
    </div>
  )
}

function Shortcuts({ shortcuts }: { shortcuts?: ShortcutMap }) {
  return (
    <div className="ob-shortcuts">
      {(['Select an area', 'Start or stop recording'] as const).map((text, index) => {
        const key = index ? 'record' : 'screenshot'
        const keys = shortcutKeys(shortcuts, key)
        return (
          <div className="ob-shortcut" key={key}>
            {index ? <Video size={17} /> : <ScanLine size={17} />}
            {text}
            <span className="sr-only">{shortcutKeys(shortcuts, key, true).join(' ') || 'Off'}</span>
            <span className="ob-keys" aria-hidden="true">
              {keys.length ? keys.map(k => <kbd key={k}>{k}</kbd>) : 'Off'}
            </span>
          </div>
        )
      })}
    </div>
  )
}

export default function Onboarding({ onFinish }: Props) {
  const [index, setIndex] = useState(0)
  const shortcuts = useShortcuts()
  const step = steps[index]
  const [platform, setPlatform] = useState<Platform>(
    mac ? 'macos' : /Windows/.test(navigator.userAgent) ? 'windows' : 'linux',
  )
  const [access, setAccess] = useState<Access>()
  const [screenRequested, setScreenRequested] = useState(false)
  const [working, setWorking] = useState<Action>()
  const [error, setError] = useState('')
  const processing = useRef(false)
  const returningFromSettings = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const isMac = platform === 'macos'

  const run = useCallback(async (action: Action) => {
    if (processing.current) return
    processing.current = true
    returningFromSettings.current = action.type === 'settings'
    setWorking(action)
    setError('')
    try {
      if (action.type === 'settings') {
        await invoke('open_permission_settings', { kind: action.kind })
        return
      }
      const result =
        action.type === 'check'
          ? await invoke<Access>('permission_status')
          : await invoke<Access>('request_permission', { kind: action.kind })
      if (!sources.every(({ kind }) => known.includes(result?.[kind])))
        throw new Error('Missing permission status')
      if (action.type === 'request' && action.kind === 'screen') setScreenRequested(true)
      setAccess(result)
    } catch {
      returningFromSettings.current = false
      if (action.type === 'check') setAccess(undefined)
      setError(
        action.type === 'settings'
          ? 'Couldn’t open settings. Check your system’s privacy controls.'
          : action.type === 'request'
            ? 'Couldn’t request access. Try again or check your system settings.'
            : 'Couldn’t check access. Try again or continue with a sample.',
      )
    } finally {
      processing.current = false
      setWorking(undefined)
    }
  }, [])

  useEffect(() => {
    // This is a static platform query. No device or permission checks on welcome.
    void capabilities()
      .then(caps => setPlatform(caps.platform))
      .catch(() => {})
  }, [])
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [step])
  useEffect(() => {
    if (step !== 'permissions') return
    void run({ type: 'check' })
    let timer = 0
    function refresh() {
      if (!returningFromSettings.current) return
      clearTimeout(timer)
      if (!document.hidden)
        timer = window.setTimeout(() => {
          if (returningFromSettings.current) void run({ type: 'check' })
        }, 160)
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [step, run])

  function needsSettings(kind: Kind) {
    const status = access?.[kind]
    // macOS may still report "unknown" after an explicit screen prompt.
    return (
      status === 'denied' ||
      status === 'restricted' ||
      (kind === 'screen' && status === 'unknown' && screenRequested)
    )
  }
  const blocked = sources.some(({ kind }) => needsSettings(kind))
  const restricted = sources.some(({ kind }) => access?.[kind] === 'restricted')
  const guidance = restricted
    ? 'Your device restricts some inputs. An administrator may need to allow access.'
    : isMac && access?.screen !== 'granted'
      ? 'Allow screen access for direct captures. If Stillcut is already on, remove it from the list, add this copy and reopen the app.'
      : blocked && isMac
        ? 'Enable the inputs you want in System Settings → Privacy & Security. Reopen Stillcut if asked.'
        : access?.screen === 'onUse'
          ? 'Your system checks access when you use a source. You can continue now.'
          : 'Choose what Stillcut can use. You can change access later in system settings.'

  function permissionRow({ kind, name, note, Icon }: (typeof sources)[number]) {
    const status = access?.[kind]
    const busy = working && working.type !== 'check' && working.kind === kind
    const settings = needsSettings(kind) || status === 'onUse'
    const canOpen = isMac || (platform === 'windows' && kind !== 'screen')
    const detail =
      status === 'restricted'
        ? 'Restricted by your device'
        : isMac && kind === 'screen' && status && status !== 'granted'
          ? 'For screenshots and screen recording'
          : status === 'denied'
            ? 'Access is off'
            : note
    return (
      <div className="ob-permission" data-permission={kind} data-state={status || 'unavailable'} key={kind}>
        <span className={'ob-icon ob-' + kind}>
          <Icon size={18} aria-hidden="true" />
        </span>
        <div>
          <strong>{name}</strong>
          <small>{detail}</small>
        </div>
        {!status ? (
          <span className="ob-state">{working ? 'Checking…' : 'Unknown'}</span>
        ) : status === 'granted' ? (
          <span className="ob-state ob-granted">
            <Check size={15} />
            Allowed
          </span>
        ) : settings && !canOpen ? (
          <span className="ob-state">{status === 'onUse' ? 'On use' : 'Unavailable'}</span>
        ) : (
          <button
            type="button"
            className={'ob-request' + (settings ? ' ob-system' : '')}
            disabled={!!working}
            aria-label={(settings ? 'Open settings for ' : 'Allow ') + name.toLowerCase()}
            aria-busy={!!busy}
            onClick={() => void run({ type: settings ? 'settings' : 'request', kind })}
          >
            {busy ? (
              <LoaderCircle size={14} className="ob-spin" />
            ) : settings ? (
              <>
                Settings <ArrowUpRight size={13} />
              </>
            ) : (
              'Allow'
            )}
          </button>
        )}
      </div>
    )
  }

  return (
    <main
      className="sc-onboarding"
      data-step={step}
      aria-label="Stillcut setup"
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.repeat || working) return
        event.preventDefault()
        if (index) setIndex(index - 1)
        else onFinish('recorder')
      }}
    >
      <header className={'ob-header' + (isMac ? ' ob-mac' : '')} data-tauri-drag-region="">
        {index > 0 && (
          <button type="button" className="ob-back" aria-label="Back" onClick={() => setIndex(index - 1)}>
            <ChevronLeft size={19} />
          </button>
        )}
        <div
          className="ob-progress"
          role="progressbar"
          aria-label="Setup progress"
          aria-valuenow={index + 1}
          aria-valuemin={1}
          aria-valuemax={steps.length}
          aria-valuetext={`Step ${index + 1} of ${steps.length}`}
          data-tauri-drag-region=""
        >
          {steps.map(s => (
            <i key={s} data-current={s === step} />
          ))}
        </div>
        <button type="button" className="ob-skip" onClick={() => onFinish('recorder')}>
          Skip
        </button>
      </header>

      <section className="ob-body" key={step}>
        {step === 'welcome' ? (
          <>
            <WelcomeArt />
            <h1 ref={heading} tabIndex={-1}>
              Welcome to Stillcut
            </h1>
            <p>Take screenshots, record your screen and edit on your device. Share when you’re ready.</p>
          </>
        ) : step === 'permissions' ? (
          <>
            <span className="ob-lock" aria-hidden="true">
              <LockKeyhole size={24} />
            </span>
            <h1 ref={heading} tabIndex={-1}>
              Capture permissions
            </h1>
            <p role={error ? 'alert' : 'status'}>{error || guidance}</p>
            <div className="ob-permissions" aria-live="polite">
              {sources.map(permissionRow)}
            </div>
          </>
        ) : (
          <>
            <div className="ob-art ob-guide" aria-hidden="true">
              <div className="ob-photo ob-still">
                <SelectionArt />
              </div>
            </div>
            <h1 ref={heading} tabIndex={-1}>
              Your first capture
            </h1>
            <p>
              {access?.screen === 'granted' || access?.screen === 'onUse'
                ? shortcuts && !shortcuts.screenshot.binding && !shortcuts.record.binding
                  ? 'Choose a source in the recorder. You can turn on keyboard shortcuts in Settings.'
                  : shortcuts &&
                      [shortcuts.screenshot, shortcuts.record].some(key => key.binding && !key.global)
                    ? 'Choose a source in the recorder. Use these shortcuts with the Stillcut window in front.'
                    : 'Choose a source in the recorder or use a shortcut while Stillcut is open.'
                : isMac
                  ? 'Allow screen recording for direct capture, or choose “Use macOS picker once” for a single capture.'
                  : 'Screen capture needs access. You can still open a file or try the sample project.'}
            </p>
            <Shortcuts shortcuts={shortcuts} />
          </>
        )}
      </section>

      <footer className="ob-footer">
        <button
          type="button"
          className="btn primary ob-next"
          disabled={step === 'permissions' && working?.type === 'request'}
          onClick={() => (step === 'ready' ? onFinish('recorder') : setIndex(index + 1))}
        >
          {step === 'welcome' ? 'Get started' : step === 'permissions' ? 'Continue' : 'Open recorder'}
          <ArrowRight size={16} aria-hidden="true" />
        </button>
        {step === 'permissions' ? (
          <button
            type="button"
            className="ob-secondary"
            disabled={!!working}
            onClick={() => void run({ type: 'check' })}
          >
            <RefreshCw size={14} className={working?.type === 'check' ? 'ob-spin' : undefined} />
            Check again
          </button>
        ) : (
          <button type="button" className="ob-secondary" onClick={() => onFinish('sample')}>
            <Play size={13} fill="currentColor" />
            Try sample project
          </button>
        )}
      </footer>
    </main>
  )
}
