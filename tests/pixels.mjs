// One synthetic image plus the bundled example. The mock desktop bridge has
// no access to the operating system, media devices or clipboard.
import assert from 'node:assert/strict'
import { Resvg } from '@resvg/resvg-js'
import { session } from './page.mjs'

await session(async ({ page, load, waitCanvas, click, button, shot, size }) => {
  const panel = page.locator('dialog.st-pixels[open]')
  const surface = panel.locator('[aria-label="Screenshot pixels"]')
  const x = panel.getByLabel('X coordinate')
  const y = panel.getByLabel('Y coordinate')
  const value = label => panel.getByLabel(label + ' value').textContent()
  const at = async (ix, iy) => {
    await x.fill(String(ix))
    await y.fill(String(iy))
    await y.blur()
  }
  async function inspect() {
    await page.getByRole('button', { name: /^Inspect pixels/ }).click()
    await x.waitFor()
    await page.waitForFunction(
      () => document.querySelector('.pi-sheet canvas')?.getBoundingClientRect().width > 10,
    )
  }
  const close = async () => {
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
  }
  const copied = () => page.evaluate(() => window.testCopied)
  const fits = async () => {
    const [excess, height] = await panel.evaluate(d => [
      d.scrollWidth - d.clientWidth,
      d.scrollHeight - d.clientHeight,
    ])
    assert(excess <= 1 && height <= 1, 'Pixel inspector overflow ' + excess + ' × ' + height)
  }
  const writes = []
  page.on('request', req => {
    const route = new URL(req.url()).pathname
    if (req.method() !== 'GET' && /upload|publish|projects|assist/.test(route)) writes.push(route)
  })
  const image = new Resvg(
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><path d="M0 0H640V360H0Z" fill="#24df50"/><path d="M0 0H219V360H0Z" fill="#036892"/><path d="M430 0H640V360H430Z" fill="#db6485"/></svg>',
    { font: { loadSystemFonts: false } },
  )
    .render()
    .asPng()
  await load('/app', '.quick-launch')
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'colors.png', mimeType: 'image/png', buffer: image })
  await waitCanvas()
  assert.equal(await button('Find private text').count(), 0)
  await inspect()
  assert.deepEqual(await surface.evaluate(el => [el.width, el.height]), [640, 360])
  await at(320, 180)
  assert.equal(await value('HEX'), '#24DF50')
  assert.equal(await copied(), undefined)
  await click('Copy HEX', panel)
  assert.equal(await copied(), '#24DF50')
  await click('Copy RGB', panel)
  assert.equal(await copied(), 'rgb(36, 223, 80)')
  await fits()
  await shot('pixels-color')
  await at(219, 180)
  await surface.press('ArrowLeft')
  assert.equal(await x.inputValue(), '218')
  assert.equal(await value('HEX'), '#036892')
  const grid = button('Pick a nearby pixel', panel)
  const area = await grid.boundingBox()
  await grid.click({ position: { x: (area.width * 8.5) / 15, y: area.height / 2 } })
  assert.equal(await x.inputValue(), '219')
  assert.equal(await value('HEX'), '#24DF50')
  await surface.press('Shift+ArrowUp')
  assert.equal(await y.inputValue(), '170')
  await click('Ruler', panel)
  await surface.press('Enter')
  await at(222, 174)
  assert.equal(await value('Distance'), '5 px')
  await click('Copy Distance', panel)
  assert.equal(await copied(), '5 px')
  await click('Rectangle', panel)
  assert.equal(await value('Size'), '4 × 5 px')
  await click('Start', panel)
  await at(0, 0)
  await click('End', panel)
  await at(639, 359)
  assert.equal(await value('Size'), '640 × 360 px')
  await click('Copy Size', panel)
  assert.equal(await copied(), '640 × 360 px')
  await size(375, 667)
  await shot('pixels-phone')
  await fits()
  const bounds = await surface.boundingBox()
  await page.mouse.move(bounds.x + bounds.width * 0.75, bounds.y + bounds.height * 0.8)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width * 0.35, bounds.y + bounds.height * 0.3, { steps: 5 })
  await page.mouse.up()
  const measured = await value('Size')
  const [dx, dy] = measured.match(/\d+/g).map(Number)
  assert(Math.abs(dx - 257) < 5 && Math.abs(dy - 181) < 5, 'Scaled drag returned ' + measured)
  await shot('pixels-drag')
  await close()
  await size(1300, 810)
  const hide = button('Hide permanently on export').first()
  if (!(await hide.isVisible())) await click('Annotate')
  await hide.click()
  const preview = page.locator('canvas[aria-label="Project preview"]')
  const r = await preview.boundingBox()
  await page.mouse.move(r.x + r.width * 0.4, r.y + r.height * 0.4)
  await page.mouse.down()
  await page.mouse.move(r.x + r.width * 0.6, r.y + r.height * 0.6, { steps: 4 })
  await page.mouse.up()
  await inspect()
  await at(320, 180)
  assert.notEqual(await value('HEX'), '#24DF50')
  const center = await surface.evaluate(el =>
    Array.from(el.getContext('2d').getImageData(320, 180, 1, 1).data),
  )
  assert(center[1] < 180 && center[3] === 255, 'Inspector showed a hidden green pixel')
  assert.equal(await copied(), '640 × 360 px', 'Sampling must not copy anything')
  await close()
  await click('Motion')
  assert.equal(await page.getByRole('button', { name: /^Inspect pixels/ }).count(), 0)
  await page.locator('.st-actions .primary').click()
  await page.locator('.files .file').first().waitFor()

  // Review two mock OCR boxes on the bundled sample. Its tilted, framed
  // composition exercises the real projection, mask preview and coverage check.
  await page.addInitScript(() => {
    localStorage.removeItem('stillcut-setup-v1')
    window.scans = []
    window.desktopUnexpected = []
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' })
    const noMedia = () => {
      window.desktopUnexpected.push('device')
      throw Error('Forbidden device access')
    }
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: noMedia,
        getDisplayMedia: noMedia,
        enumerateDevices: noMedia,
        addEventListener() {},
        removeEventListener() {},
      },
    })
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      convertFileSrc: src => src,
      invoke: async (cmd, args = {}, options = {}) => {
        if (cmd === 'replay_inbox') return []
        if (cmd === 'replay_status')
          return {
            active: false,
            starting: false,
            stopping: false,
            saving: false,
            seconds: 0,
            available: 0,
            bytes: 0,
            mic: false,
            systemAudio: false,
          }
        if (cmd === 'active_shortcuts')
          return {
            screenshot: { binding: 'CmdOrCtrl+Shift+2', global: true },
            display: { binding: null, global: false },
            record: { binding: 'CmdOrCtrl+Shift+6', global: true },
            replay: { binding: 'CmdOrCtrl+Shift+7', global: true },
            'toggle-replay': { binding: null, global: false },
          }
        if (cmd === 'read_text') {
          if (
            options.headers?.['x-private-text'] !== '1' ||
            !(args instanceof Uint8Array) ||
            args[0] !== 137 ||
            args[1] !== 80
          )
            throw Error('Missing local, opt-in PNG')
          window.scans.push(args.length)
          return {
            truncated: false,
            words: [
              { text: 'demo@example.org', line: 1, x: 0.45, y: 0.48, width: 0.1, height: 0.04 },
              { text: '(415) 555-0182', line: 2, x: 0.52, y: 0.66, width: 0.1, height: 0.035 },
            ],
          }
        }
        if (cmd === 'capture_caps') return { platform: 'macos', supportsMic: true, supportsSystemAudio: true }
        if (cmd === 'server') return 'http://127.0.0.1:4123'
        if (cmd === 'api') {
          const config = {
            origin: 'http://127.0.0.1:4123',
            version: 'test',
            downloads: [],
            limit: 32e6,
            seconds: 60,
          }
          const library = { devices: [{ current: true, id: 'test' }], items: [], used: 0 }
          return { status: 200, body: JSON.stringify(args.path === '/api/config' ? config : library) }
        }
        if (cmd === 'plugin:event|listen') return 1
        if (['layout', 'plugin:event|unlisten', 'work_append'].includes(cmd)) return
        if (['work_new', 'persist_work'].includes(cmd)) return '/mock/sample.jpeg'
        window.desktopUnexpected.push(cmd)
        throw Error('Unmocked command ' + cmd)
      },
    }
  })
  await load('/app', '.sc-onboarding')
  await click('Try sample project')
  await waitCanvas()
  await click('Static')
  const review = page.locator('.st-private[open]')
  const count = () => page.evaluate(() => window.scans.length)
  await click('Find private text')
  await button('Scan screenshot', review).waitFor()
  assert.equal(await count(), 0)
  await click('Cancel', review)
  await click('Find private text')
  await click('Scan screenshot', review)
  const both = button('Apply 2 masks', review)
  await both.waitFor()
  assert.equal(await count(), 1)
  assert(!(await review.innerText()).includes('demo@example.org'))
  await click('Show text', review)
  assert(await both.isDisabled(), 'Mask review must be visible to apply')
  await click('Show masks', review)
  await click('Cancel', review)
  assert(await button('Undo').isDisabled())
  await click('Find private text')
  await click('Scan screenshot', review)
  await review.getByRole('checkbox', { name: 'Phone 2' }).uncheck()
  await shot('private-text-review')
  await click('Apply 1 mask', review)
  await review.waitFor({ state: 'hidden' })
  assert.equal(await count(), 2)
  await inspect()
  const isMasked = () =>
    surface.evaluate(el => {
      const [r, g, b, a] = el.getContext('2d').getImageData(el.width / 2, el.height / 2, 1, 1).data
      return Math.abs(r - 18) <= 2 && Math.abs(g - 19) <= 2 && Math.abs(b - 24) <= 2 && a === 255
    })
  assert(await isMasked(), 'The rendered mask must hide the suggested pixels')
  await close()
  await click('Undo')
  await inspect()
  assert(!(await isMasked()), 'Undo should remove the batch')
  await close()
  await click('Redo')
  await inspect()
  assert(await isMasked(), 'Redo should restore it')
  await close()
  assert.deepEqual(await page.evaluate(() => window.desktopUnexpected), [])
  assert.deepEqual(writes, [])
  console.log(
    'Local full-resolution picking, keyboard, ruler, responsive drag, private review and undo passed',
  )
})
