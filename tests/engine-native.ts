import { createProject, duration, exportMedia, loadMedia } from '../web/src/engine'

function assert(ok: unknown, detail: string) {
  if (!ok) throw new Error(detail)
}

/** Loaded inside the desktop/tests/bridge.mjs webview using synthetic footage.
 * The ordinary HTML video element and the offline demuxer read it separately. */
export default async function exercise({ source, steps }: { source: string; steps: string[] }) {
  const nativeFetch = window.fetch
  let bytes = 0,
    requests = 0,
    highestByte = 0
  window.fetch = async (input, init) => {
    const response = await nativeFetch(input, init)
    if (input === source && init?.method !== 'HEAD') {
      const range = new Headers(init?.headers).get('range')?.match(/^bytes=(\d+)-(\d+)$/)
      assert(range && response.status === 206, 'A read did not use a bounded byte range.')
      if (range) {
        requests++
        bytes += Number(range[2]) - Number(range[1]) + 1
        highestByte = Math.max(highestByte, Number(range[2]))
      }
    }
    return response
  }
  try {
    const original = await loadMedia(source, true)
    try {
      steps.push(
        'loaded ' + original.width + '×' + original.height + ' ' + original.duration.toFixed(2) + 's',
      )
      const project = createProject(original)
      const clip = project.clips[0]
      const length = Math.min(original.duration >= 600 ? 4.5 : 0.75, original.duration / 4)
      const tail = Math.max(0, original.duration - length - 0.125)
      const middle = original.duration / 2
      project.clips = [
        { ...clip, id: 'tail', start: tail, end: tail + length },
        { ...clip, id: 'head', end: length },
        { ...clip, id: 'middle', start: middle, end: middle + length, speed: 1.5 },
      ]
      project.annotations = [
        { id: 'mask', type: 'redact', color: '#123456', size: 5, x: 0.3, y: 0.3, x2: 0.7, y2: 0.7 },
      ]
      const image = await exportMedia(original, project, { format: 'png', time: 0.1 })
      const frame = await loadMedia(image)
      try {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 1
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(
          frame.element,
          Math.floor(frame.width / 2),
          Math.floor(frame.height / 2),
          1,
          1,
          0,
          0,
          1,
          1,
        )
        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
        assert(r === 18 && g === 52 && b === 86 && a === 255, 'A mask failed to reach the saved frame.')
      } finally {
        frame.dispose()
      }
      steps.push('sought to tail and verified saved PNG mask')

      const opts = { format: 'mp4', fps: 24 } as const
      const abort = new AbortController()
      const timer = setTimeout(() => abort.abort(), 50)
      try {
        await exportMedia(original, project, { ...opts, signal: abort.signal })
        throw new Error('The active export failed to cancel.')
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'AbortError')) throw error
      } finally {
        clearTimeout(timer)
      }
      steps.push('aborted active export')
      bytes = requests = highestByte = 0
      const start = performance.now()
      const result = await exportMedia(original, project, { ...opts, signal: AbortSignal.timeout(45_000) })
      const elapsed = Math.round(performance.now() - start)
      steps.push(
        'MP4 ' +
          result.size +
          ' bytes in ' +
          elapsed +
          ' ms, ' +
          bytes +
          ' requested in ' +
          requests +
          ' ranges',
      )
      assert(highestByte > 1024 * 1024, 'Offline decoding did not read the tail of the file.')
      if (original.duration >= 600) {
        assert(bytes < highestByte / 2, 'The edit read more than half of a long recording.')
      }
      const recovered = await loadMedia(result, true)
      try {
        assert(
          recovered.width === original.width && recovered.height === original.height,
          'Unexpected output resolution.',
        )
        assert(Math.abs(recovered.duration - duration(project)) < 0.12, 'Unexpected output duration.')
        steps.push('recovered and decoded ' + recovered.duration.toFixed(2) + 's of reordered clips')
      } finally {
        recovered.dispose()
      }
    } finally {
      original.dispose()
    }
  } finally {
    window.fetch = nativeFetch
  }
}
