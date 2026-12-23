// Track actual pixels at every available display callback, independently
// of the decoder, React renders, or the formatted timeline counter.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { session } from './page.mjs'

await session(async ({ load, waitCanvas, page, s, runtime }) => {
  for (const route of ['/app?demo', '/#editor', 'movie']) {
    if (route === 'movie') {
      const src = join(s.dir, 'slow.mp4')
      execFileSync('ffmpeg', [
        '-hide_banner',
        '-v',
        'error',
        '-filter_threads',
        '1',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=480x270:rate=24',
        '-t',
        '4',
        '-c:v',
        'libx264',
        '-threads',
        '2',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        src,
      ])
      // The sample may already be in the local library by the time the
      // movie is ready. Both library states support a file import.
      await load('/app', '.quick-launch, .files')
      await page.locator('input[type=file]').first().setInputFiles(src)
    } else await load(route, '.tl-head')
    await waitCanvas()
    const head = page.locator('.tl-head')
    if (route !== 'movie') {
      await page.waitForFunction(() => document.querySelector('.tl-still')?.naturalWidth === 160)
      assert.match(await page.locator('.tl-still').first().getAttribute('src'), /^data:image\/png;base64,/)
    }
    await head.focus()
    await page.keyboard.press('Home')
    await page.waitForTimeout(330)
    const result = await head.evaluate(async h => {
      const rail = h.closest('.tl-rail')
      const w = rail.getBoundingClientRect().width,
        offset = rail.getBoundingClientRect().left
      const length = Number(h.getAttribute('aria-valuemax'))
      const x = () =>
        ((h.getBoundingClientRect().left - offset + h.getBoundingClientRect().width / 2) * length) / w
      const time = () => Number(h.getAttribute('aria-valuenow'))
      const next = () => new Promise(r => requestAnimationFrame(r))
      document.querySelector('[aria-label="Play (Space)"]').click()
      let animated = false,
        moved = 0,
        frames = 0,
        prior,
        maxError = 0
      const start = performance.now()
      while (performance.now() - start < 5500 && time() < 1.8) {
        await next()
        if (time() < 0.16) continue
        const current = x()
        animated ||= h.getAnimations().some(a => a.playState === 'running')
        maxError = Math.max(maxError, Math.abs(current - time()))
        if (prior !== undefined) {
          frames++
          if (current > prior + 0.0001) moved++
        }
        prior = current
      }
      document.querySelector('[aria-label="Pause (Space)"]')?.click()
      await next()
      const stop = x(),
        t = time()
      await new Promise(r => setTimeout(r, 160))
      return { animated, moved, frames, maxError, stop, t, idle: x(), remaining: h.getAnimations().length }
    })
    console.log(runtime, route, JSON.stringify(result))
    assert(result.t > 1.5)
    assert(result.animated)
    assert(result.frames > 5 && result.moved / result.frames > 0.9)
    assert(result.maxError < 0.13)
    assert.equal(result.remaining, 0)
    assert(Math.abs(result.stop - result.t) < 0.03)
    assert.equal(result.stop, result.idle)
    await head.focus()
    for (const key of ['End', 'Home']) {
      await page.keyboard.press(key)
      const at = await head.evaluate(h => [
        Number(h.getAttribute('aria-valuenow')),
        Number(h.getAttribute('aria-valuemax')),
      ])
      assert.equal(at[0], key === 'End' ? at[1] : 0)
    }
    if (route === 'movie') {
      const step = async frame => {
        await page.waitForFunction(
          t => Math.abs(Number(document.querySelector('.tl-head').getAttribute('aria-valuenow')) - t) < 0.001,
          frame / 24,
        )
      }
      await page.getByRole('button', { name: 'Next frame (→)' }).click()
      await step(1)
      await head.focus()
      for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight')
      await step(6)
      await page.getByRole('button', { name: 'Previous frame (←)' }).click()
      await step(5)
      console.log('24 fps presentation order and queued keyboard stepping verified')
    }
  }
})
