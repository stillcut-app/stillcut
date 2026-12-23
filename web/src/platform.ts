import { Channel, convertFileSrc, invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { version } from './version.ts'

const client = typeof window !== 'undefined'
export const desktop = client && '__TAURI_INTERNALS__' in window
export const mac =
  client &&
  /mac/i.test(navigator.platform) &&
  !(/iPhone|iPad/.test(navigator.userAgent) || navigator.maxTouchPoints > 1)
export const mobile =
  client &&
  (/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform)))
export const desktopMac = desktop && mac
export type Item = {
  id: string
  title: string
  video: boolean
  width: number
  height: number
  bytes: number
  duration: number
  created: number
  expires: number | null
  feedback: boolean
  guideRevision?: string
}
export type Device = { id: string; name: string; current: boolean; created: number }
export type Library = { items: Item[]; devices: Device[]; used: number }
export type Config = {
  origin: string
  webOrigin?: string
  storage?: { direct: boolean; endpoint: string | null }
  features?: { transcript: 'off' | 'whisper' | 'openai'; plan: 'off' | 'openai' | 'ollama' }
  operator: string
  location: string
  contact: string
  uploadKey: boolean
  limit: number
  seconds: number
  libraryLimit: number
  maxItems: number
  downloads: string[]
  version: string
}
export type Source = Blob | string
export const offlineConfig: Config = {
  origin: desktop ? 'http://127.0.0.1:4123' : client ? location.origin : 'https://stillcut.invalid',
  operator: 'The operator of this Stillcut server',
  contact: '',
  location: '',
  uploadKey: false,
  limit: 512 * 1024 * 1024,
  seconds: 1800,
  libraryLimit: 2048 * 1024 * 1024,
  maxItems: 500,
  downloads: [],
  version,
}
let base = offlineConfig.origin
let publicSite = base
let bucketEndpoint = ''
export function publicUrl(path = '') {
  return publicSite + path
}
export function href(path = '') {
  return base + path
}
export function localServer() {
  return /^(127\.0\.0\.1|localhost|\[::1\])$/.test(new URL(base).hostname)
}
export function direct(item: Item) {
  return publicUrl('/m/' + item.id + (item.video ? '/clip.mp4' : '/shot.png'))
}
// In a split-domain installation the dashboard uses its own origin for
// playback. Only the links copied for recipients point at the public site.
export function playback(item: Item) {
  const path = '/m/' + item.id + (item.video ? '/clip.mp4' : '/shot.png')
  return desktop ? href(path) : path
}
export function shareUrl(item: Item) {
  return publicUrl('/s/' + item.id)
}
export function thumbnail(item: Item) {
  return href('/m/' + item.id + '/preview.jpg')
}
export function asUrl(input: Source) {
  return typeof input === 'string' && desktop && !/^(?:blob:|data:|http)/.test(input)
    ? convertFileSrc(input)
    : input
}
type WindowLayout = 'workspace' | 'editor' | 'launcher'
let lastResize = Promise.resolve()

// The native command reads the previous window mode before moving and
// resizing. If two calls overlap, the second may see its target as already
// active and the first can leave the wrong size and title bar behind.
export function applyNativeLayout(mode: WindowLayout) {
  const resize = () => invoke<void>('layout', { mode })
  // A failed resize belongs to its caller. Later transitions must still run.
  lastResize = lastResize.then(resize, resize)
  return lastResize
}

export function layout(mode: WindowLayout) {
  if (desktop)
    return applyNativeLayout(mode).catch(async e => {
      await (await import('@tauri-apps/api/window')).getCurrentWindow().show()
      console.error(e)
    })
}
export async function connect(origin: string) {
  base = await invoke<string>('connect', { origin: origin.trim() })
  publicSite = base
  bucketEndpoint = ''
}
export const shortcutActions = ['screenshot', 'display', 'record', 'replay', 'toggle-replay'] as const
export type ShortcutAction = (typeof shortcutActions)[number]
export type ShortcutBindings = Record<ShortcutAction, string | null>
export type ShortcutMap = Record<ShortcutAction, { binding: string | null; global: boolean }>
export const defaultShortcuts: ShortcutBindings = {
  screenshot: 'CmdOrCtrl+Shift+2',
  display: null,
  record: 'CmdOrCtrl+Shift+6',
  replay: 'CmdOrCtrl+Shift+7',
  'toggle-replay': null,
}

const protectedKeys = new Set([
  'CmdOrCtrl+A',
  'CmdOrCtrl+C',
  'CmdOrCtrl+V',
  'CmdOrCtrl+X',
  'CmdOrCtrl+Z',
  'CmdOrCtrl+Y',
  'CmdOrCtrl+Q',
  'CmdOrCtrl+W',
  'CmdOrCtrl+R',
  'CmdOrCtrl+S',
  'CmdOrCtrl+Shift+Z',
  'Alt+F4',
])
function printScreen(event: KeyboardEvent) {
  return !mac && (event.code === 'PrintScreen' || event.key === 'PrintScreen')
}

export function keyBinding(event: KeyboardEvent): string | null {
  if (event.isComposing || (!mac && event.metaKey)) return null
  const key = printScreen(event) ? 'PrintScreen' : event.code.replace(/^(Key|Digit)/, '')
  const fn = /^F(?:[1-9]|1[0-9]|2[0-4])$/.test(key)
  if (
    !fn &&
    !printScreen(event) &&
    (!/^[A-Z0-9]$/.test(key) || !(event.altKey || event.ctrlKey || event.metaKey))
  )
    return null
  const parts: string[] = []
  if (mac ? event.metaKey : event.ctrlKey) parts.push('CmdOrCtrl')
  if (mac && event.ctrlKey) parts.push('Control')
  if (event.altKey) parts.push('Alt')
  if (event.shiftKey) parts.push('Shift')
  parts.push(key)
  const binding = parts.join('+')
  return protectedKeys.has(binding) ? null : binding
}

// Some Windows keyboards expose Print Screen only on release. Handle it
// exactly once, retaining modifiers from the press when one was delivered.
export function observeShortcutKeys(
  handle: (event: KeyboardEvent, print?: string | null) => void,
  capture = false,
) {
  let pressed: string | null | undefined
  function key(event: KeyboardEvent) {
    if (!event.isTrusted) return
    if (!printScreen(event)) {
      if (event.type === 'keydown') handle(event)
    } else if (event.type === 'keydown') {
      if (capture) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
      if (!event.repeat) pressed = keyBinding(event)
    } else {
      const binding = pressed === undefined ? keyBinding(event) : pressed
      pressed = undefined
      handle(event, binding)
    }
  }
  const reset = () => {
    pressed = undefined
  }
  window.addEventListener('keydown', key, capture)
  window.addEventListener('keyup', key, capture)
  window.addEventListener('blur', reset)
  return () => {
    window.removeEventListener('keydown', key, capture)
    window.removeEventListener('keyup', key, capture)
    window.removeEventListener('blur', reset)
  }
}

export function bindingKeys(binding: string | null, spoken = false): string[] {
  if (!binding) return []
  const parts = binding.split('+')
  const key = parts.pop()!
  const modifiers = mac
    ? [
        ['Control', '⌃', 'Control'],
        ['Alt', '⌥', 'Option'],
        ['Shift', '⇧', 'Shift'],
        ['CmdOrCtrl', '⌘', 'Command'],
      ]
    : [
        ['CmdOrCtrl', 'Ctrl', 'Control'],
        ['Alt', 'Alt', 'Alt'],
        ['Shift', 'Shift', 'Shift'],
      ]
  const name = key === 'PrintScreen' ? (spoken ? 'Print Screen' : 'PrtSc') : key
  return [...modifiers.filter(m => parts.includes(m[0])).map(m => m[spoken ? 2 : 1]), name]
}

export function shortcutKeys(shortcuts: ShortcutMap | undefined, action: ShortcutAction, spoken = false) {
  return bindingKeys(shortcuts ? shortcuts[action].binding : defaultShortcuts[action], spoken)
}

export function shortcutLabel(shortcuts: ShortcutMap | undefined, action: ShortcutAction) {
  return shortcutKeys(shortcuts, action).join(mac ? '' : '+')
}

let registered: ShortcutMap | undefined
let pendingKeys: Promise<ShortcutMap | undefined> | undefined
const shortcutListeners = new Set<() => void>()

export function shortcutSnapshot() {
  return registered
}

export function watchShortcuts(listener: () => void) {
  shortcutListeners.add(listener)
  void activeShortcuts()
  return () => shortcutListeners.delete(listener)
}

function publishShortcuts(map: ShortcutMap) {
  registered = map
  for (const listener of shortcutListeners) listener()
  return map
}

export async function activeShortcuts() {
  if (!desktop || registered) return registered
  return (pendingKeys ??= invoke<ShortcutMap>('active_shortcuts')
    .then(map => registered ?? publishShortcuts(map))
    .catch(() => undefined)
    .finally(() => {
      pendingKeys = undefined
    }))
}

export async function saveShortcuts(bindings: ShortcutBindings) {
  try {
    return publishShortcuts(await invoke<ShortcutMap>('set_shortcuts', { bindings }))
  } catch (error) {
    // If a system grab was lost during rollback, report its real scope.
    await invoke<ShortcutMap>('active_shortcuts')
      .then(publishShortcuts)
      .catch(() => {})
    throw error
  }
}

export function captureShortcut(active: boolean) {
  return invoke<void>('shortcut_capture', { active })
}

export function listenForShortcut(receive: (binding: string) => void) {
  return listen<string>('stillcut-shortcut-input', event => receive(event.payload))
}

export async function onAction(fn: (v: string) => void) {
  const off = await listen<string>('stillcut-action', ev => fn(ev.payload))
  await activeShortcuts()
  // Consult the current map on every press. An accelerator that is already
  // handled by the OS must not also run from the focused webview.
  function local(event: KeyboardEvent, print?: string | null) {
    if (
      !registered ||
      !event.isTrusted ||
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      (event.target instanceof Element &&
        event.target.closest('input,textarea,select,[contenteditable="true"]'))
    )
      return
    const key = print === undefined ? keyBinding(event) : print
    if (!key) return
    const action = shortcutActions.find(name => {
      const current = registered?.[name]
      return current?.binding === key && !current.global
    })
    if (!action) return
    event.preventDefault()
    fn(action)
  }
  const stop = desktop && observeShortcutKeys(local)
  return () => {
    if (stop) stop()
    off()
  }
}
export function finishWindowClose(ticket: number, saved: boolean) {
  return invoke<void>('finish_close', { ticket, saved })
}
// A close accelerator is delivered over IPC. WebKitGTK can receive it
// before the last keyboard events already waiting in its input queue.
// Let the focused control finish processing those before disabling it.
export function settleWindowInput(): Promise<boolean> {
  const field = document.activeElement
  if (!field?.matches('input, textarea, [contenteditable="true"]')) return Promise.resolve(true)
  return new Promise(resolve => {
    let quiet = 0
    let composing = false
    const events = ['keydown', 'input', 'compositionstart', 'compositionend']
    const deadline = window.setTimeout(() => finish(false), 1200)
    function finish(ready: boolean) {
      clearTimeout(quiet)
      clearTimeout(deadline)
      for (const name of events) field?.removeEventListener(name, pending)
      resolve(ready)
    }
    function pending(event?: Event) {
      if (event?.type === 'compositionstart' || (event instanceof InputEvent && event.isComposing))
        composing = true
      if (event?.type === 'compositionend') composing = false
      clearTimeout(quiet)
      if (!composing) quiet = window.setTimeout(() => finish(true), 96)
    }
    for (const name of events) field.addEventListener(name, pending)
    pending()
  })
}
export function openBrowser(url: string) {
  if (desktop) return invoke('open_link', { url })
  window.open(url, '_blank', 'noopener,noreferrer')
}
export async function copy(text: string) {
  if (desktop) {
    await invoke('copy_link', { text })
    return
  }
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      /* Some browsers require a fresh click */
    }
  }
  const input = document.createElement('textarea')
  input.value = text
  Object.assign(input.style, { position: 'fixed', left: '-10000px', top: '1px' })
  ;(document.querySelector('dialog[open]') || document.body).append(input)
  const focused = document.activeElement
  input.select()
  try {
    if (!document.execCommand('copy')) throw new Error('Select the link and copy it manually.')
  } finally {
    input.remove()
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true })
  }
}

type Reply = { status: number; body: string }
export class ServerError extends Error {
  status: number
  constructor(msg: string, status: number) {
    super(msg)
    this.status = status
  }
}
export function message(e: unknown) {
  return e instanceof Error
    ? e.message
    : typeof e === 'string'
      ? e
      : 'Couldn’t complete that action. Try again.'
}
function result<T>(r: Reply): T {
  let data
  if (r.body) {
    try {
      data = JSON.parse(r.body)
    } catch {
      throw new ServerError(
        r.status === 413
          ? 'This file exceeds the upload limit.'
          : 'Check your Stillcut server address and try again.',
        r.status,
      )
    }
  }
  if (r.status < 200 || r.status >= 300)
    throw new ServerError(data?.error || 'Couldn’t reach the Stillcut server.', r.status)
  return data as T
}
export async function api<T>(
  path: string,
  method = 'GET',
  input?: unknown,
  reviewKey?: string,
  options?: { device?: string; signal?: AbortSignal },
): Promise<T> {
  const body = input !== undefined ? JSON.stringify(input) : null
  if (desktop) {
    if (options?.signal?.aborted) throw cancelled()
    const reply = await invoke<Reply>('api', {
      path,
      method,
      body,
      destination: options?.device ? { origin: base, device: options.device } : null,
    })
    if (options?.signal?.aborted) throw cancelled()
    return result(reply)
  }
  let r
  try {
    r = await fetch(path, {
      method,
      headers: {
        'x-stillcut': '1',
        ...(reviewKey ? { 'x-stillcut-feedback': reviewKey } : {}),
        ...(options?.device ? { 'x-stillcut-device': options.device } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body,
      signal: options?.signal || AbortSignal.timeout(20000),
      credentials: 'same-origin',
      cache: 'no-store',
    })
  } catch {
    if (options?.signal?.aborted) throw cancelled()
    throw new Error('Can’t reach Stillcut. Check your connection and try again.')
  }
  return result({ status: r.status, body: await r.text() })
}
export async function getConfig() {
  if (desktop) base = offlineConfig.origin = await invoke<string>('server')
  const config = await api<Config>('/api/config')
  if (!config?.origin || !config?.version) throw new Error('That address doesn’t point to a Stillcut server.')
  if (!desktop) base = config.webOrigin === location.origin ? location.origin : config.origin
  publicSite = config.origin
  bucketEndpoint = config.storage?.direct ? config.storage.endpoint || '' : ''
  return config
}
function deviceName() {
  let os = mac
    ? 'Mac'
    : /Windows/.test(navigator.userAgent)
      ? 'Windows'
      : /iPad/.test(navigator.userAgent)
        ? 'iPad'
        : /iPhone/.test(navigator.userAgent)
          ? 'iPhone'
          : /Android/.test(navigator.userAgent)
            ? 'Android'
            : 'Linux'
  let app = desktop
    ? 'Stillcut'
    : /Firefox/.test(navigator.userAgent)
      ? 'Firefox'
      : /Edg/.test(navigator.userAgent)
        ? 'Edge'
        : /Chrome/.test(navigator.userAgent)
          ? 'Chrome'
          : 'Safari'
  return app + ' on ' + os
}
let opening: { server: string; promise: Promise<Library> } | undefined
export function openLibrary(accessKey = '') {
  if (!accessKey && opening?.server === base) return opening.promise
  const promise = api<Library>('/api/library', 'POST', { accessKey, device: deviceName() }).finally(() => {
    if (opening?.promise === promise) opening = undefined
  })
  opening = { server: base, promise }
  return promise
}
export const linkDevice = (code: string) => api<Library>('/api/link', 'POST', { code, device: deviceName() })
export function fmtBytes(n: number) {
  return n < 1024
    ? Math.floor(n) + ' B'
    : n < 1048576
      ? Math.ceil(n / 1024) + ' KB'
      : n < 1073741824
        ? (n / 1048576).toFixed(1) + ' MB'
        : (n / 1073741824).toFixed(2) + ' GB'
}
export function fmtTime(n: number, precise = false) {
  if (!Number.isFinite(n)) n = 0
  n = Math.max(0, n)
  return (
    Math.floor(n / 60) +
    ':' +
    String(Math.floor(n % 60)).padStart(2, '0') +
    (precise ? '.' + (Math.floor(n * 10) % 10) : '')
  )
}
export const fileName = (s: string) =>
  s
    .trim()
    .replace(/[^\p{L}\p{N} _.-]/gu, '')
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, 90) || 'Stillcut'
export const niceDate = (n: number) =>
  new Date(n * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
export const titleFor = (video: boolean) =>
  (video ? 'Recording' : 'Screenshot') +
  ' ' +
  new Date().toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
export const id = () => crypto.randomUUID()
export const cancelled = () => new DOMException('Canceled', 'AbortError')
export const isCancel = (e: unknown) => e instanceof DOMException && e.name === 'AbortError'

export function forgetFile(path: string) {
  return invoke<void>('work_remove', { path })
}
export function pinFile(path: string) {
  return invoke<string>('persist_work', { path })
}
export function duplicateFile(path: string) {
  return invoke<string>('duplicate_work', { path })
}
const projectFiles = new WeakMap<Blob, string>()
export function rememberOriginal(source: Blob, path: string) {
  projectFiles.set(source, path)
}
export async function pinBlob(data: Blob) {
  // A rendered region is already a standalone PNG. Use a single bounded
  // request instead of creating, appending and moving a temporary file.
  // Preserve the original storage route for imported files and large frames.
  if (!(data instanceof File) && data.type === 'image/png' && data.size > 0 && data.size <= 8 * 1024 * 1024) {
    const saved = await invoke<string | null>('persist_png', await data.arrayBuffer())
    if (saved) return saved
  }
  const path = await stage(data)
  try {
    return await pinFile(path)
  } catch (e) {
    await forgetFile(path).catch(() => {})
    throw e
  }
}
async function stage(blob: Blob, signal?: AbortSignal) {
  const extension = extensionOf(blob)
  const path = await invoke<string>('work_new', { extension })
  try {
    const basename = path.split(/[\\/]/).at(-1)!
    const chunk = 2 ** 21
    for (let i = 0; i < blob.size; i += chunk) {
      if (signal?.aborted) throw cancelled()
      const part = await blob.slice(i, i + chunk).arrayBuffer()
      if (signal?.aborted) throw cancelled()
      await invoke('work_append', part, { headers: { 'x-file': basename } })
    }
    return path
  } catch (e) {
    await forgetFile(path).catch(() => {})
    throw e
  }
}
/** A rendered fallback WebM stays on this device. The native MP4 goes straight
 * to the save dialog, avoiding a second video-sized allocation in WebView. */
export async function nativeMP4(
  data: Blob,
  seconds: number,
  compression: 'compact' | 'balanced' | 'high',
  signal: AbortSignal,
  update: (value: number) => void,
) {
  if (!desktop || !/^video\/webm\b/i.test(data.type)) throw new Error('Choose a WebM movie to convert.')
  return withStaged(
    data,
    async source => {
      const key = id()
      const progress = new Channel<number>()
      progress.onmessage = value => {
        if (!signal.aborted) update(value)
      }
      const cancel = () => {
        void invoke('cancel_mp4', { id: key }).catch(() => {})
      }
      signal.throwIfAborted()
      signal.addEventListener('abort', cancel, { once: true })
      try {
        const path = await invoke<string>('make_mp4', {
          request: { id: key, source, duration: seconds, compression },
          progress,
        })
        if (signal.aborted) {
          await forgetFile(path).catch(() => {})
          throw cancelled()
        }
        return path
      } finally {
        signal.removeEventListener('abort', cancel)
      }
    },
    signal,
  )
}
async function withStaged<T>(data: Source, fn: (path: string) => Promise<T>, signal?: AbortSignal) {
  if (signal?.aborted) throw cancelled()
  if (typeof data === 'string') return fn(data)
  // An immutable original already on disk can be uploaded or saved in place.
  const pinned = projectFiles.get(data)
  if (pinned) return fn(pinned)
  const path = await stage(data, signal)
  try {
    if (signal?.aborted) throw cancelled()
    return await fn(path)
  } finally {
    await forgetFile(path).catch(() => {})
  }
}
function sendPng(data: Source): data is Blob {
  return (
    typeof data !== 'string' &&
    data.type === 'image/png' &&
    data.size > 0 &&
    data.size <= 68 * 1024 * 1024 &&
    !projectFiles.has(data)
  )
}
export async function copyImage(data: Source | Promise<Blob>, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (desktop) {
    const source = await data
    if (sendPng(source)) {
      const png = await source.arrayBuffer()
      signal?.throwIfAborted()
      return invoke<void>('copy_image', png)
    }
    return withStaged(source, path => invoke<void>('copy_image', { path }), signal)
  }
  // WebKit needs clipboard.write in the original click handler. The item,
  // including any user-selected look, can finish encoding afterwards.
  const png = (
    typeof data === 'string' ? fetch(data, { signal }).then(res => res.blob()) : Promise.resolve(data)
  ).then(image => {
    signal?.throwIfAborted()
    return image
  })
  // A denial or unsupported clipboard API can fail before reading this item.
  void png.catch(() => {})
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined')
    throw new Error('This browser can’t copy images. Use Download instead.')
  return navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
}
export function extensionOf(data: Source) {
  if (typeof data === 'string') return data.split('.').at(-1)?.toLowerCase() || 'bin'
  return (
    (
      {
        'image/jpeg': 'jpg',
        'image/png': 'png',
        'image/webp': 'webp',
        'image/avif': 'avif',
        'image/gif': 'gif',
        'image/heic': 'heic',
        'image/heif': 'heif',
        'video/mp4': 'mp4',
        'video/webm': 'webm',
        'video/quicktime': 'mov',
        'video/x-m4v': 'm4v',
        'application/x-subrip': 'srt',
      } as Record<string, string>
    )[data.type.split(';')[0]] || 'bin'
  )
}
export async function save(data: Source, title: string, signal?: AbortSignal) {
  if (signal?.aborted) throw cancelled()
  const name = fileName(title) + '.' + extensionOf(data)
  if (desktop && sendPng(data)) {
    const png = await data.arrayBuffer()
    signal?.throwIfAborted()
    return invoke<boolean>('save_file', png, { headers: { 'x-name': encodeURIComponent(name) } })
  }
  if (desktop) return withStaged(data, path => invoke<boolean>('save_file', { path, name }), signal)
  const a = document.createElement('a')
  a.href = typeof data === 'string' ? data : URL.createObjectURL(data)
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  if (typeof data !== 'string') setTimeout(() => URL.revokeObjectURL(a.href), 30000)
  return true
}
export async function upload<T = Item>(
  data: Source,
  name: string,
  video: boolean,
  ttl: number,
  progress: (value: number) => void,
  signal: AbortSignal,
  device: string,
  project = false,
): Promise<T> {
  if (signal.aborted) throw cancelled()
  const destination = { device, origin: base }
  if (desktop)
    return withStaged(
      data,
      async path => {
        const stop = await listen<number>('upload-progress', e => progress(e.payload))
        const cancel = () => {
          void invoke('cancel_upload').catch(() => {})
        }
        signal.addEventListener('abort', cancel, { once: true })
        try {
          if (signal.aborted) throw cancelled()
          return result<T>(await invoke<Reply>('upload', { path, name, video, ttl, destination, project }))
        } catch (e) {
          if (signal.aborted) throw cancelled()
          throw e
        } finally {
          stop()
          signal.removeEventListener('abort', cancel)
        }
      },
      signal,
    )
  if (typeof data === 'string') throw new Error('Choose a local file.')
  const purpose = project ? 'projects' : 'media'
  let url =
    (project ? '/api/projects' : '/api/uploads') +
    '?kind=' +
    (video ? 'video' : 'image') +
    (project ? '' : '&ttl=' + ttl)
  const directBucket = bucketEndpoint
  if (directBucket) {
    const request = await api<{ ticket: string; url: string; contentType: string }>(
      '/api/storage/tickets',
      'POST',
      { purpose, bytes: data.size },
      undefined,
      { signal, device },
    )
    const put = new URL(request.url)
    if (
      put.origin !== directBucket ||
      put.username ||
      put.password ||
      (put.protocol !== 'https:' &&
        !(localServer() && ['localhost', '127.0.0.1', '[::1]'].includes(put.hostname))) ||
      !/^[\w-]{22}$/.test(request.ticket) ||
      request.contentType !== 'application/octet-stream'
    )
      throw new Error('The bucket address did not match this installation.')
    if (signal.aborted) throw cancelled()
    progress(0.02)
    try {
      // No app cookies or API keys cross the storage boundary. The browser
      // computes the signed Content-Length from the Blob without buffering it.
      const sent = await fetch(put, {
        method: 'PUT',
        body: data,
        signal,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': request.contentType },
      })
      if (!sent.ok) throw new Error()
    } catch {
      if (signal.aborted) throw cancelled()
      throw new Error('Couldn’t upload to object storage. Check bucket permissions and CORS.')
    }
    if (signal.aborted) throw cancelled()
    progress(0.94)
    url += '&ticket=' + request.ticket
  }
  return new Promise<T>((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open('POST', url)
    x.setRequestHeader('x-stillcut', '1')
    x.setRequestHeader('x-stillcut-device', device)
    x.setRequestHeader(
      'x-stillcut-name',
      btoa(String.fromCharCode(...new TextEncoder().encode(name)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, ''),
    )
    const abort = () => x.abort()
    x.upload.onprogress = e => {
      if (e.lengthComputable) progress(e.loaded / e.total)
    }
    x.onerror = () => reject(new Error('Upload interrupted. Check the server and try again.'))
    x.onabort = () => reject(cancelled())
    x.ontimeout = () => reject(new Error('The server took too long to respond.'))
    x.onload = () => {
      try {
        resolve(result<T>({ status: x.status, body: x.responseText }))
      } catch (e) {
        reject(e)
      }
    }
    x.onloadend = () => signal.removeEventListener('abort', abort)
    signal.addEventListener('abort', abort, { once: true })
    x.send(directBucket ? null : data)
  })
}

export async function downloadProject(id: string, device: string, signal: AbortSignal): Promise<Source> {
  if (signal.aborted) throw cancelled()
  if (!/^[\w-]{22}$/.test(id)) throw new Error('Invalid project.')
  if (desktop) {
    const abort = () => void invoke('cancel_upload').catch(() => {})
    signal.addEventListener('abort', abort, { once: true })
    try {
      const path = await invoke<string>('download_project', { id, origin: base, device })
      if (signal.aborted) {
        await forgetFile(path)
        throw cancelled()
      }
      return path
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }
  const res = await fetch('/api/projects/' + id + '/source', {
    headers: { 'x-stillcut-device': device },
    signal,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
  })
  if (!res.ok) throw new Error('The original could not be opened. Check your connection and library.')
  const source = await res.blob()
  if (!source.size || source.size !== Number(res.headers.get('content-length')))
    throw new Error('The download is incomplete. Try again.')
  return source
}
