// Load a second service worker while a project is open. An old editor must
// still be able to request code-split modules when the network goes away.
import { session } from './page.mjs'
import { cpSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
const dir = mkdtempSync(join(tmpdir(), 'stillcut-shell-'))
try {
  cpSync('web/dist', dir, { recursive: true })
  const sw = join(dir, 'sw.js')
  const first = readFileSync(sw, 'utf8')
  const name = first.match(/stillcut-shell-[\da-f]{12}/)?.[0]
  assert(name, 'Build the production service worker first.')
  const replacement = name + '-updated'
  await session(
    async ({ page, context, s, load, click, waitCanvas, runtime }) => {
      if (!['chrome', 'chromium'].includes(runtime))
        throw new Error('Use Chrome or Chromium for the update lifecycle check.')
      await load('/app?demo', '.sc-timeline')
      await waitCanvas()
      await page.waitForFunction(() => navigator.serviceWorker.controller)
      assert((await page.evaluate(() => caches.keys())).includes(name))
      writeFileSync(sw, first.replace(name, replacement))
      await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.ready
        await reg.update()
      })
      await page.waitForFunction(async () => Boolean((await navigator.serviceWorker.ready).waiting))
      const both = await page.evaluate(() => caches.keys())
      assert(both.includes(name) && both.includes(replacement))
      await context.setOffline(true)
      await click('Export')
      await page.getByLabel('Resolution', { exact: true }).selectOption('720')
      const download = page.waitForEvent('download', { timeout: 60000 })
      await click('Export MP4')
      const out = join(s.dir, 'from-cache.mp4')
      await (await download).saveAs(out)
      const result = execFileSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-select_streams',
          'v',
          '-of',
          'csv=p=0',
          '-show_entries',
          'stream=codec_name,height',
          out,
        ],
        { encoding: 'utf8' },
      ).trim()
      assert.equal(result, 'h264,720')
      const urls = await page.evaluate(
        async name => (await (await caches.open(name)).keys()).map(r => new URL(r.url).pathname),
        name,
      )
      assert(!urls.some(path => /^\/(api|s|m|downloads)\//.test(path)))
      assert(urls.some(path => path.startsWith('/assets/motion-')))
      assert(
        urls.some(path => path.endsWith('.wasm')),
        'service worker omitted the software encoder',
      )
      // Start a different project with only weak codecs, while still offline
      // and the new service worker is waiting. The native MP4 above did not
      // load the Opus or VP8 encoders into the page.
      await click('Done')
      await page.locator('.quick-launch, .files').first().waitFor()
      const sample = join(s.dir, 'weak.webm')
      execFileSync('ffmpeg', [
        '-v',
        'error',
        '-filter_threads',
        '1',
        '-f',
        'lavfi',
        '-i',
        'color=blue:s=256x144:r=12:d=0.75',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=660:sample_rate=48000:duration=0.75',
        '-threads',
        '1',
        '-c:v',
        'libvpx',
        '-c:a',
        'libopus',
        sample,
      ])
      await page.evaluate(() => {
        for (const name of ['VideoDecoder', 'AudioDecoder', 'VideoEncoder', 'AudioEncoder', 'MediaRecorder'])
          Object.defineProperty(window, name, { value: undefined, configurable: true })
        const original = HTMLCanvasElement.prototype.toBlob
        HTMLCanvasElement.prototype.toBlob = function (cb, type, q) {
          return original.call(this, cb, type === 'image/webp' ? 'image/png' : type, q)
        }
      })
      await page.locator('input[type=file]').first().setInputFiles(sample)
      await waitCanvas()
      await click('Export')
      await page.getByLabel('Format', { exact: true }).selectOption('webm')
      await page.getByLabel('Compression', { exact: true }).selectOption('balanced')
      await page.getByLabel('Frame rate', { exact: true }).selectOption('24')
      const second = page.waitForEvent('download', { timeout: 60000 })
      await page.getByRole('button', { name: /^Export WebM$/i }).click()
      const fallback = join(s.dir, 'from-software.webm')
      await (await second).saveAs(fallback)
      const streams = JSON.parse(
        execFileSync('ffprobe', [
          '-v',
          'error',
          '-show_entries',
          'stream=codec_name',
          '-of',
          'json',
          fallback,
        ]),
      ).streams
      assert.deepEqual(streams.map(s => s.codec_name).sort(), ['opus', 'vp8'])
      const sound = execFileSync('ffmpeg', [
        '-v',
        'error',
        '-threads',
        '1',
        '-i',
        fallback,
        '-vn',
        '-f',
        's16le',
        '-',
      ])
      assert(
        sound.some((_, i) => !(i % 2) && Math.abs(sound.readInt16LE(i)) > 300),
        'offline WebM was silent',
      )
      await context.setOffline(false)
      // An uncontrolled empty document frees the last client of the old version.
      await page.goto('about:blank')
      await page.goto(s.origin + '/app')
      await page.waitForFunction(
        async ({ old, latest }) => {
          const names = await caches.keys()
          return !names.includes(old) && names.includes(latest)
        },
        { old: name, latest: replacement },
      )
      console.log(
        'Offline MP4 and software WebM with sound both worked during the upgrade. The retired shell was removed after leaving the editor.',
      )
    },
    { STILLCUT_WEB: dir },
  )
} finally {
  rmSync(dir, { recursive: true, force: true })
}
