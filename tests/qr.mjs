// Real synthetic PNGs, a loopback-only publisher and a simulated clipboard.
import assert from 'node:assert/strict'
import { Resvg } from '@resvg/resvg-js'
import { execFileSync } from 'node:child_process'
import { session } from './page.mjs'
import qrcode from 'qrcode-generator'
import jsQR from 'jsqr'

await session(async ({ load, page, waitCanvas, click, button, shot, s, size }) => {
  const external = []
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.protocol === 'http:' && url.origin === s.origin) return route.continue()
    if (url.protocol === 'https:' || url.protocol === 'http:') external.push(url.origin)
    return route.abort()
  })
  const value = 'https://example.invalid/never-follow?q=stillcut'
  const code = qrcode(0, 'M')
  code.addData(value)
  code.make()
  const image = new Resvg(code.createSvgTag(12, 48)).render().asPng()
  await load('/app', '.quick-launch')
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'one.png', mimeType: 'image/png', buffer: image })
  await waitCanvas()
  const scan = async () => {
    await click('Export options')
    await click('Read QR code')
  }
  await scan()
  const payload = page.getByLabel('QR contents')
  await payload.waitFor()
  assert.equal(await payload.inputValue(), value)
  await click('Copy text')
  assert.equal(await page.evaluate(() => window.testCopied), value)
  await shot('qr-read')
  await page.keyboard.press('Escape')
  const hide = button('Hide permanently on export').first()
  if (!(await hide.isVisible())) await click('Annotate')
  await hide.click()
  const box = await page.locator('canvas[aria-label="Project preview"]').boundingBox()
  await page.mouse.move(box.x + box.width * 0.06, box.y + box.height * 0.06)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.94, box.y + box.height * 0.94, { steps: 5 })
  await page.mouse.up()
  await scan()
  await page.getByText('No readable QR code').waitFor()
  await page.keyboard.press('Escape')
  assert.deepEqual(external, [])
  const dialog = page.getByRole('dialog').last()
  await click('Share capture')
  await click('Continue', dialog)
  await click('Upload and copy link', dialog)
  const input = page.getByLabel('Copy link value')
  await input.waitFor()
  await size(375, 720)
  for (const direct of [false, true]) {
    if (direct) await page.getByText('Direct PNG', { exact: true }).click()
    const url = await input.inputValue()
    assert(url.startsWith(s.origin + (direct ? '/m/' : '/s/')))
    await click('Show QR code')
    const canvas = page.locator('.sc-link-code canvas')
    await canvas.waitFor()
    const side = await canvas.evaluate(c => c.width)
    assert(side >= 400)
    if (!direct) await shot('qr-share')
    const [download] = await Promise.all([page.waitForEvent('download'), click('Download QR code', dialog)])
    const path = await download.path()
    const decoded = execFileSync(
      'ffmpeg',
      ['-v', 'error', '-i', path, '-vframes', '1', '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'],
      { maxBuffer: 4 << 20 },
    )
    const data = jsQR(new Uint8ClampedArray(decoded), side, side)
    assert.equal(data?.data, url)
    await click('Done', dialog)
  }
  assert.deepEqual(external, [])
  console.log(
    'QR scan uses the edited frame. Mask respected. No outbound traffic. Downloaded preview and direct links decode.',
  )
})
