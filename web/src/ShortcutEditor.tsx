import { useEffect, useMemo, useState } from 'react'
import { Delete, History, Monitor, RotateCcw, ScanLine, Timer, Video } from 'lucide-react'
import {
  activeShortcuts,
  bindingKeys,
  captureShortcut,
  defaultShortcuts,
  keyBinding,
  listenForShortcut,
  mac,
  message,
  observeShortcutKeys,
  saveShortcuts,
  shortcutActions,
  type ShortcutAction,
  type ShortcutBindings,
} from './platform'
import { ErrorText, Spinner, useShortcuts, useToast } from './ui'
import './shortcuts.css'

const rows = {
  screenshot: { label: 'Select an area', icon: ScanLine },
  display: { label: 'Capture full display', icon: Monitor },
  record: { label: 'Start or stop recording', icon: Video },
  replay: { label: 'Save replay', icon: History },
  'toggle-replay': { label: 'Toggle replay', icon: Timer },
}
type Conflict = { target: ShortcutAction; source: ShortcutAction }
type Props = { close: () => void; busy: boolean; working: (value: boolean) => void }

export default function ShortcutEditor({ close, busy, working }: Props) {
  const active = useShortcuts()
  const toast = useToast()
  const [draft, change] = useState<ShortcutBindings>()
  const [armed, arm] = useState<ShortcutAction>()
  const [conflict, warn] = useState<Conflict>()
  const [error, fail] = useState('')
  const [loading, pending] = useState(!active)
  const current = useMemo(() => {
    if (!active) return defaultShortcuts
    return Object.fromEntries(shortcutActions.map(id => [id, active[id].binding])) as ShortcutBindings
  }, [active])
  const bindings = draft ?? current
  const changed = shortcutActions.some(id => bindings[id] !== current[id])
  const atDefaults = shortcutActions.every(id => bindings[id] === defaultShortcuts[id])
  const limited = active && shortcutActions.some(id => active[id].binding && !active[id].global)

  useEffect(() => {
    if (!active) void activeShortcuts().finally(() => pending(false))
  }, [active])

  useEffect(() => {
    if (!armed) return
    let listening = true
    let unsubscribe: (() => void) | undefined
    function cancel() {
      listening = false
      arm(undefined)
      fail('')
    }
    function assign(binding: string | null) {
      if (!armed || !listening) return
      cancel()
      const other = binding && shortcutActions.find(id => id !== armed && bindings[id] === binding)
      if (other) warn({ source: other, target: armed })
      else change({ ...bindings, [armed]: binding })
    }
    function key(e: KeyboardEvent, print?: string | null) {
      if (!listening || !e.isTrusted) return
      if (e.key === 'Tab') {
        cancel()
        return
      }
      // Claim the event before either the focused-window fallback or the
      // dialog handles it. An already registered key may arrive via IPC.
      e.preventDefault()
      e.stopImmediatePropagation()
      if (e.repeat || e.isComposing || ['Control', 'Alt', 'Meta', 'Shift'].includes(e.key)) return
      if (e.key === 'Escape') cancel()
      else if (e.key === 'Backspace' || e.key === 'Delete') assign(null)
      else {
        const binding = print === undefined ? keyBinding(e) : print
        if (binding) assign(binding)
        else fail('Choose a different combination. Typing and common editing shortcuts are reserved.')
      }
    }
    const stopKeys = observeShortcutKeys(key, true)
    window.addEventListener('blur', cancel)
    const timeout = window.setTimeout(cancel, 25000)
    void listenForShortcut(assign)
      .then(off => {
        if (!listening) return off()
        unsubscribe = off
        return captureShortcut(true)
      })
      .catch(e => {
        if (!listening) return
        cancel()
        fail(message(e))
      })
    return () => {
      listening = false
      window.clearTimeout(timeout)
      stopKeys()
      window.removeEventListener('blur', cancel)
      if (unsubscribe) {
        unsubscribe()
        void captureShortcut(false).catch(() => {})
      }
    }
  }, [armed, bindings])

  function edit(next: ShortcutBindings) {
    fail('')
    warn(undefined)
    arm(undefined)
    change(next)
  }
  async function save() {
    if (busy || armed || conflict || !changed) return
    working(true)
    fail('')
    try {
      const updated = await saveShortcuts(bindings)
      const local = shortcutActions.some(
        id => bindings[id] && bindings[id] !== current[id] && !updated[id].global,
      )
      close()
      if (local) toast('Saved. Some shortcuts work only with Stillcut in front.', 'info')
      else toast('Keyboard shortcuts saved')
    } catch (e) {
      fail(message(e))
    } finally {
      working(false)
    }
  }

  if (!active)
    return loading ? (
      <Spinner />
    ) : (
      <div className="sc-keys-unavailable">
        <ErrorText error="Could not read keyboard shortcuts." />
        <button
          type="button"
          className="btn small"
          onClick={() => {
            pending(true)
            void activeShortcuts().finally(() => pending(false))
          }}
        >
          Retry
        </button>
      </div>
    )

  return (
    <>
      <p className="sc-keys-intro" id="shortcut-help">
        Use a function key, or hold {mac ? 'Command, Option or Control' : 'Ctrl or Alt'} with a letter or
        number.{!mac && ' You can also try Print Screen. Another capture tool may already use it.'}
      </p>
      <div className="sc-keys-list">
        {shortcutActions.map(id => {
          const { icon: Icon, label } = rows[id]
          const listening = id === armed
          const binding = bindings[id]
          const keys = bindingKeys(binding)
          const status = !binding
            ? 'Off'
            : binding !== current[id]
              ? 'Unsaved'
              : active[id].global
                ? 'System-wide'
                : 'In Stillcut'
          return (
            <div className="sc-keys-row" key={id}>
              <Icon size={17} aria-hidden="true" />
              <div className="sc-keys-name">
                <b>{label}</b>
                <small id={'scope-' + id}>{status}</small>
              </div>
              <button
                type="button"
                className="sc-keys-bind"
                disabled={busy}
                aria-label={'Set shortcut for ' + label}
                aria-pressed={listening}
                aria-describedby={'binding-' + id + ' scope-' + id + ' shortcut-help'}
                onBlur={() => {
                  if (listening) {
                    arm(undefined)
                    fail('')
                  }
                }}
                onKeyDown={e => {
                  if (e.key !== 'Backspace' && e.key !== 'Delete') return
                  e.preventDefault()
                  edit({ ...bindings, [id]: null })
                }}
                onClick={e => {
                  e.currentTarget.focus({ preventScroll: true })
                  fail('')
                  warn(undefined)
                  arm(listening ? undefined : id)
                }}
              >
                <span id={'binding-' + id} className="sr-only">
                  {bindingKeys(binding, true).join(' ') || 'No shortcut'}
                </span>
                <span aria-hidden="true">
                  {listening
                    ? 'Press keys…'
                    : keys.length
                      ? keys.map(k => <kbd key={k}>{k}</kbd>)
                      : 'Set shortcut'}
                </span>
              </button>
              <button
                className="icon-btn sc-keys-clear"
                type="button"
                aria-label={'Clear shortcut for ' + label}
                title="Clear shortcut"
                disabled={busy || !binding}
                onClick={e => {
                  const key = e.currentTarget.previousElementSibling
                  if (key instanceof HTMLButtonElement) key.focus({ preventScroll: true })
                  edit({ ...bindings, [id]: null })
                }}
              >
                <Delete size={16} aria-hidden="true" />
              </button>
            </div>
          )
        })}
      </div>
      {conflict ? (
        <div className="sc-keys-conflict">
          <span role="alert">Already assigned to {rows[conflict.source].label}.</span>
          <button
            type="button"
            className="btn small"
            onClick={() =>
              edit({
                ...bindings,
                [conflict.target]: bindings[conflict.source],
                [conflict.source]: bindings[conflict.target],
              })
            }
          >
            {bindings[conflict.target] ? 'Swap keys' : 'Move shortcut'}
          </button>
          <button type="button" className="link" onClick={() => warn(undefined)}>
            Keep existing
          </button>
        </div>
      ) : (
        <p className="sc-keys-hint" role="status">
          {armed
            ? 'Listening for ' + rows[armed].label + '. Esc cancels. Backspace clears.'
            : limited
              ? 'When the system can’t register a shortcut, it works only with Stillcut in front.'
              : 'System-wide shortcuts work while Stillcut is running, even in another app.'}
        </p>
      )}
      <ErrorText error={error} />
      <div className="sc-keys-actions">
        <button
          type="button"
          className="btn quiet small"
          disabled={busy || atDefaults}
          onClick={() => edit(defaultShortcuts)}
        >
          <RotateCcw size={14} /> Reset defaults
        </button>
        <button type="button" className="btn" disabled={busy} onClick={close}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={!changed || busy || !!armed || !!conflict}
          onClick={() => void save()}
        >
          {busy ? <Spinner size={16} /> : 'Save changes'}
        </button>
      </div>
    </>
  )
}
