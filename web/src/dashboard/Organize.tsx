import { useMemo, useState, type FormEvent } from 'react'
import { Check, Folder, Plus, Search } from '../icons'
import { message } from '../platform'
import { organizeProjects, type Saved } from '../projects'
import { Confirm, Dialog, ErrorText, Spinner, useToast } from '../ui'
import { colors, type Collection, type Collections } from './collections'

export type Operation =
  | { kind: 'new' | 'choose'; projects: Saved[] }
  | { kind: 'edit' | 'delete' | 'pick'; folder: Collection }
  | { kind: 'tags'; projects: Saved[] }

type Props = {
  action: Operation
  library: Saved[]
  collections: Collections
  onDone: (visit?: string) => void
  onCancel: () => void
  refresh: () => Promise<void>
}

const colorNames = ['Blue', 'Violet', 'Pink', 'Orange', 'Yellow', 'Green', 'Slate']

export default function Organize({ action, library, collections, onDone, onCancel, refresh }: Props) {
  const toast = useToast()
  const current = 'folder' in action ? action.folder : undefined
  const selected = 'projects' in action ? action.projects : []
  const [name, rename] = useState(current?.name || '')
  const [color, chooseColor] = useState(current?.color || colors[collections.folders.length % colors.length])
  const [filter, search] = useState('')
  const [picked, pick] = useState(new Set<string>())
  const [busy, setBusy] = useState(false)
  const [issue, error] = useState('')
  const [creating, create] = useState(!collections.folders.length)
  const options = useMemo(() => {
    if (action.kind !== 'pick') return []
    const included = new Set(action.folder.items)
    const q = filter.trim().toLowerCase()
    return library.filter(
      item =>
        !included.has(item.id) && (!q || [item.title, ...item.tags].some(t => t.toLowerCase().includes(q))),
    )
  }, [library, action, filter])

  if (action.kind === 'delete')
    return (
      <Confirm
        title="Delete collection?"
        body={<>Remove “{action.folder.name}” from this device? All its projects stay in your library.</>}
        onClose={onCancel}
        label="Delete collection"
        onConfirm={async () => {
          await collections.remove(action.folder)
          toast('Collection deleted')
          onDone('')
        }}
      />
    )
  const changing = action.kind === 'edit'
  const adding = action.kind === 'pick'
  const tagging = action.kind === 'tags'
  const choosing = action.kind === 'choose' && !creating
  const title = choosing
    ? 'Add to collection'
    : adding
      ? 'Add projects'
      : tagging
        ? 'Add tags'
        : changing
          ? 'Edit collection'
          : 'New collection'
  const labels = name
    .split(',')
    .map(s => s.trim().replace(/^#/, '').trim())
    .filter(Boolean)
  const submit = adding
    ? picked.size
      ? 'Add ' + picked.size
      : 'Add projects'
    : tagging
      ? 'Add tags'
      : changing
        ? 'Save changes'
        : 'Create collection'
  async function apply(target?: string) {
    if (busy) return
    error('')
    setBusy(true)
    try {
      const ids = selected.map(p => p.id)
      if (target) {
        await collections.members(target, ids, true)
        toast('Added to collection')
        onDone()
      } else if (action.kind === 'pick') {
        await collections.members(action.folder.id, [...picked], true)
        toast(picked.size === 1 ? 'Project added' : 'Projects added')
        onDone()
      } else if (action.kind === 'edit') {
        await collections.edit(action.folder, name, color)
        toast('Collection updated')
        onDone()
      } else if (action.kind === 'tags') {
        await organizeProjects(selected, { tags: labels })
        await refresh()
        toast('Tags added')
        onDone()
      } else {
        const key = await collections.create(name, color, ids)
        toast('Collection created')
        onDone(key)
      }
    } catch (e) {
      error(message(e))
    } finally {
      setBusy(false)
    }
  }
  function submitForm(e: FormEvent) {
    e.preventDefault()
    if (!choosing) void apply()
  }
  return (
    <Dialog title={title} onClose={onCancel} className="organize-dialog" locked={busy}>
      <form onSubmit={submitForm}>
        {choosing ? (
          <div className="organize-list">
            {collections.folders.map(folder => {
              const included = new Set(folder.items)
              const all = selected.every(p => included.has(p.id))
              return (
                <button
                  type="button"
                  disabled={busy || all}
                  key={folder.id}
                  onClick={() => void apply(folder.id)}
                >
                  <Folder size={19} color={folder.color} weight="duotone" />
                  <span>{folder.name}</span>
                  {all && <Check size={16} aria-label="Already added" />}
                </button>
              )
            })}
            <button
              type="button"
              disabled={busy}
              className="organize-new"
              onClick={() => {
                create(true)
                error('')
              }}
            >
              <Plus size={17} /> New collection
            </button>
          </div>
        ) : adding ? (
          <>
            <label className="lib-search">
              <Search size={16} />
              <input
                autoFocus
                aria-label="Search projects"
                value={filter}
                placeholder="Search projects"
                onChange={e => search(e.target.value)}
              />
            </label>
            <div className="organize-list">
              {!options.length && (
                <p className="sub">
                  {filter
                    ? 'No matching projects'
                    : library.length
                      ? 'All your projects are in this collection.'
                      : 'Capture or import a project first.'}
                </p>
              )}
              {options.map(item => (
                <label key={item.id}>
                  <input
                    type="checkbox"
                    checked={picked.has(item.id)}
                    disabled={busy}
                    onChange={() =>
                      pick(before => {
                        const next = new Set(before)
                        if (next.has(item.id)) next.delete(item.id)
                        else next.add(item.id)
                        return next
                      })
                    }
                  />
                  {item.thumb && <img src={item.thumb} loading="lazy" alt="" />}
                  <span>{item.title}</span>
                </label>
              ))}
            </div>
          </>
        ) : (
          <>
            <label className="organize-field">
              {tagging ? 'Tags, separated by commas' : 'Collection name'}
              <input
                className="textbox"
                placeholder={tagging ? 'Tutorial, release' : 'e.g. Product demos'}
                maxLength={tagging ? 584 : 64}
                value={name}
                onChange={e => rename(e.target.value)}
                autoFocus
                required
              />
            </label>
            {!tagging && (
              <fieldset className="organize-color">
                <legend>Folder color</legend>
                {colors.map((v, i) => (
                  <button
                    type="button"
                    key={v}
                    aria-label={colorNames[i]}
                    aria-pressed={color === v}
                    onClick={() => chooseColor(v)}
                    style={{ backgroundColor: v }}
                  >
                    {color === v && <Check size={15} weight="bold" />}
                  </button>
                ))}
              </fieldset>
            )}
            <p className="sub">
              {tagging
                ? 'Existing tags stay in place.'
                : 'Collections are saved on this device. A project can be in more than one.'}
            </p>
          </>
        )}
        <ErrorText error={issue} />
        {!choosing && (
          <div className="dialog-actions">
            <button className="btn quiet" type="button" disabled={busy} onClick={onCancel}>
              Cancel
            </button>
            <button
              className="btn primary"
              type="submit"
              disabled={busy || (adding ? !picked.size : tagging ? !labels.length : !name.trim())}
            >
              {busy && <Spinner />}
              {submit}
            </button>
          </div>
        )}
      </form>
    </Dialog>
  )
}
