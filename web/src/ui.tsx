import {
  type ButtonHTMLAttributes,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  createContext,
  useContext,
} from 'react'
import { Switch } from '@base-ui/react/switch'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { Toggle as Segment } from '@base-ui/react/toggle'
import { AlertCircle, Check, ChevronDown, Copy, ExternalLink, Info, LoaderCircle, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import {
  shortcutSnapshot,
  watchShortcuts,
  copy,
  desktop,
  href,
  message,
  openBrowser,
  type Config,
  offlineConfig,
} from './platform'

export function useShortcuts() {
  return useSyncExternalStore(watchShortcuts, shortcutSnapshot, shortcutSnapshot)
}

export const ConfigContext = createContext<Config>(offlineConfig)
export function useConfig() {
  return useContext(ConfigContext)
}
export const ToastContext = createContext<(text: string, error?: boolean | 'info') => void>(() => {})
export function useToast() {
  return useContext(ToastContext)
}
export function Logo({ iconOnly = false }: { iconOnly?: boolean }) {
  return (
    <span className="brand">
      <img src="/stillcut.svg" width="36" height="36" alt={iconOnly ? 'Stillcut' : ''} />
      {!iconOnly && 'Stillcut'}
    </span>
  )
}
export function PageLink({
  path,
  children,
  className,
}: {
  path: string
  children: ReactNode
  className?: string
}) {
  const cfg = useConfig()
  return (
    <a
      className={className}
      href={
        desktop
          ? href(path)
          : cfg.webOrigin &&
              cfg.webOrigin === location.origin &&
              cfg.origin !== location.origin &&
              !path.startsWith('/app')
            ? cfg.origin + path
            : path
      }
      onClick={
        desktop
          ? e => {
              e.preventDefault()
              openBrowser(href(path))
            }
          : undefined
      }
    >
      {children}
    </a>
  )
}
export function IconButton({
  label,
  children,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className={'icon-btn ' + className} title={label} aria-label={label} {...rest}>
      {children}
    </button>
  )
}
export function Toggle({
  label,
  checked,
  onChange,
  disabled = false,
}: {
  label: string
  checked: boolean
  onChange: (value: boolean) => void
  disabled?: boolean
}) {
  return (
    <Switch.Root
      nativeButton
      render={<button type="button" />}
      className="sc-toggle"
      disabled={disabled}
      aria-label={label}
      checked={checked}
      onCheckedChange={onChange}
    >
      <Switch.Thumb />
    </Switch.Root>
  )
}
export function Spinner({ size = 20 }: { size?: number }) {
  return <LoaderCircle aria-label="Working" size={size} className="spin" />
}
export function ErrorText({ error }: { error: string }) {
  return error ? (
    <p className="error-text" role="alert">
      <AlertCircle size={16} />
      {error}
    </p>
  ) : null
}
export function Toast({ text, error }: { text: string; error: boolean | 'info' }) {
  const target = Array.from(document.querySelectorAll('dialog[open]')).at(-1) || document.body
  return createPortal(
    <div role="status" className={'toast' + (error === true ? ' is-error' : '')}>
      {error === 'info' ? <Info size={16} /> : error ? <AlertCircle size={16} /> : <Check size={16} />} {text}
    </div>,
    target,
  )
}
export function Dialog({
  title,
  children,
  onClose,
  className = '',
  header = true,
  locked = false,
}: {
  title: string
  children: ReactNode
  onClose: () => void
  className?: string
  header?: boolean
  locked?: boolean
}) {
  const el = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = el.current!
    d.showModal()
    return () => d.close()
  }, [])
  return createPortal(
    <dialog
      aria-label={title}
      className={'sc-dialog ' + className}
      ref={el}
      onCancel={e => {
        // A dismissed file chooser also dispatches "cancel". Only Escape
        // directed at this dialog should dismiss it and discard its state.
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        if (!locked) onClose()
      }}
      onClick={e => {
        if (e.target !== el.current || locked) return
        const box = el.current!.getBoundingClientRect()
        if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)
          onClose()
      }}
    >
      {header && (
        <div className="dialog-heading">
          <h2>{title}</h2>
          <IconButton label="Close" disabled={locked} onClick={onClose}>
            <X size={18} />
          </IconButton>
        </div>
      )}
      {children}
    </dialog>,
    document.body,
  )
}
export function Confirm({
  title,
  label,
  body,
  onConfirm,
  onClose,
  danger = true,
}: {
  title: string
  label: string
  body: ReactNode
  onConfirm: () => Promise<unknown> | void
  onClose: () => void
  danger?: boolean
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  return (
    <Dialog title={title} onClose={onClose} locked={busy}>
      <div className="dialog-content sub">{body}</div>
      <ErrorText error={error} />
      <div className="dialog-actions">
        <button className="btn quiet" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          className={'btn ' + (danger ? 'destructive' : 'primary')}
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            try {
              await onConfirm()
              onClose()
            } catch (e) {
              setError(message(e))
              setBusy(false)
            }
          }}
        >
          {busy && <Spinner size={16} />}
          {label}
        </button>
      </div>
    </Dialog>
  )
}
export function Select({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string
  value: string | number
  options: [string | number, string][]
  onChange: (s: string) => void
  disabled?: boolean
}) {
  return (
    <label className="sc-select">
      <select
        aria-label={label}
        value={value}
        onChange={e => onChange(e.currentTarget.value)}
        disabled={disabled}
      >
        {options.map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
      <ChevronDown size={14} />
    </label>
  )
}
export function Expiry({
  value,
  onChange,
  label = 'Link expiry',
}: {
  value: number
  onChange: (n: number) => void
  label?: string
}) {
  return (
    <Select
      label={label}
      value={value}
      options={[
        [0, 'Never'],
        [3600, '1 hour'],
        [86400, '1 day'],
        [604800, '7 days'],
        [2592000, '30 days'],
      ]}
      onChange={v => onChange(Number(v))}
    />
  )
}
export function CopyField({
  url,
  label = 'Copy link',
  link = true,
}: {
  url: string
  label?: string
  link?: boolean
}) {
  const [done, setDone] = useState(false)
  const input = useRef<HTMLInputElement>(null),
    timer = useRef<number>(0)
  useEffect(() => () => clearTimeout(timer.current), [])
  const toast = useToast()
  return (
    <div className="copy-input">
      <input
        value={url}
        readOnly
        aria-label={label + ' value'}
        ref={input}
        onFocus={e => e.target.select()}
      />
      {link && (
        <IconButton label="Open link" onClick={() => openBrowser(url)}>
          <ExternalLink size={16} />
        </IconButton>
      )}
      <button
        className="btn primary"
        onClick={() =>
          copy(url)
            .then(() => {
              setDone(true)
              clearTimeout(timer.current)
              timer.current = window.setTimeout(() => setDone(false), 1900)
            })
            .catch(e => {
              input.current?.select()
              toast(message(e), true)
            })
        }
      >
        {done ? <Check size={16} /> : <Copy size={16} />}
        {done ? 'Copied' : label}
      </button>
    </div>
  )
}
export function Options<T extends string>({
  value,
  options,
  onChange,
  label,
  disabled,
  className = '',
}: {
  value: T
  options: { id: T; content: ReactNode; title?: string }[]
  onChange: (id: T) => void
  disabled?: boolean
  label: string
  className?: string
}) {
  const root = useRef<HTMLDivElement>(null)
  const active = options.findIndex(o => o.id === value)
  useLayoutEffect(() => {
    const group = root.current!
    const buttons = group.querySelectorAll('button')
    const selected = buttons[active]
    if (!selected) return
    function align() {
      // Keep the underlying pill size stable during a switch. Translation
      // and scale then share a compositor transition even for unequal tabs.
      const base = group.clientWidth / buttons.length
      const width = selected.offsetWidth
      const left = selected.offsetLeft
      if (!base || !width) return
      group.style.setProperty('--segment-x', left + 'px')
      group.style.setProperty('--segment-base', base + 'px')
      group.style.setProperty('--segment-scale', String(width / base))
    }
    align()
    const resize = new ResizeObserver(align)
    resize.observe(group)
    buttons.forEach(el => resize.observe(el))
    return () => resize.disconnect()
  }, [active, options.length])
  return (
    <ToggleGroup<T>
      ref={root}
      disabled={disabled}
      className={'sc-options ' + className}
      aria-label={label}
      value={[value]}
      onValueChange={next => {
        if (next[0]) onChange(next[0])
      }}
    >
      {options.map(opt => (
        <Segment type="button" key={opt.id} value={opt.id} title={opt.title} aria-label={opt.title}>
          {opt.content}
        </Segment>
      ))}
    </ToggleGroup>
  )
}
