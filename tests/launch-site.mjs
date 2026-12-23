// Launch film is a local release asset. No autoplay, metadata preload or
// network access to a third-party host before the viewer explicitly asks.
import { session } from './page.mjs'
import { copyFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await session(async ({ load, s, page, size, shot }) => {
  const film = 'Stillcut-launch.mp4'
  const asset = join('release', film)
  const final = existsSync(asset)
  copyFileSync(final ? asset : 'web/public/examples/valley.mp4', join(s.dir, film))
  await page.addInitScript(() => {
    document.addEventListener(
      'play',
      e => {
        if (e.target instanceof HTMLMediaElement) e.target.muted = true
      },
      true,
    )
  })
  const requests = []
  page.on('request', req => {
    if (req.url().includes(film)) requests.push(req.url())
  })
  await load('/', '.site-top')
  const start = page.getByRole('button', { name: /Watch film/ })
  await start.waitFor()
  assert.deepEqual(requests, [])
  const response = await page.request.get(s.origin + '/downloads/' + film, {
    headers: { Range: 'bytes=0-31' },
  })
  assert.equal(response.status(), 206)
  assert.equal((await response.body()).toString('ascii', 4, 8), 'ftyp')
  for (const [width, height] of [
    [1280, 790],
    [360, 720],
  ]) {
    await size(width, height)
    await start.click()
    const dialog = page.getByRole('dialog', { name: 'Meet Stillcut' })
    const video = dialog.locator('video')
    await video.waitFor()
    await page.waitForFunction(() => document.querySelector('.sc-film video')?.readyState >= 2)
    const duration = await video.evaluate(movie => {
      movie.pause()
      movie.currentTime = movie.duration * 0.62
      return movie.duration
    })
    if (final) assert(Math.abs(duration - 27) < 0.06)
    await page.waitForFunction(() => !document.querySelector('.sc-film video').seeking)
    assert(await dialog.evaluate(el => el.clientWidth >= el.scrollWidth - 1))
    await shot('launch-' + width)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
  }
  assert(requests.length > 0 && requests.every(q => q === s.origin + '/downloads/' + film))
  console.log(
    'Film dialog with byte ranges, responsive layouts, seek, dismiss and no initial movie fetch',
    final ? 'master' : 'fixture',
  )
})
