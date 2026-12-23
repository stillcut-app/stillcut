/**
 * Isolated production bundle, one headless browser, synthetic media only.
 * Force WebCodecs, MediaRecorder, captureStream and WebP writing off.
 * Verify the actual WebM with an independent decoder, including mixed sound.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, firefox, webkit } from 'playwright'
import { build } from 'vite'

const tmp = await mkdtemp(join(tmpdir(), 'stillcut-weak-codecs-'))
const root = fileURLToPath(new URL('../web/', import.meta.url))
const runtime =
  process.env.STILLCUT_ENGINE_BROWSER ||
  (existsSync('/Applications/Google Chrome.app') ? 'chrome' : 'chromium')
const inputWebM = runtime === 'firefox' || runtime === 'chromium'
const fixture = join(tmp, inputWebM ? 'sample.webm' : 'sample.mp4')
const web = join(tmp, 'bundle')
let browser, server
const ffmpeg = (...args) =>
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-threads', '1', '-filter_threads', '1', ...args], {
    maxBuffer: 8 * 2 ** 20,
  })

function sample() {
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    'color=red:s=320x180:r=15:d=7,drawbox=c=lime:t=fill:enable=between(t\\,1\\,2),drawbox=c=blue:t=fill:enable=gte(t\\,2),drawbox=x=0:y=0:w=24:h=180:c=yellow:t=fill',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=7',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=990:sample_rate=48000:duration=7',
    '-map',
    '0:v',
    '-map',
    '1:a',
    '-map',
    '2:a',
    '-threads',
    '1',
    '-c:v',
    inputWebM ? 'libvpx' : 'libx264',
    '-g',
    '10',
    '-c:a',
    inputWebM ? 'libopus' : 'aac',
    fixture,
  )
}

async function serve() {
  // Exercise Vite's production WASM and Worker asset URLs, including CSP.
  await build({
    root,
    configFile: false,
    publicDir: false,
    logLevel: 'error',
    build: {
      target: ['es2022', 'safari16.4'],
      outDir: web,
      emptyOutDir: true,
      assetsInlineLimit: 1400,
      rollupOptions: {
        preserveEntrySignatures: 'strict',
        input: join(root, 'src/engine/index.ts'),
        output: { entryFileNames: 'assets/entry.js' },
      },
    },
  })
  server = createServer(async (req, res) => {
    res.setHeader(
      'content-security-policy',
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; media-src 'self' blob:; img-src 'self' blob:; object-src 'none'",
    )
    res.setHeader('x-content-type-options', 'nosniff')
    const url = req.url
    if (url === '/') {
      res.setHeader('content-type', 'text/html')
      res.end('<!doctype html><meta charset="utf-8"><title>Encoder isolation</title>')
    } else if (/^\/assets\/[\w.-]+\.(?:js|wasm)$/.test(url)) {
      try {
        res.setHeader('content-type', url.endsWith('wasm') ? 'application/wasm' : 'text/javascript')
        res.end(await readFile(join(web, url)))
      } catch {
        res.writeHead(404).end()
      }
    } else res.writeHead(404).end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return 'http://127.0.0.1:' + server.address().port
}

async function verify(data, full) {
  const file = join(tmp, full ? 'edited.webm' : 'muted.webm')
  await writeFile(file, Buffer.from(data, 'base64'))
  const media = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]),
  )
  const video = media.streams.find(t => t.codec_type === 'video')
  assert.deepEqual([video.codec_name, video.width, video.height], ['vp8', 256, 144])
  const sound = media.streams.filter(t => t.codec_type === 'audio')
  if (!full) {
    assert.equal(sound.length, 0, 'mute must remove the audio track')
    return
  }
  assert(Math.abs(Number(media.format.duration) - 3.8) < 0.05, 'edited duration ' + media.format.duration)
  assert.deepEqual(
    sound.map(a => [a.codec_name, a.channels]),
    [['opus', 2]],
  )
  const bytes = ffmpeg(
    '-i',
    file,
    '-an',
    '-fps_mode',
    'passthrough',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    '-',
  )
  const stride = 256 * 144 * 3
  assert.equal(bytes.length / stride, 38, 'video frame count')
  const pixel = (f, x, y) => {
    const at = f * stride + (y * 256 + x) * 3
    return Array.from(bytes.subarray(at, at + 3))
  }
  for (let f = 0; f < 38; ++f) {
    const channel = f < 23 ? 2 : f < 31 ? 0 : 1
    const edge = pixel(f, 6, 40)
    // WebKit can convert saturated green to [63,249,0] after the YUV
    // round trip. Strong channel dominance still rejects the yellow edge
    // outside the crop, a blank decode or any neighboring clip.
    assert(
      edge[channel] > 175 && edge.every((v, i) => i === channel || edge[channel] - v > 145),
      'trim, crop or order at ' + f + ': ' + edge,
    )
    const center = pixel(f, 128, 72)
    assert(
      center.every((v, i) => Math.abs(v - 17 * (i + 1)) < 18),
      'redaction lost at ' + f + ': ' + center,
    )
    const caption = pixel(f, 192, 108)
    assert.equal(
      caption.every(v => v > 200),
      f >= 23 && f < 31,
      'caption timing at frame ' + f,
    )
  }
  const pcm = ffmpeg('-i', file, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-')
  const samples = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4)
  assert(Math.abs(samples.length / 48000 - 3.8) < 0.04, 'audio duration ' + samples.length / 48000)
  const tone = (hz, time) => {
    let a = 0,
      b = 0
    const n = 7200
    for (let i = 0; i < n; ++i) {
      const value = samples[Math.round(time * 48000) + i]
      const theta = (2 * Math.PI * hz * i) / 48000
      a += value * Math.sin(theta)
      b += value * Math.cos(theta)
    }
    return Math.hypot(a, b) / n
  }
  for (const hz of [440, 990]) {
    const reference = tone(hz, 2.52)
    const fast = tone(hz * 2, 0.28)
    const tail = tone(hz * 2, 2.08)
    assert(
      reference > 0.007 && fast / reference > 0.3 && fast / reference < 0.8 && tail > 0.004,
      JSON.stringify({ hz, reference, fast, tail }),
    )
  }
  assert(
    samples.slice(3.35 * 48000, 3.65 * 48000).every(v => Math.abs(v) < 0.002),
    'muted cut was audible',
  )
}

try {
  sample()
  const origin = await serve()
  browser =
    runtime === 'webkit'
      ? await webkit.launch()
      : runtime === 'firefox'
        ? await firefox.launch()
        : await chromium.launch({ channel: runtime === 'chrome' ? 'chrome' : undefined })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => {
    if (/Content Security|Refused to/.test(m.text())) errors.push(m.text())
  })
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url.startsWith(origin + '/') || url.startsWith('blob:')) return route.continue()
    errors.push('Unexpected request outside the isolated origin')
    return route.abort()
  })
  await page.goto(origin)
  const report = await page.evaluate(
    async ({ data, type }) => {
      const check = (v, reason) => {
        if (!v) throw new Error(reason)
      }
      const active = new Set()
      let replies = 0
      let abortActive
      const NativeWorker = window.Worker
      window.Worker = class extends NativeWorker {
        constructor(...args) {
          super(...args)
          active.add(this)
          this.addEventListener('message', e => {
            if (e.data instanceof ArrayBuffer) replies++
          })
        }
        postMessage(...args) {
          super.postMessage(...args)
          abortActive?.abort()
        }
        terminate() {
          active.delete(this)
          super.terminate()
        }
      }
      for (const key of [
        'AudioEncoder',
        'AudioDecoder',
        'VideoEncoder',
        'VideoDecoder',
        'AudioData',
        'VideoFrame',
        'MediaRecorder',
      ])
        Object.defineProperty(window, key, { value: undefined, configurable: true })
      HTMLCanvasElement.prototype.captureStream = undefined
      const toBlob = HTMLCanvasElement.prototype.toBlob
      HTMLCanvasElement.prototype.toBlob = function (cb) {
        return toBlob.call(this, cb, 'image/png')
      }
      const E = await import('/assets/entry.js')
      const input = await E.loadMedia(
        new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type }),
        true,
      )
      const bytes = async (blob, mime = 'video/webm') => {
        check(blob.type === mime && blob.size > 100, 'wrong output type or empty file for ' + mime)
        return await new Promise(resolve => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result.split(',')[1])
          reader.readAsDataURL(blob)
        })
      }
      try {
        const doc = E.createProject(input)
        const clip = doc.clips[0]
        doc.crop = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 }
        doc.clips = [
          { ...clip, id: 'fast', start: 2.1, end: 6.7, speed: 2, volume: 0.55 },
          { ...clip, id: 'first', start: 0.1, end: 0.9 },
          { ...clip, id: 'mute', start: 1.15, end: 1.85, muted: true },
        ]
        doc.annotations = [
          { type: 'redact', id: 'cover', color: '#112233', size: 4, x: 0.42, y: 0.32, x2: 0.58, y2: 0.68 },
        ]
        doc.motionBlur = 45
        doc.captions = [
          {
            id: 'label',
            start: 2.3,
            end: 3.1,
            x: 0.75,
            y: 0.75,
            text: 'Cut',
            size: 96,
            color: '#ffffff',
            background: '#eeeeee',
          },
        ]
        doc.zooms = [{ id: 'move', start: 0.05, end: 1, scale: 1.2, x: 0.5, y: 0.5, ease: 0.32 }]
        const progress = []
        const movie = await E.exportMedia(input, doc, {
          format: 'mp4',
          forNativeMP4: true,
          fps: 10,
          onProgress: v => progress.push(v),
        })
        check(
          progress.at(-1) === 1 && progress.every((v, i) => !i || progress[i - 1] <= v),
          'progress regressed',
        )
        check(!active.size && replies >= 38, 'worker did not produce and release the frames: ' + replies)
        check(input.element.paused && input.element.currentTime < 0.01, 'export moved the primary player')
        const result = await bytes(movie)
        const poster = await bytes(
          await E.exportMedia(input, { ...doc, padding: 12 }, { format: 'webp', time: 0.1 }),
          'image/webp',
        )
        // No transcode contract means a request for MP4 may never return WebM.
        let failed = false
        try {
          await E.exportMedia(input, doc, { format: 'mp4', fps: 10 })
        } catch (error) {
          failed = /WebM/.test(String(error))
        }
        check(failed, 'explicit unsupported MP4 should explain the WebM alternative')
        abortActive = new AbortController()
        const cancel = E.exportMedia(input, doc, {
          format: 'webm',
          fps: 10,
          signal: abortActive.signal,
        })
        let stopped = false
        try {
          await cancel
        } catch (error) {
          stopped = error.name === 'AbortError'
        }
        check(stopped && !active.size, 'cancel did not release the session')
        abortActive = undefined
        const muted = { ...doc, clips: [{ ...clip, start: 0.1, end: 0.5, muted: true }] }
        // A restricted desktop origin may need the cooperative inline path.
        window.Worker = undefined
        const quiet = await bytes(await E.exportMedia(input, muted, { format: 'webm', fps: 10 }))
        HTMLCanvasElement.prototype.toBlob = toBlob
        const share = await bytes(
          await E.exportMedia(input, muted, { format: 'mp4', forShare: true, fps: 10 }),
        )
        check(share.length > 100, 'empty share transfer')
        return { result, quiet, poster, replies }
      } finally {
        input.dispose()
      }
    },
    { data: (await readFile(fixture)).toString('base64'), type: inputWebM ? 'video/webm' : 'video/mp4' },
  )
  await verify(report.result, true)
  await verify(report.quiet, false)
  const poster = join(tmp, 'frame.webp')
  const encoded = Buffer.from(report.poster, 'base64')
  assert.equal(encoded.toString('ascii', 8, 12), 'WEBP')
  await writeFile(poster, encoded)
  const rgba = ffmpeg('-i', poster, '-frames:v', '1', '-pix_fmt', 'rgba', '-f', 'rawvideo', '-')
  assert.equal(rgba.length, 256 * 144 * 4)
  assert.equal(rgba[3], 0, 'WebP transparency lost')
  const at = (72 * 256 + 128) * 4
  assert(rgba[at + 3] === 255 && Math.abs(rgba[at + 2] - 51) < 15, 'WebP redaction lost')
  assert.deepEqual(errors, [])
  console.log(
    runtime,
    'software WebM passed worker and inline VP8,',
    report.replies,
    'worker frames,',
    inputWebM ? 'Opus' : 'AAC',
    'to stereo Opus, trim, speed, volume, mute, mask and cancel.',
  )
} finally {
  await browser?.close()
  server?.closeAllConnections()
  if (server) await new Promise(resolve => server.close(resolve))
  await rm(tmp, { recursive: true, force: true })
}
