import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Check, ImagePlus, Monitor, Search, ArrowUpRight } from 'lucide-react'
import { Dialog, ErrorText, Options, Spinner } from '../ui'
import { desktop, mac, message, openBrowser } from '../platform'
import './wallpapers.css'

type Stock = { id: string; title: string; system: 'macOS' | 'Windows' | 'Linux' }
type Tab = 'installed' | 'kde' | 'files'
const gallery = [
  ['Altai', 'altai.png', 'Alesya Khoteeva'],
  ['Honeywave', 'honeywave.jpg', 'Ken Vermette'],
  ['Ice Cold', 'icecold.png', 'Santiago Cézar'],
] as const
const os = desktop && mac ? 'macOS' : desktop && /win/i.test(navigator.platform) ? 'Windows' : 'Linux'
const previews = new Map<string, string>()
// A 208 px tile can still require decoding a 4K file. Keep pending work here,
// where filtering, changing tabs or choosing a wallpaper can drop it before IPC.
const queued = new Set<() => Promise<void>>()
let available = mac ? 2 : 1
function drainPreviews() {
  while (available && queued.size) {
    const next = queued.values().next().value!
    queued.delete(next)
    available--
    void next().finally(() => {
      available++
      drainPreviews()
    })
  }
}

function Thumbnail({ item, priority, paused }: { item: Stock; priority: boolean; paused: boolean }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [src, set] = useState(previews.get(item.id))
  const [error, missing] = useState(false)
  useEffect(() => {
    if (src || error || paused) return
    let active = true
    let observer: IntersectionObserver | undefined
    const fetchPreview = async () => {
      observer?.disconnect()
      try {
        let data = previews.get(item.id)
        if (!data) {
          data = await invoke<string>('system_wallpaper', { id: item.id, thumbnail: true })
          if (previews.size >= 72) previews.delete(previews.keys().next().value!)
          previews.set(item.id, data)
        }
        if (active) set(data)
      } catch {
        if (active) missing(true)
      }
    }
    const enqueue = () => {
      if (!active) return
      queued.add(fetchPreview)
      drainPreviews()
    }
    // Native sheets can be shown before the compositor reports any intersections.
    if (priority || typeof IntersectionObserver === 'undefined') {
      enqueue()
    } else {
      observer = new IntersectionObserver(
        entries => {
          if (entries.at(-1)?.isIntersecting) enqueue()
          else queued.delete(fetchPreview)
        },
        { rootMargin: '25px' },
      )
      observer.observe(ref.current!)
    }
    return () => {
      active = false
      observer?.disconnect()
      queued.delete(fetchPreview)
    }
  }, [item.id, src, priority, error, paused])
  return (
    <span ref={ref}>
      {src ? <img src={src} alt="" /> : error ? <Monitor size={21} /> : <Spinner size={16} />}
    </span>
  )
}

export default function Wallpapers({
  close,
  apply,
  current,
  importImage,
}: {
  close: () => void
  apply: (image: string) => void
  current?: string
  importImage: (file: File) => Promise<string>
}) {
  const [tab, go] = useState<Tab>(desktop ? 'installed' : 'kde')
  const [index, show] = useState<Stock[]>()
  const [search, query] = useState('')
  const [loading, busy] = useState('')
  const [problem, fail] = useState('')
  const [sources, add] = useState<{ file: File; url: string }[]>([])
  const urls = useRef<string[]>([])
  const picker = useRef<HTMLInputElement>(null)
  useEffect(
    () => () => {
      urls.current.forEach(url => URL.revokeObjectURL(url))
    },
    [],
  )
  useEffect(() => {
    if (tab !== 'installed' || index) return
    let active = true
    void invoke<Stock[]>('system_wallpapers')
      .then(data => {
        if (active) show(data)
      })
      .catch(e => {
        if (active) {
          show([])
          fail(message(e))
        }
      })
    return () => {
      active = false
    }
  }, [tab, index])
  async function choose(label: string, read: () => Promise<string>) {
    if (loading) return
    busy(label)
    fail('')
    try {
      const img = await read()
      apply(img)
      close()
    } catch (e) {
      fail(message(e))
      busy('')
    }
  }
  const matches = index?.filter(s => s.title.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  return (
    <Dialog title="Wallpapers" onClose={close} locked={!!loading} className="wp-sheet">
      <Options<Tab>
        label="Wallpaper collection"
        disabled={!!loading}
        value={tab}
        onChange={v => {
          go(v)
          fail('')
        }}
        options={[
          ...(desktop ? [{ id: 'installed' as const, content: index?.[0]?.system || os }] : []),
          { id: 'kde', content: 'KDE Plasma' },
          { id: 'files', content: 'My images' },
        ]}
      />
      {tab === 'installed' && (
        <>
          {!!index && index.length > 8 && (
            <label className="wp-search">
              <Search size={16} />
              <input
                aria-label="Find wallpaper"
                placeholder="Find wallpaper"
                value={search}
                onChange={e => query(e.target.value)}
              />
            </label>
          )}
          {!matches ? (
            <div className="wp-pending">
              <Spinner />
            </div>
          ) : matches.length ? (
            <div className="wp-grid">
              {matches.map((item, i) => (
                <button
                  type="button"
                  className="wp-tile"
                  disabled={!!loading}
                  key={item.id}
                  title={item.title}
                  onClick={() =>
                    void choose(item.title, () =>
                      invoke<string>('system_wallpaper', { id: item.id, thumbnail: false }),
                    )
                  }
                >
                  <Thumbnail item={item} priority={i < 3} paused={!!loading} />
                  <b>{item.title}</b>
                </button>
              ))}
            </div>
          ) : (
            <p className="sub">
              {index?.length
                ? 'No matching wallpaper.'
                : 'No compatible system images found. Try My images or KDE Plasma.'}
            </p>
          )}
          <p className="sub">
            From the stock wallpapers installed on this device. A still copy of the one you choose is saved
            with the project.
          </p>
        </>
      )}
      {tab === 'kde' && (
        <>
          <div className="wp-grid wp-kde">
            {gallery.map(([name, file, credit]) => {
              const src = '/wallpapers/' + file
              return (
                <button
                  type="button"
                  disabled={!!loading}
                  className="wp-tile"
                  aria-label={name + ' wallpaper'}
                  aria-pressed={current === src}
                  key={name}
                  onClick={() =>
                    void choose(name, async () => {
                      const image = new Image()
                      image.src = src
                      await image.decode()
                      return src
                    })
                  }
                >
                  <span>
                    <img src={'/wallpapers/' + file.split('.')[0] + '-thumb.png'} alt="" />
                    {current === src && <Check size={18} />}
                  </span>
                  <b>{name}</b>
                  <small>{credit}</small>
                </button>
              )
            })}
          </div>
          <p className="sub">
            Original 5K Linux wallpapers from KDE Plasma. Credit the artist and review the share-alike terms
            before publishing an adaptation.
          </p>
          <div className="wp-links">
            <button
              className="link"
              onClick={() =>
                void openBrowser('https://invent.kde.org/plasma/plasma-workspace-wallpapers/-/tree/v6.2.0')
              }
            >
              KDE collection <ArrowUpRight size={13} />
            </button>
            <button
              className="link"
              onClick={() => void openBrowser('https://creativecommons.org/licenses/by-sa/4.0/')}
            >
              CC BY-SA 4.0 <ArrowUpRight size={13} />
            </button>
          </div>
        </>
      )}
      {tab === 'files' && (
        <>
          <input
            ref={picker}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/heic,image/heif"
            multiple
            hidden
            onChange={e => {
              const files = Array.from(e.target.files ?? [])
              e.target.value = ''
              const list = files
                .filter(f => f.size > 0 && f.size <= 32 << 20)
                .slice(0, 24)
                .map(file => {
                  const url = URL.createObjectURL(file)
                  urls.current.push(url)
                  return { file, url }
                })
              if (list.length !== files.length) fail('Choose up to 24 images, each 32 MB or smaller.')
              else fail('')
              if (list.length === 1) void choose(list[0].file.name, () => importImage(list[0].file))
              add(list)
            }}
          />
          <button
            disabled={!!loading}
            type="button"
            className="wp-browse"
            onClick={() => picker.current?.click()}
          >
            <ImagePlus size={22} />
            Choose wallpapers
          </button>
          <p className="sub">
            Open your own Windows, macOS or Linux wallpapers. Use JPEG, PNG or WebP. HEIC needs support from
            this device. Only the image you apply becomes part of the project.
          </p>
          {!!sources.length && (
            <div className="wp-grid">
              {sources.map(({ file, url }) => (
                <button
                  className="wp-tile"
                  key={url}
                  type="button"
                  disabled={!!loading}
                  onClick={() => void choose(file.name, () => importImage(file))}
                >
                  <span>
                    <img loading="lazy" src={url} alt="" />
                  </span>
                  <b>{file.name}</b>
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {loading && (
        <div role="status" className="wp-status">
          <Spinner size={14} /> Adding {loading}…
        </div>
      )}
      <ErrorText error={problem} />
    </Dialog>
  )
}
