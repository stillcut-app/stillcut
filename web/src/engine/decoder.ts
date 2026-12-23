import { Input, MP4, QTFF, WEBM, MATROSKA, BlobSource, CustomSource, UrlSource } from 'mediabunny'

const LOCAL_ASSET = /^(?:asset:\/\/localhost|https?:\/\/asset\.localhost)\//i

/** Tauri intentionally caps range replies at 1000 KiB. Read the file length
 * separately. A short 206 response is not a reliable end-of-file signal,
 * especially on WebViews which do not expose Content-Range across origins. */
function assetSource(url: string) {
  const controller = new AbortController()
  const { signal } = controller
  return new CustomSource({
    async getSize() {
      const result = await fetch(url, { method: 'HEAD', signal })
      const size = Number(result.headers.get('Content-Length'))
      if (!result.ok || !Number.isSafeInteger(size) || size <= 0) {
        throw new Error('Can’t read the original recording. Import it again and retry.')
      }
      return size
    },
    read(start, end) {
      let position = start
      return new ReadableStream<Uint8Array>({
        async pull(stream) {
          const until = Math.min(end, position + 1000 * 1024)
          const res = await fetch(url, {
            headers: { Range: 'bytes=' + position + '-' + (until - 1) },
            signal,
          })
          if (res.status !== 206) {
            void res.body?.cancel().catch(() => {})
            throw new Error('The desktop file couldn’t be read in chunks. Import a fresh copy.')
          }
          const data = new Uint8Array(await res.arrayBuffer())
          if (!data.length || data.length > until - position) throw new Error('The recording is incomplete.')
          stream.enqueue(data)
          position += data.length
          if (position === end) stream.close()
        },
      })
    },
    prefetchProfile: 'fileSystem',
    dispose: () => controller.abort(),
    handleUnhandledError: error => {
      if (!signal.aborted) console.error(error)
    },
  })
}

export function decoder(input: Blob | string) {
  const source =
    typeof input !== 'string'
      ? new BlobSource(input)
      : LOCAL_ASSET.test(input)
        ? assetSource(input)
        : new UrlSource(input, { getRetryDelay: () => null, maxCacheSize: 8 * 1024 * 1024, parallelism: 1 })
  return new Input({ formats: [MP4, QTFF, WEBM, MATROSKA], source })
}
