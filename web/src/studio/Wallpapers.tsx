import { useEffect, useRef, useState } from 'react'
import { installed, stockImage, stockId, needsDownload, fileSize, type Stock } from './stock'
import { Thumbnail } from './WallpaperTile'
import { Check, CloudDownload, ImagePlus, Search, ArrowUpRight } from 'lucide-react'
import { Dialog, ErrorText, Options, Spinner } from '../ui'
import { desktop, mac, message, openBrowser } from '../platform'
import './wallpapers.css'

type Tab = 'installed' | 'kde' | 'files' | 'originals'
const gallery = [
  ['Altai', 'altai.png', 'Alesya Khoteeva'],
  ['Honeywave', 'honeywave.jpg', 'Ken Vermette'],
  ['Ice Cold', 'icecold.png', 'Santiago Cézar'],
] as const
const os = desktop && mac ? 'macOS' : desktop && /win/i.test(navigator.platform) ? 'Windows' : 'Linux'
export default function Wallpapers({
  close,
  apply,
  current,
  importImage,
  providedIndex,
  originals,
  initialDownload,
}: {
  providedIndex?: Stock[]
  initialDownload?: Stock
  originals?: string[][]
  close: () => void
  apply: (image: string) => void
  current?: string
  importImage: (file: File) => Promise<string>
}) {
  const [tab, go] = useState<Tab>(desktop || providedIndex?.length ? 'installed' : 'kde')
  const [index, show] = useState<Stock[] | undefined>(providedIndex)
  const [search, query] = useState('')
  const [loading, busy] = useState('')
  const [offer, ask] = useState(initialDownload)
  const [classic, classics] = useState(false)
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
    void installed()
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
  const legacy = (s: Stock) => s.system === 'macOS' && /^(Catalina|Big Sur|Monterey|Ventura)\b/.test(s.title)
  const matches = index?.filter(
    s => (!classic || legacy(s)) && s.title.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
  )
  if (offer)
    return (
      <Dialog title={offer.title} onClose={close} locked={!!loading} className="wp-sheet wp-confirm">
        <div className="wp-tile">
          <Thumbnail item={offer} priority paused={false} />
        </div>
        <p className="sub">
          Download {fileSize(offer)} from Apple to use this macOS wallpaper. A still image is saved in this
          project. Your desktop stays unchanged.
        </p>
        <ErrorText error={problem} />
        <div className="wp-actions">
          <button
            type="button"
            className="btn small"
            disabled={!!loading}
            onClick={() => {
              fail('')
              if (initialDownload) close()
              else ask(undefined)
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!!loading}
            onClick={() => void choose(offer.title, () => stockImage(offer, false, true))}
          >
            {loading ? (
              <>
                <Spinner size={15} /> Downloading…
              </>
            ) : (
              <>
                <CloudDownload size={15} /> Download &amp; use
              </>
            )}
          </button>
        </div>
      </Dialog>
    )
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
          ...(desktop || index?.length
            ? [{ id: 'installed' as const, content: index?.[0]?.system || os }]
            : []),
          ...(originals ? [{ id: 'originals' as const, content: 'Stillcut' }] : []),
          { id: 'kde', content: 'KDE Plasma' },
          { id: 'files', content: 'My images' },
        ]}
      />
      {tab === 'installed' && (
        <>
          {!!index && index.length > 8 && (
            <div className="wp-filters">
              <label className="wp-search">
                <Search size={16} />
                <input
                  aria-label="Find wallpaper"
                  placeholder="Find wallpaper"
                  value={search}
                  onChange={e => query(e.target.value)}
                />
              </label>
              {index.some(legacy) && (
                <button
                  className="btn small"
                  aria-pressed={classic}
                  onClick={() => {
                    classics(!classic)
                    query('')
                  }}
                >
                  Classics
                </button>
              )}
            </div>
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
                  aria-pressed={stockId(current) === item.id}
                  data-download={needsDownload(item) || undefined}
                  onClick={() =>
                    needsDownload(item) ? ask(item) : void choose(item.title, () => stockImage(item))
                  }
                >
                  <Thumbnail item={item} priority={i < 3} paused={!!loading} />
                  <b>{item.title}</b>
                  {needsDownload(item) && (
                    <small>
                      <CloudDownload size={12} /> {fileSize(item)}
                    </small>
                  )}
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
            {index?.some(needsDownload) ? 'Cloud icons mark optional downloads from Apple. ' : ''}
            The project saves a still copy of the wallpaper you choose.
          </p>
        </>
      )}
      {tab === 'originals' && (
        <div className="wp-grid">
          {originals?.map(([src, label]) => (
            <button
              type="button"
              className="wp-tile"
              key={src}
              aria-label={label + ' wallpaper'}
              aria-pressed={current === src}
              onClick={() => {
                apply(src)
                close()
              }}
            >
              <span>
                <img src={src} alt="" />
                {current === src && <Check size={18} />}
              </span>
              <b>{label}</b>
            </button>
          ))}
        </div>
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
