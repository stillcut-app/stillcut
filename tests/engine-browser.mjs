/**
 * Isolated renderer integration checks. Run with node tests/engine-browser.mjs
 * after npm ci, installing FFmpeg and one Playwright browser. Set
 * STILLCUT_ENGINE_BROWSER to chrome, chromium or webkit to select the runtime.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, webkit } from 'playwright'
import { createServer } from 'vite'
import { previewLayers } from './preview-layers.mjs'

const root = fileURLToPath(new URL('../web/', import.meta.url))
const tmp = await mkdtemp(path.join(os.tmpdir(), 'stillcut-engine-'))
const runtime =
  process.env.STILLCUT_ENGINE_BROWSER ||
  (existsSync('/Applications/Google Chrome.app') ? 'chrome' : 'chromium')
let vite, browser

async function devServer() {
  const local = 'http://127.0.0.1:5135'
  try {
    const res = await fetch(local + '/src/engine/model.ts', { signal: AbortSignal.timeout(1500) })
    if (res.ok && (await res.text()).includes('function createProject')) return local
  } catch {
    /* No compatible local Vite instance. */
  }
  vite = await createServer({
    root,
    configFile: false,
    cacheDir: path.join(tmp, 'vite'),
    logLevel: 'error',
    appType: 'custom',
    server: { host: '127.0.0.1', port: 5216, hmr: false, watch: null },
    optimizeDeps: { include: ['mediabunny'] },
  })
  await vite.listen()
  return vite.resolvedUrls.local[0].replace(/\/$/, '')
}

function command(program, args) {
  return execFileSync(program, args, { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 2 ** 20 })
}
function ffmpeg(...args) {
  return command('ffmpeg', [
    '-nostdin',
    '-loglevel',
    'error',
    '-threads',
    '1',
    '-filter_threads',
    '1',
    ...args,
  ])
}

async function fixture() {
  const webm = runtime === 'chromium'
  const output = path.join(tmp, webm ? 'source.webm' : 'source.mp4')
  ffmpeg(
    '-f',
    'lavfi',
    '-i',
    'color=red:s=320x180:r=30:d=3,drawbox=c=lime:t=fill:enable=between(t\\,1\\,2),drawbox=c=blue:t=fill:enable=gte(t\\,2)',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=3',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=990:sample_rate=48000:duration=3',
    '-map',
    '0:v',
    '-map',
    '1:a',
    '-map',
    '2:a',
    '-c:v',
    webm ? 'libvpx' : 'libx264',
    '-threads',
    '1',
    '-g',
    '30',
    '-c:a',
    webm ? 'libopus' : 'aac',
    ...(!webm ? ['-moov_size', '2200000'] : []),
    output,
  )
  return { data: (await readFile(output)).toString('base64'), type: webm ? 'video/webm' : 'video/mp4' }
}

function inspectMovie(file) {
  const probe = JSON.parse(
    command('ffprobe', ['-loglevel', 'error', '-show_streams', '-show_format', '-of', 'json', file]),
  )
  const video = probe.streams.find(s => s.codec_type === 'video')
  assert.equal(video.width, 320)
  assert.equal(video.height, 180)
  assert.equal(probe.streams.filter(s => s.codec_type === 'audio').length, 1)
  assert(
    Math.abs(Number(probe.format.duration) - 2) < 0.13,
    'edited timeline length ' + probe.format.duration,
  )
  for (const [t, channel] of [
    [0.35, 2],
    [1.25, 0],
    [1.83, 1],
  ]) {
    const pixel = ffmpeg(
      '-ss',
      String(t),
      '-i',
      file,
      '-frames:v',
      '1',
      '-vf',
      'crop=12:12:60:45,scale=1:1,format=rgb24',
      '-f',
      'rawvideo',
      '-',
    )
    assert(pixel[channel] > 170, 'wrong color at ' + t + 's ' + [...pixel])
    const mask = ffmpeg(
      '-ss',
      String(t),
      '-i',
      file,
      '-frames:v',
      '1',
      '-vf',
      'crop=12:12:154:84,scale=1:1,format=rgb24',
      '-f',
      'rawvideo',
      '-',
    )
    assert(
      mask.every((value, i) => Math.abs(value - (i + 1) * 17) < 15),
      'redaction lost at ' + t + 's',
    )
  }
  // Check that both input tracks survive, rate changes resample audio,
  // and a muted cut has no audible samples in the middle.
  const pcm = ffmpeg('-i', file, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-')
  const samples = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4)
  const tone = (f, t) => {
    let a = 0,
      b = 0
    const n = 7200
    for (let i = 0; i < n; i++) {
      const value = samples[Math.round(t * 48000) + i]
      a += value * Math.sin((i * 2 * Math.PI * f) / 48000)
      b += value * Math.cos((i * 2 * Math.PI * f) / 48000)
    }
    return Math.hypot(a, b) / n
  }
  for (const [f, t] of [
    [440, 0.2],
    [990, 0.2],
    [880, 1.14],
    [1980, 1.14],
  ]) {
    assert(tone(f, t) > 0.005, 'missing ' + f + ' Hz audio at ' + t + 's')
  }
  const muted = samples.slice(1.7 * 48000, 1.9 * 48000)
  assert(
    muted.every(n => Math.abs(n) < 0.001),
    'muted audio was audible',
  )
}

try {
  const base = await devServer()
  browser =
    runtime === 'webkit'
      ? await webkit.launch()
      : await chromium.launch({
          channel: runtime === 'chrome' ? 'chrome' : undefined,
          args: ['--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader'],
        })
  const page = await browser.newPage({ viewport: { width: 900, height: 640 } })
  const pageErrors = []
  page.on('pageerror', e => {
    pageErrors.push(e.message)
    console.error('Page:', e.message)
  })
  page.on('console', msg => {
    if (['error', 'warning'].includes(msg.type())) console.error(msg.type(), msg.text().slice(0, 300))
  })
  await page.route('**/engine-check', route =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta charset="utf-8"><body></body>',
    }),
  )
  await page.goto(base + '/engine-check')
  await page.evaluate(previewLayers)
  const run = await page.evaluate(
    async ({ source, format, benchmark, emulateAssets, live }) => {
      const E = await import('/src/engine/index.ts')
      const results = {}
      const assert = (ok, text) => {
        if (!ok) throw new Error(text)
      }
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
      const sample = (canvas, x, y) => [...canvas.getContext('2d').getImageData(x, y, 1, 1).data]
      const open = async blob => {
        const image = await E.loadMedia(blob, false)
        const canvas = document.createElement('canvas')
        canvas.width = image.width
        canvas.height = image.height
        canvas.getContext('2d').drawImage(image.element, 0, 0)
        image.dispose()
        return canvas
      }
      const src = document.createElement('canvas')
      src.width = 640
      src.height = 360
      const pen = src.getContext('2d')
      pen.fillStyle = '#ff0000'
      pen.fillRect(0, 0, 320, 360)
      pen.fillStyle = '#00dc4c'
      pen.fillRect(320, 0, 320, 360)
      const input = await E.loadMedia(await new Promise(resolve => src.toBlob(resolve)))
      const doc = E.createProject(input)
      doc.crop = { x: 0.5, y: 0, width: 0.5, height: 1 }
      doc.annotations.push({
        id: '1',
        type: 'redact',
        color: '#112233',
        x: 0.6,
        y: 0.3,
        x2: 0.8,
        y2: 0.6,
        size: 5,
      })
      doc.annotations.push({
        id: '2',
        type: 'pixelate',
        color: '#ffffff',
        x: 0.6,
        y: 0.3,
        x2: 0.8,
        y2: 0.6,
        size: 7,
      })
      const still = await open(await E.exportMedia(input, doc, { format: 'png' }))
      assert(still.width === 320 && still.height === 360, 'wrong crop')
      assert(sample(still, 20, 20).join() === '0,220,76,255', 'wrong source region')
      assert(sample(still, 128, 160).join() === '17,34,51,255', 'overlap leaked a redaction')
      // Count reads of this synthetic source only. The draw method is the
      // same adapter the compositor accepts for a decoded video sample.
      const { ProtectedSource } = await import('/src/engine/redaction.ts')
      const layer = new ProtectedSource()
      let reads = 0
      input.element.draw = (ctx, ...args) => {
        reads++
        ctx.drawImage(input.element, ...args)
      }
      try {
        const [mask, mosaic] = doc.annotations
        const peek = document.createElement('canvas')
        peek.width = 320
        peek.height = 360
        const paint = annotations => {
          const prepared = layer.prepare(input, input.element, { ...doc, annotations })
          prepared.draw(peek.getContext('2d'), 320, 0, 320, 360, 0, 0, 320, 360)
          return sample(peek, 128, 160).join()
        }
        assert(paint([mask, mosaic]) === '17,34,51,255', 'initial protected surface')
        for (let i = 0; i < 10; i++) {
          paint([{ ...mask }, { ...mosaic, size: 10 + i }, { type: 'pen', x: i / 10, y: 0.3 }])
        }
        assert(reads === 1, 'pen and pixelate edits copied the entire still')
        const second = { ...mask, id: 'second', color: '#778899' }
        assert(paint([second]) === '119,136,153,255', 'redaction color not invalidated')
        assert(paint([{ ...second, x: 0.75 }]) === '0,220,76,255', 'moved redaction remained cached')
        assert(paint([second, mask]) === '17,34,51,255', 'added mask missing')
        assert(paint([mask, second]) === '119,136,153,255', 'mask order not invalidated')
        assert(paint([mask]) === '17,34,51,255', 'removed mask remained cached')
        const recropped = { ...doc, crop: { x: 0.25, y: 0, width: 0.5, height: 1 } }
        layer.prepare(input, input.element, recropped)
        layer.prepare({ width: 360, height: 640 }, input.element, recropped)
        assert(reads === 8, 'crop or oriented dimensions not invalidated')
        assert(layer.prepare(input, input.element, { ...doc, annotations: [] }) === input.element, 'unmask')
        const changing = { draw: input.element.draw }
        layer.prepare(input, changing, doc)
        layer.prepare(input, changing, doc)
        assert(reads === 10, 'dynamic frames must always repaint')
      } finally {
        delete input.element.draw
        layer.dispose()
      }
      // Two inputs differ only inside a mask. Even cells straddling its boundary
      // and interpolated perspective edges must be identical after rendering.
      const differential = async (secret, amount) => {
        pen.fillStyle = secret
        pen.fillRect(227, 157, 152, 64)
        const source = await E.loadMedia(await new Promise(resolve => src.toBlob(resolve)))
        try {
          const scene = E.createProject(source)
          scene.annotations = [
            {
              id: 'mask',
              type: 'redact',
              color: 'transparent',
              size: 5,
              x: 379 / 640,
              y: 221 / 360,
              x2: 227 / 640,
              y2: 157 / 360,
            },
            { id: 'blur', type: 'pixelate', color: '#ffffff', size: 59, x: 0.2, y: 0.19, x2: 0.91, y2: 0.91 },
          ]
          scene.crop = { x: 0.11, y: 0.07, width: 0.83, height: 0.81 }
          scene.tiltY = 19
          scene.tiltX = -10
          scene.rotate = 15
          scene.padding = 20
          scene.motionBlur = amount
          scene.zooms = [
            {
              id: 'travel',
              start: 0,
              end: 3,
              x: 0.53,
              y: 0.43,
              scale: 1.8,
              ease: 0.32,
              tiltX: 24,
              rotate: -22,
            },
          ]
          const out = await open(await E.exportMedia(source, scene, { format: 'png', time: 0.16 }))
          return out.getContext('2d').getImageData(0, 0, out.width, out.height).data
        } finally {
          source.dispose()
        }
      }
      for (const amount of [0, 100]) {
        const a = await differential('#ffffff', amount),
          b = await differential('#000000', amount)
        assert(
          a.length === b.length && a.every((v, i) => v === b[i]),
          'redacted pixels changed a neighboring region at shutter ' + amount,
        )
      }

      // Vertical line pairs provide a repeatable sharpness measurement. The
      // moving edges soften progressively while the stationary center stays
      // crisp. Check both the native backend and a WebView without WebGL.
      const shutterCheck = async (software, preview) => {
        const { Renderer } = await import('/src/engine/renderer.ts')
        const lines = document.createElement('canvas')
        const target = document.createElement('canvas')
        lines.width = target.width = 640
        lines.height = target.height = 360
        const ink = lines.getContext('2d')
        ink.fillStyle = '#fff'
        ink.fillRect(0, 0, 640, 360)
        ink.fillStyle = '#000'
        for (let x = 0; x < 640; x += 4) ink.fillRect(x, 0, 2, 360)
        const scene = E.createProject(input)
        scene.zooms = [{ id: 'z', start: 0, end: 3, x: 0.5, y: 0.5, scale: 2, ease: 0.32 }]
        const renderer = new Renderer(target, false, preview)
        const getContext = HTMLCanvasElement.prototype.getContext
        let gl
        HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
          if (type !== 'webgl') return getContext.call(this, type, ...rest)
          if (software) return null
          return (gl = getContext.call(this, type, ...rest))
        }
        try {
          let paints = 0
          const picture = {
            draw(ctx, ...args) {
              paints++
              ctx.drawImage(lines, ...args)
            },
          }
          const row = (motionBlur, time) => {
            const before = paints
            renderer.draw(lines, picture, { ...scene, motionBlur }, time)
            assert(paints === before + 1, 'camera resampled a source frame during the shutter')
            return target.getContext('2d').getImageData(0, 180, 640, 1).data
          }
          const contrast = (pixels, x) => {
            let sum = 0
            for (let i = x * 4; i < (x + 48) * 4; i += 4) sum += Math.abs(pixels[i] - pixels[i - 4])
            return Math.round(sum)
          }
          const sharp = row(0, 0.16)
          assert(!gl, 'a flat recording allocated WebGL with the shutter off')
          const soft = row(30, 0.16),
            full = row(100, 0.16)
          if (gl) {
            const program = gl.getParameter(gl.CURRENT_PROGRAM)
            assert(program && gl.getAttribLocation(program, 'older') !== -1, 'motion shader failed to link')
          }
          const scores = [contrast(sharp, 570), contrast(soft, 570), contrast(full, 570), contrast(full, 296)]
          assert(
            scores[2] < scores[0] * 0.8 && scores[2] < scores[1] && scores[3] > scores[2] * 1.25,
            'shutter did not follow motion ' + scores,
          )
          const hold = row(100, 1)
          assert(hold.join() === row(0, 1).join(), 'shutter softened a hold')
          ink.fillStyle = '#00ff00'
          ink.fillRect(0, 0, 640, 360)
          const cut = row(100, 0.16)
          assert(cut[2280] < 6 && cut[2281] > 249 && cut[2282] < 6, 'shutter retained a previous frame')
          return { backend: gl ? 'webgl' : 'canvas', preview, scores }
        } finally {
          HTMLCanvasElement.prototype.getContext = getContext
          renderer.dispose()
        }
      }
      results.shutter = [
        await shutterCheck(false, false),
        await shutterCheck(false, true),
        await shutterCheck(true, true),
      ]
      Object.assign(doc, {
        crop: { x: 0.16, y: 0.05, width: 0.78, height: 0.88 },
        ratio: 16 / 9,
        frame: 'browser',
        frameTitle: 'Stillcut',
        tiltY: 19,
        tiltX: -13,
        rotate: 3,
        shadow: 30,
        motionBlur: 55,
        border: 2,
        padding: 9,
        radius: 25,
        background: { type: 'gradient', color: '#efe3ee', end: '#6aa6ed', angle: 130, blur: 0, noise: 8 },
      })
      doc.captions.push({
        id: 'c',
        text: 'Proof',
        color: '#fff',
        background: '#121214',
        x: 0.5,
        y: 0.91,
        start: 0,
        end: 3,
        size: 46,
      })
      doc.zooms.push({ id: 'z', start: 0.4, end: 2.5, x: 0.55, y: 0.6, scale: 1.55, ease: 0.42, tiltX: 30 })
      const canvas = document.createElement('canvas')
      canvas.style.width = '700px'
      canvas.style.height = '393.75px'
      document.body.append(canvas)
      const errors = []
      const preview = new E.Preview(
        canvas,
        input,
        () => {},
        e => errors.push(e.message),
      )
      const thumbnail = E.createProject(input)
      preview.update(thumbnail)
      const updated = { ...thumbnail, annotations: [doc.annotations[0]] }
      preview.update(updated)
      assert(!preview.flush(thumbnail) && preview.flush(updated), 'thumbnail cannot flush pending edits')
      assert(
        sample(canvas, Math.floor(canvas.width * 0.7), Math.floor(canvas.height * 0.4)).join() ===
          '17,34,51,255',
        'thumbnail used a stale mask',
      )
      preview.update(doc)
      for (const t of [0, 0.5, 0.75, 1, 2.3, 3]) {
        preview.seek(t)
        for (const [x, y] of [
          [0.1, 0.4],
          [0.23, 0.87],
          [0.99, 0.74],
          [0.5, 0.5],
        ]) {
          const world = preview.position(x, y)
          const local = preview.point(world.x, world.y)
          assert(Math.abs(local.x - x) < 1e-6 && Math.abs(local.y - y) < 1e-6, '3D hit test drift')
        }
      }
      await wait(100)
      assert(sample(canvas, 100, 100)[3] === 255, 'blank canvas')
      results.still = canvas.toDataURL('image/png').split(',')[1]
      await E.exportMedia(input, doc, { format: 'jpeg' })
      preview.play()
      await wait(250)
      preview.pause()
      assert(preview.time > 3.1, 'still animation did not advance')
      preview.dispose()
      doc.clips[0].end = 1
      const began = performance.now()
      const progress = []
      const motion = await E.exportMedia(input, doc, { format, fps: 24, onProgress: n => progress.push(n) })
      results.timing = Math.round(performance.now() - began)
      assert(progress[0] === 0 && progress.at(-1) === 1, 'invalid progress')
      assert(motion.size > 2000 && motion.type === 'video/' + format, 'empty or incorrect animation')
      const animation = await E.loadMedia(motion, true)
      assert(Math.abs(animation.duration - 1) < 0.15, 'animation length')
      animation.dispose()
      const { inspectSource, fastRates } = await import('/src/engine/motion.ts')
      const signal = new AbortController().signal
      const rates = await fastRates(await inspectSource(input, signal), input, false, {
        format,
        compression: 'compact',
      })
      if (rates.includes(120)) {
        const quick = E.createProject(input)
        quick.clips[0].end = 0.25
        const fast = await E.exportMedia(input, quick, { format, fps: 120, compression: 'compact' })
        const { decoder } = await import('/src/engine/decoder.ts')
        const encoded = decoder(fast)
        try {
          const track = await encoded.getPrimaryVideoTrack()
          const metrics = await track.computeFrameRateMetrics()
          assert(metrics.probedPacketCount === 30, 'expected thirty frames in 250 ms')
          assert(Math.abs(metrics.bestGuessFrameRate - 120) < 1, 'high rate export timing')
        } finally {
          encoded.dispose()
        }
      }
      const abort = new AbortController()
      try {
        await E.exportMedia(input, doc, {
          format,
          signal: abort.signal,
          onProgress: x => {
            if (x > 0) abort.abort()
          },
        })
        throw new Error('Cancel did not stop export')
      } catch (error) {
        assert(error.name === 'AbortError', 'wrong cancellation error: ' + error)
      }
      input.dispose()
      const bytes = Uint8Array.from(atob(source.data), c => c.charCodeAt(0))
      const video = await E.loadMedia(new Blob([bytes], { type: source.type }), true)
      const project = E.createProject(video)
      const clip = project.clips[0]
      project.clips = [
        { ...clip, id: 'b', start: 2, end: 3 },
        { ...clip, id: 'r', start: 0, end: 1, speed: 2 },
        { ...clip, id: 'g', start: 1, end: 1.5, muted: true },
      ]
      project.annotations = [
        { id: 'm', type: 'redact', color: '#112233', size: 4, x: 0.33, y: 0.3, x2: 0.68, y2: 0.71 },
      ]
      project.motionBlur = 65
      project.zooms = [{ id: 'zoom', start: 0, end: 2, x: 0.5, y: 0.5, scale: 1.28, ease: 0.65 }]
      const info = await inspectSource(video, signal)
      assert(info.hasAudio && Math.abs(info.fps - 30) < 0.5, 'source cadence and sound probe')
      const { decodeStrip } = await import('/src/engine/filmstrip.ts')
      const tiles = []
      const startTime = video.element.currentTime
      const cells = project.clips.map(({ start, end }) => ({ start, end, time: (start + end) / 2 }))
      await decodeStrip(video, project.crop, project.annotations, cells, signal, (_, tile) =>
        tiles.push(tile),
      )
      assert(tiles.length === 3, 'missing filmstrip samples')
      for (const [i, channel] of [2, 0, 1].entries()) {
        const color = sample(tiles[i], 20, 20)
        assert(color[channel] > 170, 'filmstrip source at cut ' + i + ': ' + color)
        assert(sample(tiles[i], 80, 45).join(',') === '17,34,51,255', 'filmstrip exposed masked pixels')
      }
      assert(video.element.paused && video.element.currentTime === startTime, 'filmstrip moved preview')
      assert(E.duration(project) === 2, 'timeline duration')
      const player = new E.Preview(
        canvas,
        video,
        () => {},
        e => errors.push(e.message),
      )
      player.update(project)
      for (const [t, c] of [
        [0.35, 2],
        [1.24, 0],
        [1.78, 1],
      ]) {
        player.seek(t)
        for (let i = 0; i < 60; i++) {
          await wait(20)
          if (sample(canvas, 25, 25)[c] > 170) break
        }
        assert(sample(canvas, 25, 25)[c] > 170, 'scrub color at ' + t + ': ' + sample(canvas, 25, 25))
      }
      player.seek(0.91)
      player.play()
      for (let i = 0; i < 120 && player.time <= 1.05; i++) await wait(25)
      player.pause()
      assert(
        player.time > 1 && player.time < 1.6,
        'playback across cut failed: ' + player.time + ' ' + errors.join('; '),
      )
      const snap = await open(await E.exportMedia(video, project, { format: 'png', time: 1.82 }))
      assert(sample(snap, 20, 20)[1] > 170, 'still frame from cut was wrong')
      // Emulate the shortened, CORS-filtered range replies of a desktop asset.
      const realFetch = window.fetch
      let requests = 0
      const original = video.input
      if (emulateAssets) {
        video.input = 'asset://localhost/work/clip.mp4'
        window.fetch = async (url, init) => {
          if (url !== video.input) return realFetch(url, init)
          if (init.method === 'HEAD')
            return new Response(null, { headers: { 'Content-Length': String(bytes.length) } })
          const range = init.headers.Range.match(/bytes=(\d+)-(\d+)/)
          const from = Number(range[1]),
            to = Math.min(Number(range[2]) + 1, from + 1000 * 1024)
          requests++
          return new Response(bytes.slice(from, to), {
            status: 206,
            headers: { 'Content-Length': String(to - from) },
          })
        }
      }
      const result = await E.exportMedia(video, project, { format, fps: 30 })
      window.fetch = realFetch
      video.input = original
      if (emulateAssets) assert(requests >= 2, 'asset ranges were not used')
      if (benchmark) {
        const scene = {
          ...project,
          frame: doc.frame,
          frameTitle: doc.frameTitle,
          padding: 10,
          radius: 20,
          shadow: 24,
          background: doc.background,
          zooms: doc.zooms,
          captions: doc.captions,
        }
        const now = performance.now()
        const movie = await E.exportMedia(video, scene, { format, fps: 30, resolution: 720 })
        const seconds = (performance.now() - now) / 1000
        const proof = await E.loadMedia(movie, true)
        assert(proof.height === 720 && proof.duration > 1.8, 'invalid benchmark export')
        results.benchmark = {
          width: proof.width,
          height: proof.height,
          frames: 60,
          seconds,
          fps: 60 / seconds,
        }
        proof.dispose()
      }
      results.data = await new Promise(resolve => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result.split(',')[1])
        reader.readAsDataURL(result)
      })
      player.dispose()
      video.dispose()
      if (live) {
        // Feed an actual browser-produced recording into the engine, including
        // the missing-duration WebM used by some MediaRecorder implementations.
        const type = format === 'mp4' ? 'video/mp4' : 'video/webm'
        const real = src.captureStream(20)
        const rec = new MediaRecorder(real, { mimeType: type })
        const slices = []
        rec.ondataavailable = ev => {
          if (ev.data.size) slices.push(ev.data)
        }
        const stopped = new Promise((ok, no) => {
          rec.onstop = ok
          rec.onerror = no
        })
        rec.start(160)
        for (let i = 0; i < 20; i++) {
          pen.fillStyle = '#3366cc'
          pen.fillRect(0, 0, 640, 360)
          pen.fillStyle = '#fff'
          pen.fillRect(i * 30, 150, 30, 30)
          await wait(50)
        }
        rec.stop()
        await stopped
        real.getTracks().forEach(t => t.stop())
        const raw = await E.loadMedia(new Blob(slices, { type }), true)
        assert(raw.duration > 0.5 && raw.duration < 3, 'invalid recorder duration ' + raw.duration)
        const rawDoc = E.createProject(raw)
        rawDoc.crop = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }
        rawDoc.clips[0].start = 0.2
        const edited = await E.exportMedia(raw, rawDoc, { format, fps: 24 })
        const ready = await E.loadMedia(edited, true)
        assert(ready.width === 320 && ready.height === 180, 'recording crop was lost')
        assert(Math.abs(ready.duration - raw.duration + 0.2) < 0.15, 'recording trim was lost')
        const fallback = await import('/src/engine/realtime.ts')
        const { Renderer } = await import('/src/engine/renderer.ts')
        const out = document.createElement('canvas')
        out.width = 320
        out.height = 180
        const painter = new Renderer(out, true)
        const cancelLive = new AbortController()
        try {
          await fallback.record(
            out,
            painter,
            raw,
            rawDoc,
            { format, fps: 24, signal: cancelLive.signal, onProgress: () => cancelLive.abort() },
            new Error('No recorder'),
          )
          throw new Error('Cancel did not stop real-time fallback')
        } catch (error) {
          assert(error.name === 'AbortError', 'wrong real-time cancellation error: ' + error)
        }
        const start = performance.now()
        const log = []
        const recorded = await fallback
          .record(
            out,
            painter,
            raw,
            rawDoc,
            {
              format,
              fps: 24,
              onProgress: n => {
                log.push([Math.round(performance.now() - start), +n.toFixed(2)])
              },
            },
            new Error('No recorder'),
          )
          .catch(error => {
            throw new Error('Silent recording fallback: ' + error.message)
          })
        const elapsed = Math.round(performance.now() - start)
        const fallbackVideo = await E.loadMedia(recorded, true)
        results.live = {
          source: raw.duration,
          edited: ready.duration,
          realtime: fallbackVideo.duration,
          elapsed,
        }
        assert(
          Math.abs(fallbackVideo.duration - raw.duration + 0.2) < 0.3,
          'realtime export duration ' + JSON.stringify({ ...results.live, log }),
        )
        fallbackVideo.dispose()
        painter.dispose()
        ready.dispose()
        raw.dispose()
      }
      if (errors.length) throw new Error(errors.join('\n'))
      return results
    },
    {
      source: await fixture(),
      format: runtime === 'chromium' ? 'webm' : 'mp4',
      benchmark: process.env.STILLCUT_ENGINE_BENCHMARK === '1',
      emulateAssets: runtime === 'chrome',
      live: process.env.STILLCUT_ENGINE_LIVE === '1',
    },
  )
  const file = path.join(tmp, runtime === 'chromium' ? 'result.webm' : 'result.mp4')
  await writeFile(file, Buffer.from(run.data, 'base64'))
  if (process.env.STILLCUT_ENGINE_FRAME)
    await writeFile(process.env.STILLCUT_ENGINE_FRAME, Buffer.from(run.still, 'base64'))
  inspectMovie(file)
  assert.deepEqual(pageErrors, [])
  console.log(run.shutter)
  if (run.benchmark) console.log(run.benchmark)
  if (run.live) console.log(run.live)
  console.log(
    runtime +
      ' engine checks passed. 24 frames with tilt, zoom, gradient, shadow, browser frame, captions and redaction in ' +
      run.timing +
      'ms.',
  )
} finally {
  await browser?.close()
  await vite?.close()
  await rm(tmp, { recursive: true })
}
