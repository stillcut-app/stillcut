import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, CornerDownLeft, Search, X, type LucideIcon } from 'lucide-react'
import { Dialog, IconButton } from '../ui'
import './find-tool.css'

export interface Command {
  label: string
  icon: LucideIcon
  run: () => void
  keys?: string
  terms?: string
}

export default function FindTool({ commands, close }: { commands: Command[]; close: () => void }) {
  const [query, change] = useState('')
  const [index, highlight] = useState(0)
  const list = useId()
  const box = useRef<HTMLDivElement>(null)
  const words = query.toLowerCase().trim().split(/\s+/)
  const matches = commands.filter(({ label, terms }) => {
    const title = label.toLowerCase()
    const aliases = terms?.toLowerCase().split(' ') ?? []
    return words.every(w => title.includes(w) || aliases.some(alias => alias.startsWith(w)))
  })
  // Keep the most direct match first without penalizing synonym searches.
  if (query.trim()) {
    const rank = ({ label }: Command) =>
      words.reduce((score, w) => score + Number(label.toLowerCase().includes(w)), 0)
    matches.sort((a, b) => rank(b) - rank(a))
  }
  const active = matches[index]
  useLayoutEffect(() => {
    const row = box.current?.children[index] as HTMLElement | undefined
    row?.scrollIntoView({ block: 'nearest' })
  }, [index, query])
  function choose(action: Command) {
    close()
    action.run()
  }
  return (
    <Dialog title="Find a tool" header={false} onClose={close} className="sc-finder">
      <div className="find-bar">
        <Search size={19} aria-hidden />
        <input
          role="combobox"
          aria-label="Find a tool"
          placeholder="Find a tool…"
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          autoFocus
          aria-expanded="true"
          aria-controls={list}
          aria-autocomplete="list"
          aria-activedescendant={active ? list + '-' + index : undefined}
          value={query}
          onChange={event => {
            change(event.target.value)
            highlight(0)
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return
            if (event.key === 'Enter') {
              event.preventDefault()
              if (active) choose(active)
            } else if (matches.length && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
              event.preventDefault()
              const delta = event.key === 'ArrowDown' ? 1 : -1
              highlight(i => (i + delta + matches.length) % matches.length)
            }
          }}
        />
        <IconButton label="Close" onClick={close}>
          <X size={17} />
        </IconButton>
      </div>
      <div className="find-list" role="listbox" aria-label="Editor tools" id={list} ref={box}>
        {matches.map(({ label, keys, icon: Icon }, i) => (
          <div
            key={label}
            id={list + '-' + i}
            role="option"
            aria-selected={index === i}
            onPointerMove={event => {
              if (event.pointerType === 'mouse') highlight(i)
            }}
            onMouseDown={event => event.preventDefault()}
            onClick={() => choose(matches[i])}
          >
            <Icon size={17} aria-hidden />
            <span>{label}</span>
            {keys && <kbd aria-hidden>{keys}</kbd>}
          </div>
        ))}
      </div>
      {!active && (
        <div className="find-empty" role="status">
          No tools found. Try “crop” or “cursor”.
        </div>
      )}
      <div className="find-keys" aria-hidden>
        <ArrowUp size={13} />
        <ArrowDown size={13} /> Navigate <CornerDownLeft size={13} /> Choose
        <span>Esc</span> Close
      </div>
    </Dialog>
  )
}
