import type { Project, Media } from './engine/model'
import { appearance, changeAppearance, type Appearance } from './theme'
import {
  desktop,
  duplicateFile,
  forgetFile,
  id,
  pinBlob,
  pinFile,
  rememberOriginal,
  type Source,
} from './platform'

export type Mode = 'static' | 'motion'
export interface Saved {
  id: string
  clip?: boolean
  importKey?: string
  cloud?: { origin: string; id: string; revision: number; syncedAt: number }
  /** Absent on projects created before concurrent edit protection. */
  revision?: number
  title: string
  created: number
  updated: number
  tags: string[]
  star: boolean
  video: boolean
  width: number
  height: number
  seconds: number
  thumb: string
}
export interface Work extends Saved {
  transcript?: { start: number; end: number; text: string }[]
  importDetails?: {
    provider: 'loom' | 'cap' | 'other'
    fileName: string
    description?: string
    transcript?: string
    chapters?: { time: number; title: string }[]
  }
  source: Source
  doc?: Project
  mode: Mode
  points?: { time: number; x: number; y: number }[]
  cursor?: number
  stored?: boolean
  // The player still owns this private temporary path until it closes.
  cacheRecording?: boolean
}
let initializing: Promise<IDBDatabase> | undefined
function database() {
  return (initializing ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('stillcut-projects', 1)
    req.onupgradeneeded = () => {
      for (const name of ['list', 'source', 'document']) req.result.createObjectStore(name)
    }
    req.onerror = () => {
      initializing = undefined
      reject(req.error)
    }
    req.onsuccess = () => {
      req.result.onclose = () => {
        // The browser can close a backing store under memory pressure.
        // Open a new connection on the next visit or retry.
        initializing = undefined
      }
      req.result.onversionchange = () => {
        req.result.close()
        initializing = undefined
      }
      resolve(req.result)
    }
  }))
}
function waitFor<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((ok, no) => {
    request.onsuccess = () => ok(request.result)
    request.onerror = () => no(request.error)
  })
}
async function write(fn: (tx: IDBTransaction) => void) {
  const db = await database()
  await new Promise<void>((ok, no) => {
    const tx = db.transaction(['list', 'source', 'document'], 'readwrite')
    tx.oncomplete = () => ok()
    // Error events bubble from individual requests before tx.error is available.
    // Wait for rollback so a failed Blob write can be retried safely.
    tx.onabort = () => no(tx.error || new Error('Local storage is unavailable.'))
    try {
      fn(tx)
    } catch (error) {
      tx.abort()
      no(error)
    }
  })
}
export async function listProjects(): Promise<Saved[]> {
  const db = await database()
  return (await waitFor<Saved[]>(db.transaction('list').objectStore('list').getAll())).sort(
    (a, b) => b.updated - a.updated,
  )
}
export async function projectById(key: string): Promise<Work> {
  const db = await database()
  const tx = db.transaction(['list', 'source', 'document'])
  const [detail, source, doc] = await Promise.all(
    ['list', 'source', 'document'].map(name => waitFor(tx.objectStore(name).get(key))),
  )
  if (!detail || !source) throw new Error('This project is no longer available on your device.')
  const media = source.kind === 'chunks' ? await loadChunks(db, key, source) : source
  return { ...detail, source: media, ...doc, stored: true }
}
// Some private browser profiles permit binary buffers but reject Blob values.
// Only those profiles pay for conversion. Never buffer a second whole recording.
type ChunkIndex = { kind: 'chunks'; type: string; count: number; size: number }
const chunksOf = (key: string) => IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER])
async function loadChunks(db: IDBDatabase, key: string, index: ChunkIndex) {
  const parts: Blob[] = []
  for (let i = 0; i < index.count; i++) {
    const bytes = await waitFor(db.transaction('source').objectStore('source').get([key, i]))
    if (!(bytes instanceof ArrayBuffer)) throw new Error('Part of this project is missing on this device.')
    parts.push(new Blob([bytes]))
  }
  const blob = new Blob(parts, { type: index.type })
  if (blob.size !== index.size) throw new Error('This project’s original is incomplete.')
  return blob
}
async function writeChunks(key: string, blob: Blob): Promise<ChunkIndex> {
  const size = 4 * 1024 * 1024
  let count = 0
  for (let start = 0; start < blob.size; start += size) {
    const buffer = await blob.slice(start, start + size).arrayBuffer()
    await write(tx => {
      tx.objectStore('source').put(buffer, [key, count])
    })
    count++
  }
  return { kind: 'chunks', count, size: blob.size, type: blob.type }
}
export function info(work: Work): Saved {
  const { source, doc, mode, points, cursor, stored, cacheRecording, importDetails, transcript, ...meta } =
    work
  return meta
}
export class ProjectChanged extends Error {
  constructor() {
    super('This project changed or was deleted in another window. Your edits haven’t overwritten it.')
  }
}

// Reads and writes share the same transaction. Another tab cannot change the
// project between comparing the revision and saving the document and preview.
async function change(
  meta: Saved,
  existing: boolean,
  update: (tx: IDBTransaction, revision: number) => void,
) {
  const expected = meta.revision ?? 0
  const revision = expected + 1
  let failure: unknown
  try {
    await write(tx => {
      const check = tx.objectStore('list').get(meta.id)
      check.onsuccess = () => {
        const row = check.result as Saved | undefined
        try {
          if (existing ? !row || (row.revision ?? 0) !== expected : !!row) throw new ProjectChanged()
          update(tx, revision)
          // In WebKit a new browser source can be a File whose bytes are
          // prepared asynchronously. Let that transaction finish naturally
          // so a failed Blob write rolls back metadata and can retry in chunks.
          // Edits and native paths contain no Blob. Promptly flush those even
          // when the app is hidden. write() always waits for the result.
          if (existing || desktop) tx.commit?.()
        } catch (e) {
          failure = e
          tx.abort()
        }
      }
    })
  } catch (e) {
    throw failure ?? e
  }
  return revision
}
export async function updateInfo(meta: Saved) {
  await change(meta, true, (tx, revision) => {
    tx.objectStore('list').put({ ...meta, revision }, meta.id)
  })
}

/** Apply one library action atomically. If a single source changed in another
 * window, leave the entire selection untouched and let the user review it. */
export async function organizeProjects(items: Saved[], action: { star: boolean } | { tags: string[] }) {
  const unique = new Map(items.map(item => [item.id, item]))
  if (!unique.size) return
  let issue: Error | undefined
  try {
    await write(tx => {
      const store = tx.objectStore('list')
      for (const [key, expected] of unique) {
        const request = store.get(key)
        request.onsuccess = () => {
          const current: Saved | undefined = request.result
          if (!current || (current.revision ?? 0) !== (expected.revision ?? 0)) {
            issue = new ProjectChanged()
            return tx.abort()
          }
          const patch = 'tags' in action ? { tags: [...new Set([...current.tags, ...action.tags])] } : action
          if (
            'tags' in patch &&
            (patch.tags.length > 14 || patch.tags.some(t => !t.trim() || t.length > 40))
          ) {
            issue = new Error('Each project supports 14 tags of up to 40 characters each.')
            return tx.abort()
          }
          store.put({ ...current, ...patch, revision: (current.revision ?? 0) + 1 }, key)
        }
      }
    })
  } catch (e) {
    throw issue ?? e
  }
}

// Start retaining an incoming recording before decoding. The editor can show
// the first frame while a large source is still being written. Never pin it twice.
const originals = new WeakMap<Work, Promise<void>>()
export function retainOriginal(work: Work) {
  let pending = originals.get(work)
  if (!pending) {
    pending = work.stored ? Promise.resolve() : persist(work)
    originals.set(work, pending)
  }
  return pending
}
export function pendingOriginal(work: Work) {
  return originals.get(work) ?? Promise.resolve()
}
export async function persist(work: Work) {
  // Keep the original in the same private media directory as native captures.
  // WKWebView may deny Blob writes even when ordinary IndexedDB storage works.
  let path: string | undefined
  if (desktop && !work.stored) {
    if (work.source instanceof Blob) path = await pinBlob(work.source)
    else if (work.cacheRecording) path = await duplicateFile(work.source)
  }
  const commit = (source: Source | ChunkIndex) =>
    change(work, !!work.stored, (tx, revision) => {
      if (!work.stored) tx.objectStore('source').put(source, work.id)
      tx.objectStore('list').put({ ...info(work), revision }, work.id)
      tx.objectStore('document').put(
        {
          doc: work.doc,
          mode: work.mode,
          points: work.points,
          cursor: work.cursor,
          importDetails: work.importDetails,
          transcript: work.transcript,
        },
        work.id,
      )
    })
  try {
    work.revision = await commit(path ?? work.source)
  } catch (e) {
    if (path) await forgetFile(path).catch(() => {})
    if (
      desktop ||
      work.stored ||
      !(work.source instanceof Blob) ||
      !(e instanceof DOMException) ||
      !['UnknownError', 'DataCloneError', 'NotSupportedError'].includes(e.name)
    )
      throw e
    try {
      work.revision = await commit(await writeChunks(work.id, work.source))
    } catch (failure) {
      await write(tx => {
        tx.objectStore('source').delete(chunksOf(work.id))
      }).catch(() => {})
      throw failure
    }
  }
  if (path && work.source instanceof Blob) rememberOriginal(work.source, path)
  work.stored = true
}
export async function saveCopy(work: Work, title?: string) {
  const now = Date.now() / 1000
  const source = desktop && typeof work.source === 'string' ? await duplicateFile(work.source) : work.source
  const copy: Work = {
    ...work,
    id: id(),
    stored: false,
    cacheRecording: undefined,
    revision: undefined,
    source,
    cloud: undefined,
    importKey: undefined,
    title: title || work.title.slice(0, 93) + ' copy',
    created: now,
    updated: now,
  }
  try {
    await persist(copy)
    return copy
  } catch (e) {
    if (desktop && typeof source === 'string') await forgetFile(source).catch(() => {})
    throw e
  }
}
export async function deleteProject(meta: Saved) {
  const key = meta.id
  let path: string | undefined
  let document: unknown
  let last: Saved | undefined
  await change(meta, true, tx => {
    if (desktop) {
      const source = tx.objectStore('source').get(key)
      const details = tx.objectStore('list').get(key)
      const doc = tx.objectStore('document').get(key)
      source.onsuccess = () => {
        if (typeof source.result === 'string') path = source.result
      }
      details.onsuccess = () => {
        last = details.result
      }
      doc.onsuccess = () => {
        document = doc.result
      }
    }
    for (const t of ['list', 'source', 'document']) tx.objectStore(t).delete(key)
    tx.objectStore('source').delete(chunksOf(key))
  })
  if (desktop && path) {
    try {
      await forgetFile(path)
    } catch (e) {
      // Restore the exact previous row when the OS declined file removal.
      await write(tx => {
        tx.objectStore('source').add(path, key)
        tx.objectStore('list').add(last, key)
        tx.objectStore('document').add(document, key)
      })
      throw e
    }
  }
}
export async function createWork(
  source: Source,
  title: string,
  video: boolean,
  seconds?: number,
  points?: Work['points'],
  keepInCache = false,
): Promise<Work> {
  const now = Date.now() / 1000
  const cacheRecording = keepInCache && video && desktop && typeof source === 'string'
  if (typeof source === 'string' && desktop && !cacheRecording) source = await pinFile(source)
  return {
    id: id(),
    title,
    created: now,
    updated: now,
    tags: [],
    star: false,
    video,
    width: 0,
    height: 0,
    seconds: seconds || 0,
    thumb: '',
    source,
    cacheRecording,
    points,
    mode: video ? 'motion' : 'static',
  }
}
export function makeThumb(el: HTMLCanvasElement | Media['element']) {
  const w = 'videoWidth' in el ? el.videoWidth : 'naturalWidth' in el ? el.naturalWidth : el.width
  const h = 'videoHeight' in el ? el.videoHeight : 'naturalHeight' in el ? el.naturalHeight : el.height
  if (!(w && h)) return ''
  const c = document.createElement('canvas'),
    s = Math.min(1, 640 / w, 400 / h)
  c.width = Math.round(w * s)
  c.height = Math.round(h * s)
  const ctx = c.getContext('2d')
  if (!ctx) return ''
  ctx.fillStyle = '#f6f7fa'
  ctx.fillRect(0, 0, c.width, c.height)
  try {
    ctx.drawImage(el, 0, 0, c.width, c.height)
    return c.toDataURL('image/jpeg', 0.78)
  } catch {
    return ''
  }
}

export type Preferences = {
  captureDefaults?: import('./capture/defaults').CaptureDefaults
  updates?: boolean
  auto: boolean
  ttl: number
  direct: boolean
  theme: Appearance
  saveLocal: boolean
}

// Keep permission separate from appearance and export defaults. A stale tab
// saving its preferences must never restore a grant that another tab revoked.
export const consentKey = 'sc-auto-upload'
export type Consent = { origin: string; device: string; grant: string }

export function readConsent(): Consent | undefined {
  try {
    const raw = localStorage.getItem(consentKey)
    if (!raw) return
    const value = JSON.parse(raw)
    if (
      typeof value?.origin === 'string' &&
      value.origin &&
      typeof value.device === 'string' &&
      value.device &&
      typeof value.grant === 'string' &&
      value.grant
    )
      return value
  } catch {
    // Some profiles deny reads but still allow deletion. Do not revive the
    // old grant on reload if access later returns.
    clearConsent()
  }
}

export function clearConsent(): boolean {
  try {
    localStorage.removeItem(consentKey)
    return true
  } catch {
    // Fall through when the browser only allows overwriting the value.
  }
  try {
    localStorage.setItem(consentKey, '')
    return true
  } catch {
    return false
  }
}

export function grantConsent(origin: string, device: string): Consent | undefined {
  const consent = { origin, device, grant: id() }
  try {
    localStorage.setItem(consentKey, JSON.stringify(consent))
    if (readConsent()?.grant === consent.grant) return consent
  } catch {
    // The browser may reject a write even when it permits reads.
  }
  clearConsent()
}

export function readPrefs(): Preferences {
  const defaults: Preferences = { auto: false, ttl: 0, direct: false, theme: appearance(), saveLocal: true }
  try {
    // Legacy profiles stored only a boolean. They need fresh, scoped consent.
    return {
      ...defaults,
      ...JSON.parse(localStorage.getItem('sc-prefs') || '{}'),
      theme: appearance(),
      auto: false,
    }
  } catch {
    return defaults
  }
}
export function savePrefs(pref: Preferences) {
  const savedTheme = changeAppearance(pref.theme)
  try {
    localStorage.setItem('sc-prefs', JSON.stringify({ ...pref, auto: false }))
    return savedTheme
  } catch {
    return false
  }
}
