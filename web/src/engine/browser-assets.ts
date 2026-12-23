import { browserBrands, type BrowserBrand } from './model'
import { loadImage } from './media'

export const browsers: Record<BrowserBrand, { name: string; label: string }> = {
  safari: { name: 'Safari', label: 'Safari' },
  chrome: { name: 'Google Chrome', label: 'Chrome' },
  brave: { name: 'Brave Browser', label: 'Brave' },
  edge: { name: 'Microsoft Edge', label: 'Edge' },
  arc: { name: 'Arc', label: 'Arc' },
  dia: { name: 'Dia', label: 'Dia' },
  helium: { name: 'Helium', label: 'Helium' },
  tor: { name: 'Tor Browser', label: 'Tor' },
}
const icons = new Map<BrowserBrand, Promise<HTMLImageElement | undefined>>()
let catalog: Promise<BrowserBrand[]> | undefined

async function localBrand(brand: BrowserBrand) {
  if (typeof window === 'undefined' || !browserBrands.includes(brand)) return
  // Only these fixed identifiers can resolve to an icon. Neither a project's
  // title nor any user-supplied URL is a valid source. No third-party fetches.
  if ('__TAURI_INTERNALS__' in window) {
    const { invoke } = await import('@tauri-apps/api/core')
    const data = await invoke<string | null>('browser_icon', { brand }).catch(() => null)
    if (data?.startsWith('data:image/png;base64,')) return loadImage(data)
    if (brand !== 'helium') return
  } else if (brand !== 'helium') {
    catalog ??= fetch('/browsers/catalog.json', { credentials: 'omit', redirect: 'error', cache: 'no-cache' })
      .then(async r => (r.ok ? await r.json() : []))
      .then(list => (Array.isArray(list) ? browserBrands.filter(id => list.includes(id)) : []))
      .catch(() => [])
    if (!(await catalog).includes(brand)) return
  }
  return loadImage('/browsers/' + brand + '.png')
}

// Missing marks leave a fully functional, labelled frame and a neutral icon.
export function browserIcon(brand: BrowserBrand) {
  if (!browserBrands.includes(brand)) return Promise.resolve(undefined)
  if (!icons.has(brand))
    icons.set(
      brand,
      localBrand(brand).catch(() => undefined),
    )
  return icons.get(brand)!
}
