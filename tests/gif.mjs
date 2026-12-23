// Exercise the actual editor with synthetic local inputs. Independently decode
// the resulting GIFs, including transparency deltas and held-frame timing.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Resvg } from '@resvg/resvg-js'
import { session } from './page.mjs'

function inspect(path, seconds) {
  const data = readFileSync(path)
  assert.equal(data.toString('ascii', 0, 6), 'GIF89a')
  assert(data.includes(Buffer.from('NETSCAPE2.0\x03\x01\x00\x00\x00')), 'GIF should loop continuously')
  assert.equal(data.at(-1), 0x3b)
  const { packets, streams } = JSON.parse(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_name,width,height:packet=duration_time',
      '-of',
      'json',
      path,
    ]),
  )
  assert.deepEqual(streams, [{ codec_name: 'gif', width: 480, height: 270 }])
  const ticks = packets.map(packet => Math.round(Number(packet.duration_time) * 100))
  assert(
    ticks.every(n => n >= 2),
    'Avoid zero and one centisecond frames',
  )
  assert.equal(
    ticks.reduce((total, t) => total + t, 0),
    Math.round(seconds * 100),
    'No accumulated frame rate drift',
  )
  const samples = execFileSync('ffmpeg', [
    '-hide_banner',
    '-v',
    'error',
    '-threads',
    '1',
    '-ignore_loop',
    '1',
    '-i',
    path,
    '-filter_threads',
    '1',
    '-vf',
    'crop=2:2:iw/2:ih/2,format=rgb24',
    '-fps_mode',
    'passthrough',
    '-threads',
    '1',
    '-f',
    'rawvideo',
    'pipe:1',
  ])
  assert.equal(samples.length, ticks.length * 12)
  for (let i = 1; i < samples.length; i += 3)
    assert(samples[i] < 180, 'A frame exposed the masked green center')
  console.log(path.split('/').at(-1), ticks.length, 'frames', data.length, 'bytes')
  return ticks
}

await session(async ({ page, s, load, click, button, waitCanvas, shot, size }) => {
  const src = join(s.dir, 'motion.mp4')
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-v',
    'error',
    '-filter_threads',
    '1',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=30',
    '-vf',
    'drawbox=x=210:y=120:w=220:h=120:color=0x00ff00:t=fill',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-threads',
    '2',
    '-pix_fmt',
    'yuv420p',
    '-t',
    '2',
    '-movflags',
    '+faststart',
    src,
  ])
  const dialog = page.getByRole('dialog', { name: 'Export' })
  const setting = name => dialog.getByLabel(name, { exact: true })
  const select = (name, value) => setting(name).selectOption(String(value))
  let exports = 0
  const network = []
  page.on('download', () => exports++)
  page.on('request', req => {
    const url = new URL(req.url())
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      if (
        url.origin === s.origin &&
        url.pathname === '/api/library' &&
        req.method() === 'POST' &&
        req.headers()['content-type']?.startsWith('application/json')
      )
        return
      if (url.origin !== s.origin || !['GET', 'HEAD'].includes(req.method()))
        network.push([req.method(), url.pathname])
    }
  })
  await load('/app', '.quick-launch')
  const upload = () => page.locator('input[type=file]').first()
  async function mask() {
    await waitCanvas()
    const hide = button('Hide permanently on export').first()
    if (!(await hide.isVisible())) await click('Annotate')
    await hide.click()
    const r = await page.locator('canvas[aria-label="Project preview"]').boundingBox()
    await page.mouse.move(r.x + r.width * 0.28, r.y + r.height * 0.27)
    await page.mouse.down()
    await page.mouse.move(r.x + r.width * 0.72, r.y + r.height * 0.73, { steps: 3 })
    await page.mouse.up()
  }
  async function chooseGif() {
    await click('Export')
    await select('Format', 'gif')
    assert.equal(await setting('Frame rate').inputValue(), '15')
    await select('Resolution', 480)
  }
  async function download(name) {
    const waiting = page.waitForEvent('download', { timeout: 90000 })
    await click('Export GIF', dialog)
    const dl = await waiting
    assert.match(dl.suggestedFilename(), /\.gif$/)
    const out = join(s.dir, name + '.gif')
    await dl.saveAs(out)
    await dialog.waitFor({ state: 'hidden' })
    return out
  }
  await upload().setInputFiles(src)
  await mask()
  await chooseGif()
  await click('Share link', dialog)
  assert.equal(await setting('Format').count(), 0)
  assert.match(await dialog.innerText(), /MP4/)
  await click('Download', dialog)
  assert.equal(await setting('Format').inputValue(), 'gif')
  await shot('gif-export')
  // Cancel immediately when progress is exposed, before an encoder can finish
  // on a fast machine. A retry in the same dialog must still succeed.
  await dialog.evaluate(
    el =>
      new Promise(resolve => {
        const find = text => [...el.querySelectorAll('button')].find(b => b.textContent.trim() === text)
        const observer = new MutationObserver(() => {
          if (!el.querySelector('[role=progressbar]')) return
          observer.disconnect()
          find('Cancel').click()
          resolve()
        })
        observer.observe(el, { childList: true, subtree: true })
        find('Export GIF').click()
      }),
  )
  await button('Export GIF', dialog).waitFor()
  assert.equal(exports, 0)
  const motion = inspect(await download('video'), 2)
  assert(motion.length >= 28 && motion.length <= 30, 'Real video cadence')
  assert(motion.includes(6) && motion.includes(7), '15 fps distributes rounding error')
  await click('Done')
  await page.locator('.files .file').first().waitFor()
  const png = new Resvg(
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#13ec65"/><circle cx="80" cy="80" r="44" fill="#f12664"/></svg>',
    { font: { loadSystemFonts: false } },
  )
    .render()
    .asPng()
  await upload().setInputFiles({ name: 'Still.png', mimeType: 'image/png', buffer: png })
  await mask()
  await click('Motion')
  await click('Add zoom (Z)')
  await click('Add text (T)')
  // Exercise the same offline codec in a webview that refuses new workers.
  await page.evaluate(() => {
    const RealWorker = window.Worker
    window.Worker = class extends RealWorker {
      constructor(url, options) {
        if (options?.name === 'Stillcut GIF') throw new Error('Workers disabled by test')
        super(url, options)
      }
    }
  })
  await chooseGif()
  await select('Frame rate', 24)
  await select('Colors', 64)
  await size(375, 667)
  assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'The mobile dialog fits')
  await shot('gif-mobile')
  const still = inspect(await download('screenshot'), 5)
  assert(still.length > 5 && still.length < 120, 'Camera and text move, still frames coalesce')
  assert(still.includes(4) && still.includes(5), '24 fps distributes rounding error')
  assert(
    still.some(t => t >= 20),
    'Stationary frames hold their duration',
  )
  assert.equal(exports, 2)
  assert.deepEqual(network, [], 'No uploads or third-party requests')
})
