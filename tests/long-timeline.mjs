// Real 30-minute media, generated at low frame rate to isolate editor mechanics
// from encode speed. No incoming network requests or real display capture.
import { session } from './page.mjs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
await session(async ({ page, s, load, click, button, waitCanvas, shot, size }) => {
  const file = join(s.dir, 'Half hour.mp4')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-threads',
    '2',
    '-filter_threads',
    '1',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=320x180:rate=3:duration=1800',
    '-an',
    '-c:v',
    'libx264',
    '-threads',
    '2',
    '-pix_fmt',
    'yuv420p',
    '-crf',
    '38',
    '-g',
    '6',
    '-preset',
    'veryfast',
    '-movflags',
    '+faststart',
    file,
  ])
  await load('/app', '.quick-launch')
  await page.locator('input[type=file]').first().setInputFiles(file)
  await waitCanvas()
  const head = page.getByRole('slider', { name: 'Playhead' })
  const control = page.getByRole('slider', { name: 'Timeline zoom' })
  const scroll = page.locator('.tl-scroll')
  const zooms = page.locator('[data-track=zooms]')
  const time = async () => Number(await head.getAttribute('aria-valuenow'))
  const checkScale = async () => {
    const [viewport, extent, ticks] = await scroll.evaluate(el => [
      el.clientWidth,
      el.scrollWidth,
      el.querySelectorAll('.tl-ticks span').length,
    ])
    assert(viewport > 245)
    assert(extent >= 88000 && extent <= 93000, 'Expected 50 px/s. Got ' + extent + 'px')
    assert(ticks < 75 && ticks > 2, 'Expected a windowed ruler. Got ' + ticks + ' ticks')
    return { viewport, extent, ticks }
  }
  assert.equal(Number(await head.getAttribute('aria-valuemax')), 1800)
  const initialTime = await time()
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.tl-filmstrip[data-ready]')
    return canvas && canvas.getContext('2d').getImageData(10, 10, 1, 1).data[3] > 0
  })
  assert.equal(await time(), initialTime, 'Filmstrip generation must leave playback alone')
  assert.equal(await control.evaluate(el => getComputedStyle(el).appearance), 'none')
  await click('Export')
  const profile = page.getByLabel('Compression', { exact: true })
  const rate = page.getByLabel('Frame rate', { exact: true })
  assert.equal(await profile.inputValue(), 'source')
  assert.equal(await rate.inputValue(), 'source')
  await profile.selectOption('compact')
  await page.waitForFunction(() => {
    const rate = document.querySelector('select[aria-label="Frame rate"]')
    return rate?.selectedOptions[0]?.textContent?.includes('3 fps')
  })
  assert.equal(await profile.inputValue(), 'compact')
  await profile.selectOption('source')
  await rate.selectOption('24')
  assert.equal(await profile.inputValue(), 'balanced', 'Changing frame rate requires re-encoding')
  await click('Cancel', page.locator('.export-dialog'))
  const ticks = await page.locator('.tl-ticks').boundingBox()
  await page.mouse.click(ticks.x + ticks.width / 2, ticks.y + 6)
  assert(Math.abs((await time()) - 900) < 2)
  await click('Add zoom (Z)')
  const start = await time()
  assert(start > 895 && start < 905)
  const [unscaled, grip] = await zooms.evaluate(el => [
    el.clientWidth,
    el.querySelector('i').getBoundingClientRect().width,
  ])
  assert(grip <= unscaled * 0.5, 'An unzoomed segment should still have a target for moving')
  await control.press('End')
  await page.waitForFunction(() => document.querySelector('.tl-scroll')?.scrollLeft > 40000)
  const stats = await checkScale()
  assert(await page.locator('.tl-filmstrip').evaluate(c => c.width <= 4096 && c.height <= 100))
  const box = await zooms.boundingBox()
  assert(box.width > 98 && box.width < 130, 'Too small at full zoom: ' + box.width)
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 50, y, { steps: 10 })
  await page.mouse.up()
  await page.waitForFunction(
    start => Number(document.querySelector('.tl-head').getAttribute('aria-valuenow')) > start + 0.8,
    start,
  )
  const shift = (await time()) - start
  assert(Math.abs(shift - 1) < 0.06, 'The playhead did not follow the moved effect: ' + shift)
  await shot('timeline-long')
  const handle = await zooms.locator('[data-grab=out]').boundingBox()
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
  await page.mouse.down()
  await page.mouse.move(handle.x + handle.width / 2 - 24, handle.y + handle.height / 2, { steps: 6 })
  await page.mouse.up()
  assert(Math.abs((await zooms.boundingBox()).width - (box.width - 24)) < 2)
  await click('Undo', page.locator('.tl-tools'))
  assert(Math.abs((await zooms.boundingBox()).width - box.width) < 1)
  const fine = zooms.locator('[data-grab=out]')
  assert.match(await fine.getAttribute('title'), /Shift/)
  const gripBox = await fine.boundingBox()
  const gx = gripBox.x + gripBox.width / 2
  const gy = gripBox.y + gripBox.height / 2
  await page.mouse.move(gx, gy)
  await page.keyboard.down('Shift')
  try {
    await page.mouse.down()
    await page.mouse.move(gx - 50, gy, { steps: 10 })
    await page.mouse.up()
  } finally {
    await page.keyboard.up('Shift')
  }
  assert(Math.abs((await zooms.boundingBox()).width - (box.width - 5)) < 1.5)
  await click('Undo', page.locator('.tl-tools'))
  await head.press('End')
  await page.waitForFunction(() => document.querySelector('.tl-scroll').scrollLeft > 85000)
  assert.equal(await time(), 1800)
  await size(390, 844)
  await page.waitForFunction(() => document.querySelector('.tl-scroll').clientWidth < 390)
  await checkScale()
  await shot('timeline-long-mobile')
  await head.press('Home')
  await page.waitForFunction(() => document.querySelector('.tl-scroll').scrollLeft < 5)
  assert.equal(await time(), 0)
  await size(1200, 820)
  await control.press('Home')
  await page.waitForFunction(() => document.querySelector('.tl-scroll').scrollWidth < 1300)
  assert(await button('Zoom timeline out').isDisabled())
  await click('Done')
  await page.locator('.file').waitFor()
  console.log(
    '30min sample. ' +
      JSON.stringify({ ...stats, segmentPixels: box.width, dragSeconds: shift }) +
      '. Tested move, resize, undo, Home, End and phone viewport.',
  )
})
