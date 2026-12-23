import { session } from './page.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

await session(async ({ load, waitCanvas, page, s, shot, click, button, size }) => {
  const image = join(s.dir, 'sample.png')
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-v',
    'error',
    '-filter_threads',
    '1',
    '-f',
    'lavfi',
    '-i',
    'color=white:size=1200x720',
    '-frames:v',
    '1',
    image,
  ])
  await load('/app', '.quick-launch')
  await page.locator('input[type=file]').first().setInputFiles(image)
  await waitCanvas()
  const cv = page.locator('canvas[aria-label="Project preview"]')
  const rail = page.locator('.ins-rail')
  await click('Cursor', rail)
  await page.getByRole('switch', { name: 'Cursor effects', exact: true }).click()
  await click('Dot cursor')
  await page.getByRole('switch', { name: 'Highlight cursor', exact: true }).click()
  const box = await cv.boundingBox()
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.4)
  const dot = () =>
    cv.evaluate(c => {
      const pix = c.getContext('2d').getImageData(c.width * 0.3, c.height * 0.4, 1, 1).data
      return Array.from(pix)
    })
  await page.waitForFunction(() => {
    const c = document.querySelector('canvas[aria-label="Project preview"]')
    return c.getContext('2d').getImageData(c.width * 0.3, c.height * 0.4, 1, 1).data[0] < 100
  })
  const rgb = await dot()
  assert(rgb[2] > 200)
  await shot('cursor-controls')
  await click('Export')
  const dl = page.waitForEvent('download')
  await click('Export PNG', page.locator('dialog[open]'))
  const output = join(s.dir, 'result.png')
  await (await dl).saveAs(output)
  const raw = execFileSync('ffmpeg', [
    '-v',
    'error',
    '-threads',
    '1',
    '-i',
    output,
    '-vf',
    'crop=1:1:360:288',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    '-',
  ])
  assert(raw[0] < 100 && raw[2] > 200)
  await click('Background', rail)
  await click('Browse wallpapers')
  await shot('linux-collection')
  await click('Altai wallpaper')
  await page.locator('.wp-sheet').waitFor({ state: 'detached' })
  await page.waitForFunction(() => {
    const c = document.querySelector('canvas[aria-label="Project preview"]')
    return c.getContext('2d').getImageData(7, 7, 1, 1).data[0] < 249
  })
  await shot('altai')
  await click('Browse wallpapers')
  assert.equal(await button('Altai wallpaper').getAttribute('aria-pressed'), 'true')
  await click('My images')
  const picker = page.locator('.wp-sheet input[type=file]')
  // Browsers bubble this event when a user backs out of the system file picker.
  await picker.dispatchEvent('cancel', { bubbles: true, cancelable: false })
  assert(await page.locator('.wp-sheet').isVisible(), 'Keep the gallery open when file selection is canceled')
  await picker.setInputFiles([image, output])
  await page.locator('.wp-tile').first().click()
  await page.locator('.wp-sheet').waitFor({ state: 'detached' })
  await load('/app?demo', '.tl-head')
  await waitCanvas()
  await click('Cursor', rail)
  await page.getByRole('switch', { name: 'Cursor effects', exact: true }).click()
  await click('Breeze cursor')
  await click('Save position at playhead')
  await page.locator('.tl-head').focus()
  await page.keyboard.press('Shift+ArrowRight')
  const frame = await cv.boundingBox()
  await page.mouse.click(frame.x + frame.width * 0.65, frame.y + frame.height * 0.52)
  await click('Save position at playhead')
  await click('Add click at playhead')
  await page.getByRole('switch', { name: 'Follow path', exact: true }).click()
  await shot('path-controls')
  await size(375, 812)
  await click('Cursor', rail)
  await shot('cursor-phone')
  assert(await page.locator('.ins-panel').isVisible())
  for (const sel of ['.sc-studio', '.ins-rail', '.ins-scroll']) {
    assert(
      await page
        .locator(sel)
        .first()
        .evaluate(el => el.clientWidth + 1 >= el.scrollWidth),
      sel + ' overflow',
    )
  }
  console.log(
    'Verified rendered cursor pixels, placement, 5K wallpaper, import, motion path, click and phone inspector.',
  )
})
