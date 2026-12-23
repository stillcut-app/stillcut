import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronLeft, Ellipsis, Plus, Trash2 } from 'lucide-react'
import type { Background, Project } from '../engine/model'
import { message } from '../platform'
import { Confirm, Dialog, ErrorText, IconButton, Spinner, useToast } from '../ui'
import type { Edit } from './edit'
import {
  appearance,
  listLooks,
  localImage,
  matches,
  originals,
  restoreLook,
  thumbnail,
  writeLook,
  type Appearance,
  type Look,
  type SavedLook,
} from './savedLooks'

// Keep only the six bundled previews in memory across picker visits.
const previews = new Map<string, Promise<string>>()
const chosen = new WeakMap<Background, { id: string; revision?: number }>()

function Swatch({ look }: { look: Look | SavedLook }) {
  const [src, set] = useState('')
  const saved = 'preview' in look
  useEffect(() => {
    if (saved) return
    let active = true
    let result = previews.get(look.id)
    if (!result) {
      result = thumbnail(look.appearance)
      previews.set(look.id, result)
    }
    result
      .then(url => {
        if (active) set(url)
      })
      .catch(() => previews.delete(look.id))
    return () => {
      active = false
    }
  }, [look, saved])
  const url = 'preview' in look ? look.preview : src
  return url ? <img src={url} alt="" draggable={false} loading="lazy" /> : null
}

function ManageLook({
  item,
  current,
  taken,
  close,
  done,
}: {
  item?: SavedLook
  current?: Appearance
  taken: string[]
  close: () => void
  done: (saved?: SavedLook, changed?: boolean) => void
}) {
  const [name, rename] = useState(item?.name || '')
  const [replace, setReplace] = useState(!item)
  const [remove, setRemove] = useState(false)
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const [snapshot, show] = useState<{ style: Appearance; preview: string }>()
  const preview = snapshot?.style === current ? snapshot?.preview : undefined
  const text = name.trim()
  const conflict = taken.some(n => n.toLowerCase() === text.toLowerCase())
  const canSave = !busy && !!text && !conflict && (replace ? !!current && !!preview : text !== item?.name)
  const custom = useMemo(
    () => (replace ? localImage(current?.background.image) : item?.custom),
    [replace, current, item],
  )
  useEffect(() => {
    if (!replace || !current || preview) return
    let active = true
    thumbnail(current)
      .then(result => {
        if (active) show({ style: current, preview: result })
      })
      .catch(e => {
        if (active) fail(message(e))
      })
    return () => {
      active = false
    }
  }, [current, replace, preview])
  async function save() {
    if (!canSave) return
    setBusy(true)
    fail('')
    try {
      done(await writeLook(item, text, replace ? snapshot : undefined), replace)
    } catch (e) {
      fail(message(e))
      setBusy(false)
    }
  }
  const picture = replace ? preview : item?.preview
  return (
    <Dialog
      title={item ? 'Edit look' : 'Save look'}
      onClose={close}
      locked={busy || remove}
      className="look-dialog"
    >
      <form
        onSubmit={e => {
          e.preventDefault()
          void save()
        }}
      >
        <div className="dialog-content">
          <div className="look-form">
            <div className="look-sample">{picture && <img src={picture} alt="Appearance preview" />}</div>
            <label className="field">
              Look name
              <input
                autoFocus
                className="textbox"
                value={name}
                onChange={e => rename(e.target.value)}
                maxLength={40}
                placeholder="My look"
                disabled={busy}
                aria-invalid={conflict}
              />
            </label>
          </div>
          {item && (
            <label className="look-replace">
              <input
                type="checkbox"
                checked={replace}
                onChange={e => {
                  setReplace(e.target.checked)
                  fail('')
                }}
                disabled={!current || busy}
              />
              Replace with current settings
            </label>
          )}
          <p className="sub">
            {custom
              ? 'This look stores the custom background image and appearance settings on this device.'
              : 'Your background, padding, corners, border, window frame and shadow are saved on this device.'}
          </p>
        </div>
        <ErrorText error={conflict ? 'Choose a different look name.' : error} />
        <div className="dialog-actions">
          {item && (
            <IconButton
              label="Delete look"
              className="danger"
              onClick={() => setRemove(true)}
              disabled={busy}
            >
              <Trash2 size={17} />
            </IconButton>
          )}
          <button type="button" className="btn quiet" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!canSave}>
            {busy && <Spinner size={15} />}
            {item ? 'Update look' : 'Save look'}
          </button>
        </div>
      </form>
      {remove && item && (
        <Confirm
          title="Delete look?"
          body={
            'Remove “' + item.name + '” from this device? Projects that use it will keep their appearance.'
          }
          label="Delete look"
          onClose={() => setRemove(false)}
          onConfirm={async () => {
            await writeLook(item)
            done()
          }}
        />
      )}
    </Dialog>
  )
}

export default function Looks({
  doc,
  edit,
  walls,
  close,
}: {
  doc: Project
  edit: Edit
  walls: string[][]
  close: () => void
}) {
  const [saved, setSaved] = useState<SavedLook[]>([])
  const [ready, setReady] = useState(false)
  const [problem, setProblem] = useState('')
  const [manage, setManage] = useState<SavedLook | 'new'>()
  const [preferred, setPreferred] = useState(chosen.get(doc.background)?.id)
  const attempt = useRef(0)
  const back = useRef<HTMLButtonElement>(null)
  const toast = useToast()
  const current = useMemo(() => {
    try {
      return appearance(doc, walls)
    } catch {
      return undefined
    }
  }, [doc, walls])
  useLayoutEffect(() => {
    const pane = back.current?.closest('.ins-scroll')
    if (pane) pane.scrollTop = 0
    back.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    let active = true
    listLooks()
      .then(rows => {
        if (active) {
          setSaved(rows)
          setReady(true)
        }
      })
      .catch(e => {
        if (active) setProblem(message(e))
      })
    return () => {
      active = false
      attempt.current++
    }
  }, [])

  const isMatch = (look: Look | SavedLook) => {
    if (!('custom' in look) || !look.custom) return matches(current, look.appearance)
    const last = chosen.get(doc.background)
    if (!last || last.id !== look.id || last.revision !== look.revision) return false
    return matches(current, {
      ...look.appearance,
      background: {
        ...look.appearance.background,
        image: current?.background.image,
      },
    })
  }
  const options = [...saved, ...originals]
  const selected = options.find(o => o.id === preferred && isMatch(o)) || options.find(isMatch)
  async function apply(look: Look | SavedLook) {
    const request = ++attempt.current
    try {
      const style = 'preview' in look ? await restoreLook(look, walls) : appearance(look.appearance, walls)
      if (request !== attempt.current) return
      const same = matches(current, style)
      chosen.set(same ? doc.background : style.background, {
        id: look.id,
        revision: 'revision' in look ? look.revision : undefined,
      })
      setPreferred(look.id)
      // Exactly one history entry per change, regardless of the number of fields.
      if (!same) edit({ browserBrand: undefined, browserDark: undefined, ...style })
    } catch (e) {
      if (request === attempt.current) toast(message(e), true)
    }
  }
  function open(item: SavedLook | 'new') {
    attempt.current++
    if (item === 'new' && !current) {
      toast('Choose a supported background and colors before saving a look.', true)
      return
    }
    setManage(item)
  }
  function done(row?: SavedLook, changed?: boolean) {
    if (!manage) return
    const old = manage === 'new' ? undefined : manage
    const rest = saved.filter(o => o.id !== old?.id)
    setSaved(row ? [row, ...rest] : rest)
    if (row && (changed || old?.id === selected?.id)) {
      chosen.set(doc.background, { id: row.id, revision: row.revision })
      setPreferred(row.id)
    }
    setManage(undefined)
    if (row) {
      const pane = back.current?.closest('.ins-scroll')
      if (pane) pane.scrollTop = 0
    }
    toast(row ? (old ? 'Look updated' : 'Look saved') : 'Look deleted')
  }
  function tile(item: Look | SavedLook) {
    const active = selected?.id === item.id
    return (
      <div key={item.id} className={'look-tile' + ('preview' in item ? ' saved' : '')}>
        <button
          type="button"
          className="look-apply"
          aria-pressed={active}
          aria-label={'Apply ' + item.name + ' look'}
          onClick={() => void apply(item)}
          title={item.name}
        >
          <span className="look-sample">
            <Swatch look={item} />
            {active && (
              <i>
                <Check size={12} />
              </i>
            )}
          </span>
          <span className="look-name">{item.name}</span>
        </button>
        {'preview' in item && (
          <IconButton label={'Edit ' + item.name + ' look'} onClick={() => open(item)} aria-haspopup="dialog">
            <Ellipsis size={15} />
          </IconButton>
        )}
      </div>
    )
  }
  return (
    <section
      className="looks-picker"
      aria-label="Looks"
      onKeyDown={e => {
        if (e.key !== 'Escape' || manage) return
        e.preventDefault()
        close()
      }}
    >
      <div className="looks-head">
        <button
          type="button"
          ref={back}
          className="looks-back"
          onClick={close}
          aria-label="Back to background"
        >
          <ChevronLeft size={16} />
          Looks
        </button>
        <button
          type="button"
          className="looks-add"
          onClick={() => open('new')}
          disabled={!ready}
          aria-haspopup="dialog"
          aria-label="Save look"
        >
          <Plus size={14} />
          Save
        </button>
      </div>
      <ErrorText error={problem} />
      {saved.length > 0 && (
        <>
          <h3>My looks</h3>
          <div className="looks-grid">{saved.map(tile)}</div>
          <h3>Stillcut</h3>
        </>
      )}
      <div className="looks-grid">{originals.map(tile)}</div>
      {manage && (
        <ManageLook
          item={manage === 'new' ? undefined : manage}
          current={current}
          taken={options.filter(o => o !== manage).map(o => o.name)}
          close={() => setManage(undefined)}
          done={done}
        />
      )}
    </section>
  )
}
