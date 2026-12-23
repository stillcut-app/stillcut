import { abortIfNeeded } from './media'
import type { FrameRequest } from './webp-frame'

function send(worker: Worker, message: FrameRequest, signal?: AbortSignal) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    abortIfNeeded(signal)
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      worker.onmessage = worker.onerror = worker.onmessageerror = null
    }
    const failure = () => {
      cleanup()
      reject(new Error('Could not encode the frame. Try a smaller resolution.'))
    }
    const cancel = () => {
      cleanup()
      reject(signal?.reason)
    }
    const timer = setTimeout(failure, 20000)
    signal?.addEventListener('abort', cancel, { once: true })
    worker.onmessage = ({ data }: MessageEvent<ArrayBuffer | null>) => {
      if (!data) return failure()
      cleanup()
      resolve(data)
    }
    worker.onerror = e => {
      e.preventDefault()
      failure()
    }
    worker.onmessageerror = failure
    try {
      worker.postMessage(message, [message.pixels])
    } catch {
      failure()
    }
  })
}

/** A reusable fallback for WebP stills and opaque VP8 movie frames. */
export function webpSession(canvas: HTMLCanvasElement, quality: number, signal?: AbortSignal) {
  const { width, height } = canvas
  let worker: Worker | undefined
  let inline = false
  async function encode() {
    abortIfNeeded(signal)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('The editor could not read this frame. Choose a smaller size.')
    const read = (): FrameRequest => ({
      width,
      height,
      quality,
      pixels: ctx.getImageData(0, 0, width, height).data.buffer as ArrayBuffer,
    })
    let data: ArrayBuffer | undefined
    if (!inline) {
      try {
        worker ??= new Worker(new URL('./webp.worker.ts', import.meta.url), {
          type: 'module',
          name: 'Stillcut WebP',
        })
        data = await send(worker, read(), signal)
      } catch {
        abortIfNeeded(signal)
        worker?.terminate()
        worker = undefined
        inline = true
      }
    }
    // Older desktop origins can prohibit module workers. Keep the same
    // local codec and yield between synchronous calls in the outer loop.
    if (!data) {
      const { compress } = await import('./webp-frame')
      abortIfNeeded(signal)
      data = await compress(read())
    }

    abortIfNeeded(signal)
    return data
  }
  return {
    encode,
    dispose() {
      worker?.terminate()
    },
  }
}
