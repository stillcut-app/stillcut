import { abortError, abortIfNeeded } from '../../engine/media'
import type { GifMessage, GifReply } from './codec'
import type { GifSettings } from './options'

// Exactly one frame is in flight. Transferring its buffer hands ownership to
// the worker. Encoded pages return immediately, so no frame queue can build up.
function send(worker: Worker, message: GifMessage, signal: AbortSignal) {
  return new Promise<ArrayBuffer | undefined>((resolve, reject) => {
    abortIfNeeded(signal)
    const cleanup = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      worker.onmessage = worker.onerror = worker.onmessageerror = null
    }
    const fail = (error: Error) => {
      cleanup()
      reject(error)
    }
    const cancel = () => fail(abortError())
    const failure = () => fail(new Error('GIF encoding stopped. Try a smaller size.'))
    const timer = setTimeout(failure, message.kind === 'open' ? 5000 : 30000)
    signal.addEventListener('abort', cancel, { once: true })
    worker.onmessage = ({ data }: MessageEvent<GifReply>) => {
      cleanup()
      if (data.error) reject(new Error(data.error))
      else resolve(data.chunk)
    }
    worker.onerror = event => {
      event.preventDefault()
      failure()
    }
    worker.onmessageerror = failure
    try {
      worker.postMessage(message, message.kind === 'frame' && message.pixels ? [message.pixels] : [])
    } catch {
      failure()
    }
  })
}

export async function startGif(settings: GifSettings, signal: AbortSignal) {
  const open: GifMessage = { kind: 'open', settings }
  let worker: Worker | undefined
  let encode: (message: GifMessage) => Promise<ArrayBuffer | undefined>
  try {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'Stillcut GIF' })
    await send(worker, open, signal)
    encode = message => send(worker!, message, signal)
  } catch {
    worker?.terminate()
    worker = undefined
    abortIfNeeded(signal)
    // Some desktop webviews restrict workers on custom origins. Reuse the
    // same local codec cooperatively, without changing CSP or fetching code.
    const { createCodec } = await import('./codec')
    const local = createCodec()
    local(open)
    let last = performance.now()
    encode = async message => {
      if (performance.now() - last >= 16) {
        await new Promise(resolve => setTimeout(resolve, 0))
        last = performance.now()
      }
      abortIfNeeded(signal)
      return local(message)
    }
  }
  let written = 0,
    pageSize = 0
  const pending: ArrayBuffer[] = []
  const pages: Blob[] = []
  function flush() {
    if (pending.length) pages.push(new Blob(pending))
    pending.length = pageSize = 0
  }
  async function write(message: GifMessage) {
    const part = await encode(message)
    if (!part) return
    written += part.byteLength
    if (written > 96 * 1024 * 1024)
      throw new Error('This GIF exceeded 96 MiB. Shorten it, choose a smaller size or export MP4.')
    pending.push(part)
    pageSize += part.byteLength
    if (pageSize >= 1024 * 1024 || pending.length >= 256) flush()
  }
  return {
    frame: (ticks: number, pixels?: ArrayBuffer) => write({ kind: 'frame', ticks, pixels }),
    async finish() {
      await write({ kind: 'finish' })
      flush()
      return new Blob(pages, { type: 'image/gif' })
    },
    dispose() {
      worker?.terminate()
      pending.length = pages.length = 0
    },
  }
}
