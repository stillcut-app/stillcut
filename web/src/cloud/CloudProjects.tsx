import { useEffect, useRef, useState } from 'react'
import { Cloud, FileImage, Film, LockKeyhole, RefreshCcw, Search, Trash2 } from '../icons'
import { api, fmtBytes, fmtTime, isCancel, message, niceDate, type Library } from '../platform'
import { Confirm, Dialog, ErrorText, IconButton, Spinner, useToast } from '../ui'
import type { Work } from '../projects'
import { openCloud, type CloudItem } from './client'
import { ProjectId } from './ProjectId'
import './cloud.css'

function Preview({ item, device }: { item: CloudItem; device: string }) {
  const el = useRef<HTMLSpanElement>(null)
  const [image, show] = useState('')
  useEffect(() => {
    const cancel = new AbortController()
    const observer = new IntersectionObserver(
      entries => {
        if (!entries.some(x => x.isIntersecting)) return
        observer.disconnect()
        void api<{ thumb: string }>('/api/projects/' + item.id + '/thumbnail', 'GET', undefined, undefined, {
          signal: cancel.signal,
          device,
        })
          .then(({ thumb }) => {
            if (thumb.startsWith('data:image/jpeg;base64,') && !cancel.signal.aborted) show(thumb)
          })
          .catch(() => {})
      },
      { rootMargin: '120px' },
    )
    observer.observe(el.current!)
    return () => {
      observer.disconnect()
      cancel.abort()
    }
  }, [item.id, item.revision, device])
  return (
    <span ref={el} className="file-image">
      {image ? <img alt="" src={image} /> : item.video ? <Film /> : <FileImage />}
      {item.video && <span className="file-duration">{fmtTime(item.duration)}</span>}
    </span>
  )
}

type Props = {
  library?: Library
  locked: boolean
  connecting: boolean
  error: string
  settings: () => void
  local: () => void
  open: (work: Work) => void
  refresh: () => Promise<void>
}
export default function CloudProjects({
  library,
  locked,
  connecting,
  error,
  settings,
  local,
  open,
  refresh,
}: Props) {
  const device = library?.devices.find(x => x.current)?.id
  const [list, set] = useState<CloudItem[]>()
  const [query, search] = useState('')
  const [issue, fail] = useState('')
  const [remove, ask] = useState<CloudItem>()
  const [loading, busy] = useState<AbortController>()
  const toast = useToast()
  const task = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    if (device) {
      fail('')
      void api<CloudItem[]>('/api/projects', 'GET', undefined, undefined, {
        signal: controller.signal,
        device,
      })
        .then(data => {
          if (!controller.signal.aborted) set(data.filter(item => /^[\w-]{22}$/.test(item.id)))
        })
        .catch(e => {
          if (!controller.signal.aborted) fail(message(e))
        })
    } else set(undefined)
    return () => controller.abort()
  }, [library, device])
  useEffect(() => () => task.current?.abort(), [])
  async function edit(item: CloudItem) {
    if (!device || task.current) return
    const c = new AbortController()
    task.current = c
    busy(c)
    try {
      const work = await openCloud(item, device, c.signal)
      if (!c.signal.aborted) open(work)
    } catch (e) {
      if (!isCancel(e)) toast(message(e), true)
    } finally {
      task.current = null
      busy(undefined)
    }
  }
  const visible = list?.filter(x => x.title.toLowerCase().includes(query.toLowerCase().trim()))
  return (
    <main className="lib-body">
      <div className="lib-caption">
        <div>
          <h1>Cloud projects</h1>
          <p className="sub">Private originals and edits on your paired devices.</p>
        </div>
        <button className="btn" onClick={refresh} disabled={connecting}>
          <RefreshCcw className={connecting ? 'spin' : ''} size={15} />
          Refresh
        </button>
      </div>
      {locked || error || issue ? (
        <div className="lib-empty">
          <LockKeyhole size={26} />
          <h2>{locked ? 'Connect your library' : 'Couldn’t load projects'}</h2>
          <ErrorText error={error || issue} />
          <button className="btn primary" onClick={settings}>
            Open settings
          </button>
        </div>
      ) : !list ? (
        <div className="lib-empty">
          <Spinner />
        </div>
      ) : !list.length ? (
        <div className="lib-empty cloud-empty">
          <Cloud size={35} />
          <h2>Pick up on another device</h2>
          <p>
            Open any project and choose Save to cloud. Link your other device in Settings to keep editing
            there.
          </p>
          <div className="cloud-empty-actions">
            <button onClick={settings} className="btn">
              Pair a device
            </button>
            <button className="btn primary" onClick={local}>
              Browse projects
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="lib-tools">
            <label className="lib-search">
              <Search size={16} />
              <input
                aria-label="Search cloud projects"
                type="search"
                value={query}
                onChange={e => search(e.target.value)}
                placeholder="Search cloud projects"
              />
            </label>
          </div>
          {!visible?.length && (
            <div className="lib-empty">
              <h2>No matches</h2>
              <button className="btn" onClick={() => search('')}>
                Clear search
              </button>
            </div>
          )}
          <section className="files grid cloud-grid" aria-label="Cloud projects">
            {visible?.map(x => (
              <article key={x.id} className="file">
                <button className="cloud-open" onClick={() => edit(x)} aria-label={'Open ' + x.title}>
                  <Preview key={x.revision} item={x} device={device!} />
                  <span className="cloud-name">
                    <b>{x.title}</b>
                    <small>
                      {niceDate(x.updated)} · {fmtBytes(x.bytes)}
                    </small>
                  </span>
                </button>
                <div className="cloud-tools">
                  <ProjectId id={x.id} title={x.title} />
                  <IconButton label={'Delete ' + x.title} onClick={() => ask(x)}>
                    <Trash2 size={16} />
                  </IconButton>
                </div>
              </article>
            ))}
          </section>
        </>
      )}
      {loading && (
        <Dialog locked title="Opening project" onClose={() => loading.abort()}>
          <div className="dialog-content">
            <p>The original and edits will be saved on this device.</p>
            <div className="dialog-actions">
              <Spinner />
              <button className="btn" onClick={() => loading.abort()}>
                Cancel
              </button>
            </div>
          </div>
        </Dialog>
      )}
      {remove && (
        <Confirm
          title="Delete cloud project?"
          body={
            <>
              The private original and edits for <strong>{remove.title}</strong> will be removed from this
              server. Local copies and shared links stay available.
            </>
          }
          label="Delete cloud project"
          onClose={() => ask(undefined)}
          onConfirm={async () => {
            await api('/api/projects/' + remove.id, 'DELETE', { revision: remove.revision }, undefined, {
              device,
            })
            set(previous => previous?.filter(x => x.id !== remove.id))
            toast('Cloud project deleted')
            void refresh()
          }}
        />
      )}
    </main>
  )
}
