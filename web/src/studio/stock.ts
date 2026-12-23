import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { desktop, mac } from '../platform'

export type Stock = {
  id: string
  title: string
  system: 'macOS' | 'Windows' | 'Linux'
  downloadBytes?: number
}
const priorities = [
  'Sonoma',
  'Big Sur Graphic',
  'Monterey Graphic',
  'Catalina',
  'Ventura Graphic',
  'Mac Purple',
  'Radial Sky Blue',
  'iMac Green',
  'Mac Yellow',
  'iMac Pink',
  'Mac Blue',
  'iMac Blue',
  'iMac Orange',
  'iMac Silver',
  'Mac Pink',
  'iMac Purple',
  'iMac Yellow',
  'Golden Gate',
  'DefaultAerial',
  'Big Sur',
  'Catalina Sunset',
  'The Lake',
  'Solar Gradients',
  'Big Sur Coastline',
  'Big Sur Road',
  'Catalina Coast',
  'Chroma Blue',
  'Chroma Red',
]
// The bundled desktop app reads its own OS catalogue. A local preview on a
// Mac can also have a private set provisioned beside its HTML by the preview
// command. Public sites and authenticated API requests never use this path.
const local =
  !desktop &&
  mac &&
  typeof location !== 'undefined' &&
  ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) &&
  (location.port === '4123' ||
    location.port === '5135' ||
    (typeof document !== 'undefined' && !!document.querySelector('meta[name="stillcut-local-stock"]')))
const gallery = '/local-wallpapers/'
// The practice project is generated locally. A public build always starts
// with our own artwork. Do not send a screen or wallpaper file to a service.
export async function exampleWallpaper() {
  if (mac && (local || desktop)) {
    try {
      const choice = featured((await installed()).filter(item => !item.downloadBytes))[0]
      if (choice) return await stockImage(choice)
    } catch {
      /* The example still opens when a system asset is unavailable. */
    }
  }
  return '/glacier.svg'
}
let stock: Promise<Stock[]> | undefined
let ready: Stock[] | undefined
export function installed() {
  stock ??= (async (): Promise<Stock[]> => {
    if (desktop) {
      const result = await invoke<Stock[]>('system_wallpapers')
      return Array.isArray(result) ? result : []
    }
    if (!local) return []
    const result = await fetch(gallery + 'catalog.json', {
      credentials: 'omit',
      cache: 'no-cache',
      redirect: 'error',
    })
    if (!result.ok) return []
    const data = await result.json()
    if (!Array.isArray(data)) return []
    return data.filter(
      item =>
        item?.system === 'macOS' &&
        priorities.includes(item.title) &&
        item.id === item.title.toLowerCase().replaceAll(' ', '-'),
    )
  })().then(items => (ready = items))
  return stock
}
export function useInstalled() {
  const [list, set] = useState(ready)
  useEffect(() => {
    if (!desktop && !local) return
    let mounted = true
    void installed()
      .then(items => {
        if (mounted) set(items)
      })
      .catch(() => {
        if (mounted) set([])
      })
    return () => {
      mounted = false
    }
  }, [])
  return list
}
export function featured(items: Stock[]) {
  const rank = (item: Stock) => {
    const index = priorities.indexOf(item.title)
    return index === -1 ? 100 : index
  }
  return items
    .filter(item => item.system === 'macOS')
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 6)
}

const last = new Map<string, string>()
export const needsDownload = (item: Stock) => !!item.downloadBytes && !last.has(item.id)
export const fileSize = (item: Stock) => Math.ceil((item.downloadBytes || 0) / 1_000_000) + ' MB'
export function stockId(image?: string) {
  if (image?.startsWith('data:image/jpeg;')) {
    for (const [id, pixels] of last) if (image === pixels) return id
  }
  return undefined
}
const pending = new Map<string, Promise<string>>()
export function stockImage(item: Stock, thumbnail = false, download = false) {
  const key = (thumbnail ? 'thumb-' : 'full-') + item.id
  const cached = !thumbnail && last.get(item.id)
  if (cached) return Promise.resolve(cached)
  const running = pending.get(key)
  if (running) return running
  const task = (async () => {
    let pixels: string
    if (desktop) {
      pixels = await invoke<string>('system_wallpaper', {
        id: item.id,
        thumbnail,
        download: download && !thumbnail && needsDownload(item),
      })
    } else {
      if (!local || !ready?.includes(item)) throw new Error('This wallpaper isn’t installed.')
      const url = gallery + item.id + (thumbnail ? '-thumb.jpg' : '.jpg')
      if (thumbnail) return url
      const result = await fetch(url, { credentials: 'omit', redirect: 'error' })
      if (!result.ok) throw new Error('That wallpaper is unavailable.')
      const blob = await result.blob()
      if (blob.type !== 'image/jpeg' || blob.size > 1_049_970)
        throw new Error('Choose a supported system wallpaper.')
      const reader = new FileReader()
      pixels = await new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(new Error('Couldn’t open this wallpaper.'))
        reader.readAsDataURL(blob)
      })
    }
    if (!thumbnail) {
      if (last.size >= 3) last.delete(last.keys().next().value!)
      last.set(item.id, pixels)
    }
    return pixels
  })().finally(() => pending.delete(key))
  pending.set(key, task)
  return task
}
