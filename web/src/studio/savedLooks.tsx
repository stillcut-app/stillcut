import { browserBrands, createProject, type Background, type Project } from '../engine/model'
import { loadImage } from '../engine/media'
import { Renderer } from '../engine/renderer'

// Keep this list explicit. Neither project content nor its title, crop, masks,
// watermark, timing, layout or transforms should travel with a look.
export type Appearance = Pick<
  Project,
  | 'background'
  | 'padding'
  | 'radius'
  | 'border'
  | 'borderColor'
  | 'frame'
  | 'browserBrand'
  | 'browserDark'
  | 'shadow'
>
export type Look = { id: string; name: string; appearance: Appearance }
export type SavedLook = Look & { preview: string; revision: number; updated: number; custom: boolean }
const defaults = createProject({ width: 320, height: 200, duration: 0, video: false })

function original(
  id: string,
  name: string,
  bg: Partial<Background>,
  settings: Partial<Omit<Appearance, 'background'>>,
): Look {
  return {
    id,
    name,
    appearance: {
      padding: 10,
      radius: 24,
      border: 0,
      borderColor: '#ffffff',
      frame: 'none',
      shadow: 24,
      background: { ...defaults.background, ...bg },
      ...settings,
    },
  }
}

export const originals = [
  original('plain', 'Plain', {}, { padding: 0, radius: 0, shadow: 0 }),
  original(
    'paper',
    'Paper',
    { type: 'color', color: '#f3f2ee', noise: 3 },
    { padding: 9, radius: 16, shadow: 16 },
  ),
  original(
    'mist',
    'Mist',
    { type: 'gradient', color: '#eaf5ff', end: '#9ab9e8', angle: 150 },
    { frame: 'mac', border: 2, shadow: 30 },
  ),
  original(
    'clay',
    'Clay',
    { type: 'gradient', color: '#ffeadb', end: '#de957e', angle: 125, noise: 5 },
    { radius: 45, padding: 12, shadow: 28 },
  ),
  original(
    'slate',
    'Slate',
    { type: 'gradient', color: '#414958', end: '#11131a', angle: 154 },
    { frame: 'browser', padding: 9, radius: 15, shadow: 32, border: 2, borderColor: '#687381' },
  ),
  original(
    'summit',
    'Summit',
    { type: 'image', image: '/summit.webp', blur: 4 },
    { padding: 13, radius: 30, border: 2, shadow: 42 },
  ),
]

export const localImage = (value: unknown): value is string =>
  typeof value === 'string' && /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value)

/** Strip dormant image data when a photo has been replaced by a solid fill.
 * Project colors come from the picker or an imported project. Only accept
 * the same color and image formats available to the inspector. */
export function appearance(p: Appearance, walls: string[][]): Appearance {
  const b = p.background
  const bg = { ...defaults.background }
  const color = (value: string) => {
    if (!/^#[a-f\d]{6}$/i.test(value)) throw new Error('Choose a color from the inspector before saving.')
    return value.toLowerCase()
  }
  const number = (value: number, max: number) => {
    if (!Number.isFinite(value) || value < 0 || value > max)
      throw new Error('This look has unsupported settings.')
    return value
  }
  if (
    !['none', 'mac', 'browser'].includes(p.frame) ||
    (p.browserBrand !== undefined && !browserBrands.includes(p.browserBrand)) ||
    (p.browserDark !== undefined && typeof p.browserDark !== 'boolean') ||
    !['none', 'image', 'color', 'gradient'].includes(b.type)
  )
    throw new Error('This look has an unsupported background or frame.')
  bg.type = b.type
  if (b.type !== 'none') bg.noise = number(b.noise, 100)
  if (b.type === 'color' || b.type === 'gradient') bg.color = color(b.color)
  if (b.type === 'gradient') {
    bg.end = color(b.end)
    bg.angle = number(b.angle, 360)
  }
  if (b.type === 'image') {
    if (!walls.some(([src]) => src === b.image) && !localImage(b.image))
      throw new Error('Choose a bundled wallpaper or upload an image before saving this look.')
    bg.image = b.image
    bg.blur = number(b.blur, 100)
  }
  return {
    background: bg,
    padding: number(p.padding, 49),
    radius: number(p.radius, 500),
    border: number(p.border, 100),
    borderColor: p.border > 0 ? color(p.borderColor) : defaults.borderColor,
    frame: p.frame,
    ...(p.frame === 'browser' && p.browserBrand
      ? { browserBrand: p.browserBrand, browserDark: p.browserDark ?? false }
      : {}),
    shadow: number(p.shadow, 150),
  }
}

export function matches(a: Appearance | undefined, b: Appearance) {
  if (!a) return false
  const bg = a.background,
    other = b.background
  return (
    a.padding === b.padding &&
    a.radius === b.radius &&
    a.border === b.border &&
    a.borderColor === b.borderColor &&
    a.frame === b.frame &&
    (a.frame !== 'browser' || (a.browserBrand === b.browserBrand && !!a.browserDark === !!b.browserDark)) &&
    a.shadow === b.shadow &&
    bg.type === other.type &&
    bg.color === other.color &&
    bg.end === other.end &&
    bg.angle === other.angle &&
    bg.image === other.image &&
    bg.blur === other.blur &&
    bg.noise === other.noise
  )
}

// Use the same compositor as the editor with a bundled reference photo.
// Never read or cache the user's recording or screenshot for a thumbnail.
let reference: Promise<HTMLCanvasElement> | undefined
async function referencePhoto() {
  const image = await loadImage('/valley.webp')
  const canvas = document.createElement('canvas')
  canvas.width = 480
  canvas.height = 300
  const ctx = canvas.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}
export async function thumbnail(style: Appearance) {
  const sample = await (reference ??= referencePhoto().catch(e => {
    reference = undefined
    throw e
  }))
  const canvas = document.createElement('canvas')
  canvas.width = 320
  canvas.height = 200
  const renderer = new Renderer(canvas)
  try {
    const doc = { ...defaults, ...style }
    await renderer.prepare(doc)
    renderer.draw(sample, sample, doc, 0)
    const data = canvas.toDataURL('image/webp', 0.9)
    if (!localImage(data)) throw new Error('Couldn’t create a look preview.')
    return data
  } finally {
    renderer.dispose()
    canvas.width = canvas.height = 0
  }
}

// Store gallery metadata and full-resolution custom wallpapers separately.
// Opening the picker should only read thumbnails, regardless of image count.
const storageError = 'Couldn’t access saved looks on this device. Check available storage and try again.'
const changedError = 'This look changed in another window. Reopen Looks and try again.'
function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('stillcut-looks', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('looks', { keyPath: 'id' })
      request.result.createObjectStore('images')
    }
    request.onerror = () => reject(new Error(storageError))
    request.onsuccess = () => resolve(request.result)
  })
}

function read<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onerror = () => reject(new Error(storageError))
    request.onsuccess = () => resolve(request.result)
  })
}

export async function listLooks() {
  const db = await open()
  try {
    const rows = await read<SavedLook[]>(db.transaction('looks').objectStore('looks').getAll())
    return rows
      .filter(
        r =>
          r?.appearance?.background &&
          typeof r.id === 'string' &&
          typeof r.name === 'string' &&
          localImage(r.preview),
      )
      .sort((a, b) => b.updated - a.updated)
  } finally {
    db.close()
  }
}

export async function restoreLook(item: SavedLook, walls: string[][]) {
  if (!item.custom) return appearance(item.appearance, walls)
  const db = await open()
  try {
    // Both requests share a snapshot, even if a second window is updating a wallpaper.
    const tx = db.transaction(['looks', 'images'])
    const [row, image] = await Promise.all([
      read<SavedLook>(tx.objectStore('looks').get(item.id)),
      read<unknown>(tx.objectStore('images').get(item.id)),
    ])
    if (row?.revision !== item.revision) throw new Error(changedError)
    if (!localImage(image)) throw new Error('The saved background image is no longer available.')
    return appearance({ ...item.appearance, background: { ...item.appearance.background, image } }, walls)
  } finally {
    db.close()
  }
}

/** Save, rename or remove both parts atomically. Check the revision so an
 * older editor window cannot clobber newer changes to the same look. */
export async function writeLook(
  previous: SavedLook | undefined,
  name?: string,
  next?: { style: Appearance; preview: string },
) {
  const id = previous?.id || crypto.randomUUID()
  const style = next?.style || previous?.appearance
  const preview = next?.preview || previous?.preview
  const image = next?.style.background.image
  const custom = next ? localImage(image) : !!previous?.custom
  if (name !== undefined && (!name.trim() || !style || !localImage(preview)))
    throw new Error('Give the look a name and a valid appearance.')
  const row: SavedLook | undefined =
    name && style && preview
      ? {
          id,
          name,
          preview,
          custom,
          revision: (previous?.revision || 0) + 1,
          updated: Date.now(),
          appearance: custom ? { ...style, background: { ...style.background, image: undefined } } : style,
        }
      : undefined
  const db = await open()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['looks', 'images'], 'readwrite')
      const index = tx.objectStore('looks')
      const images = tx.objectStore('images')
      const check = index.get(id)
      let error = storageError
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(new Error(error))
      check.onsuccess = () => {
        if (check.result?.revision !== previous?.revision) {
          error = changedError
          tx.abort()
          return
        }
        if (row) index.put(row)
        else index.delete(id)
        if (!row?.custom) images.delete(id)
        else if (image) images.put(image, id)
      }
    })
    return row
  } finally {
    db.close()
  }
}
