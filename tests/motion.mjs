// Check animations enabled and disabled, editor interaction timing, and a
// full-quality motion export made entirely with the built-in sample.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { session } from './page.mjs'
await session(async ({ load, waitCanvas, page, s, click, shot, button }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await load('/app?new=image', '.cr-launch')
  const slider = page.locator('.cr-slide')
  const transition = () => slider.evaluate(el => parseFloat(getComputedStyle(el).transitionDuration))
  assert((await transition()) > 0)
  await page.evaluate(() => {
    window.changes = []
    document
      .querySelector('.cr-slide')
      .addEventListener('transitionend', e => window.changes.push([e.propertyName, e.elapsedTime]))
  })
  await click('Record', page.locator('.cr-segment'))
  await page.waitForFunction(() =>
    window.changes.some(([name, t]) => name === 'transform' && t > 0 && t < 0.5),
  )
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await transition(), 0)
  await click('Screenshot', page.locator('.cr-segment'))
  console.log('Smooth mode transition and reduced-motion behavior verified.')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await load('/app?demo', '.tl-head')
  await waitCanvas()
  const ref = page.locator('.tl-head')
  const time = () => ref.evaluate(el => Number(el.getAttribute('aria-valuenow')))
  await ref.focus()
  await page.keyboard.press('Home')
  assert.equal(await time(), 0)
  await page.keyboard.press('Shift+ArrowRight')
  assert.equal(await time(), 1)
  await page.keyboard.press('ArrowRight')
  assert(Math.abs((await time()) - 1.033) < 0.002)
  await page.keyboard.press('Home')
  const stats = await page.evaluate(async () => {
    const head = document.querySelector('.tl-head')
    let changes = 0,
      threshold = 0,
      ticks = 0,
      prev = -1
    const frames = []
    const watcher = new MutationObserver(records => {
      changes += records.length
    })
    watcher.observe(document.querySelector('.ins-panel'), {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    })
    const t0 = performance.now()
    document.querySelector('[aria-label="Play (Space)"]').click()
    await new Promise(resolve => {
      function check() {
        const t = Number(head.getAttribute('aria-valuenow'))
        if (t !== prev) {
          if (t > 0 && threshold === 0) threshold = performance.now() - t0
          prev = t
          ticks++
          frames.push(performance.now() - t0)
        }
        if (t > 1.45 || performance.now() - t0 > 6500) resolve()
        else requestAnimationFrame(check)
      }
      requestAnimationFrame(check)
    })
    document.querySelector('[aria-label="Pause (Space)"]')?.click()
    watcher.disconnect()
    const gaps = frames
      .slice(1)
      .map((n, i) => n - frames[i])
      .sort((a, b) => a - b)
    return {
      ticks,
      changes,
      prev,
      firstUpdate: Math.round(threshold),
      medianGapMs: Math.round(gaps[Math.floor(gaps.length / 2)] || 0),
    }
  })
  console.log('Local headless playback', stats)
  assert(stats.ticks > 3 && stats.prev >= 1.45)
  assert.equal(stats.changes, 0, 'The inspector should not mutate during playback')
  await page.locator('.tl-zooms').first().click()
  await click('Next frame (→)')
  const at = await time()
  await click('Set focus on canvas')
  assert((await time()) < at)
  await click('Cancel focus')
  assert(Math.abs((await time()) - at) < 0.002, 'Canceled focus returns to the previous time')
  await page.keyboard.press('Escape')
  await button('Background', page.locator('.ins-rail')).click()
  await page.waitForTimeout(300)
  await shot('motion-effect')
  await click('Export')
  await page.getByLabel('Resolution', { exact: true }).selectOption('1080')
  await page.getByLabel('Frame rate', { exact: true }).selectOption('30')
  const compression = page.getByLabel('Compression', { exact: true })
  assert.equal(await compression.inputValue(), 'balanced')
  const estimate = page.locator('.export-settings p.sub')
  await compression.selectOption('compact')
  assert.match(await estimate.innerText(), /2\.8 Mbps/)
  await compression.selectOption('high')
  assert.match(await estimate.innerText(), /15\.6 Mbps/)
  await compression.selectOption('balanced')
  const download = page.waitForEvent('download', { timeout: 120000 })
  const start = performance.now()
  await click('Export MP4')
  const path = join(process.env.STILLCUT_SCREENSHOTS || s.dir, 'Stillcut-walkthrough.mp4')
  await (await download).saveAs(path)
  const ms = Math.round(performance.now() - start)
  const {
    streams: [meta],
  } = JSON.parse(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=duration,nb_frames,width,height,codec_name',
      '-of',
      'json',
      path,
    ]),
  )
  assert.equal(meta.width, 1920)
  assert.equal(meta.height, 1080)
  assert.equal(meta.codec_name, 'h264')
  assert(Math.abs(Number(meta.duration) - 5) < 0.2)
  assert.equal(Number(meta.nb_frames), 150)
  execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-threads', '2', '-i', path, '-f', 'null', '-'])
  console.log('Decoded 5s, 150 frames at 1920 × 1080. Export took ' + ms + ' ms')
})
