// End-to-end screenshot handoff in one private browser instance. Both capture
// and clipboard are doubles. No system devices, dialogs or clipboard are used.
import assert from 'node:assert/strict'
import { session } from './page.mjs'

await session(async ({ page, load, click, button, waitCanvas, shot, size }) => {
  const writes = []
  page.on('request', req => {
    if (req.method() !== 'GET' && /uploads|publish|projects|assist/.test(new URL(req.url()).pathname))
      writes.push(req.url())
  })
  await page.addInitScript(() => {
    localStorage.setItem('sc-prefs', JSON.stringify({ captureDefaults: { look: 'mist', watermark: 'Demo' } }))
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        async getDisplayMedia() {
          const c = document.createElement('canvas')
          c.width = 640
          c.height = 360
          const g = c.getContext('2d')
          function draw() {
            g.fillStyle = '#22cd86'
            g.fillRect(0, 0, 640, 360)
          }
          draw()
          const stream = c.captureStream(24)
          window.stream = stream
          const frame = setInterval(() => (stream.active ? draw() : clearInterval(frame)), 40)
          return stream
        },
        getUserMedia() {
          throw Error('Unexpected input')
        },
        enumerateDevices: async () => [],
        addEventListener() {},
        removeEventListener() {},
      },
    })
  })
  async function area(mode) {
    await load('/app?new=image', '.cr-launch')
    await page.evaluate(mode => {
      window.calls = []
      window.mode = mode
      window.ClipboardItem = class {
        constructor(map) {
          this.map = map
        }
        async getType(type) {
          return this.map[type]
        }
      }
      navigator.clipboard.write = async items => {
        const item = items[0]
        window.calls.push({ gesture: !!window.gesture, pending: item.map['image/png'] instanceof Promise })
        if (window.mode === 'early') throw new DOMException('Denied', 'NotAllowedError')
        const image = await item.getType('image/png')
        if (image.type !== 'image/png') throw Error('Missing PNG')
        const picture = await createImageBitmap(image)
        const canvas = document.createElement('canvas')
        canvas.width = picture.width
        canvas.height = picture.height
        const ctx = canvas.getContext('2d')
        ctx.drawImage(picture, 0, 0)
        picture.close()
        const pixel = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data)
        window.copiedPixels = {
          width: canvas.width,
          height: canvas.height,
          corner: pixel(1, 1),
          center: pixel(canvas.width / 2, canvas.height / 2),
        }
        if (window.mode === 'deny') throw new DOMException('Denied', 'NotAllowedError')
        if (window.mode === 'hold')
          await new Promise(resolve => {
            window.finishCopy = resolve
          })
      }
    }, mode)
    await click('Select area')
    await click('Select all')
    await page.waitForFunction(() => window.stream?.active === false)
  }
  async function pressCopy(scope) {
    await button('Copy image', scope).evaluate(button => {
      // Assert that clipboard.write starts on this stack, even though the item
      // is still being rendered. A second click must never start another copy.
      window.gesture = true
      button.click()
      button.click()
      window.gesture = false
    })
  }
  const snapshots = () => page.evaluate(() => window.calls)
  const region = page.locator('.sc-region[open]')
  const dialog = page.locator('.export-dialog[open]')
  await area('hold')
  await pressCopy(region)
  await page.waitForFunction(() => !!window.finishCopy)
  assert.deepEqual(await snapshots(), [{ gesture: true, pending: true }])
  await page.locator('.sc-delivery').waitFor()
  await shot('copy-pending')
  const image = await page.evaluate(() => window.copiedPixels)
  assert.equal(image.width, 640)
  assert(image.height > 360, 'The selected frame must be rendered before copying')
  assert(image.center[1] > 175 && image.corner[0] > 100, 'Clipboard received the unstyled screenshot')
  await page.evaluate(() => window.finishCopy())
  await page.locator('.sc-delivery').waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.sc-studio').count(), 0)
  assert.equal(await page.locator('.files .file').count(), 0)

  await area('early')
  await pressCopy(region)
  await waitCanvas()
  assert.deepEqual(await snapshots(), [{ gesture: true, pending: true }])
  assert.equal(await page.locator('.sc-delivery').count(), 0, 'Denied quick copy must release the launcher')
  await page.evaluate(() => {
    window.mode = 'deny'
  })
  await click('Export')
  await click('Clipboard', dialog)
  await pressCopy(dialog)
  await dialog.getByRole('alert').waitFor()
  assert.deepEqual((await snapshots()).at(-1), { gesture: true, pending: true })
  assert.equal((await snapshots()).length, 2)
  await shot('copy-fallback')
  const download = page.waitForEvent('download')
  await click('Download PNG instead', dialog)
  assert.match((await download).suggestedFilename(), /\.png$/i)
  await dialog.waitFor({ state: 'hidden' })
  await page.evaluate(() => {
    window.mode = 'hold'
  })
  await click('Export')
  await click('Clipboard', dialog)
  await pressCopy(dialog)
  await page.waitForFunction(() => !!window.finishCopy)
  assert.equal((await snapshots()).length, 3)
  assert(await button('Cancel', dialog).isDisabled(), 'Committed clipboard write must finish before closing')
  await page.evaluate(() => window.finishCopy())
  await dialog.waitFor({ state: 'hidden' })
  await click('Export')
  await dialog.waitFor()
  const keyboardSave = page.waitForEvent('download')
  await page.keyboard.press('Control+s')
  assert.match((await keyboardSave).suggestedFilename(), /\.png$/i)
  await dialog.waitFor({ state: 'hidden' })

  // Stub the native bridge on the built-in project. Direct PNG commands
  // should not create or append work files, even after an interrupted save.
  await page.addInitScript(() => {
    localStorage.removeItem('stillcut-setup-v1')
    window.nativeCalls = []
    window.cancelSave = true
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' })
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      convertFileSrc: src => src,
      invoke: async (cmd, args = {}, options = {}) => {
        if (['work_new', 'work_append', 'work_remove', 'save_file', 'copy_image'].includes(cmd))
          window.nativeCalls.push(cmd)
        if (cmd === 'copy_image' || cmd === 'save_file') {
          const bytes = new Uint8Array(args)
          if (bytes[0] !== 137 || bytes[1] !== 80 || bytes.length < 1024) throw Error('Expected raw PNG')
          if (cmd === 'save_file') {
            const name = decodeURIComponent(options.headers?.['x-name'] || '')
            if (!name.endsWith('.png')) throw Error('Invalid PNG filename')
            if (window.cancelSave) {
              window.cancelSave = false
              return false
            }
            return true
          }
          return
        }
        if (cmd === 'server') return 'http://127.0.0.1:4123'
        if (cmd === 'capture_caps') return { platform: 'macos', supportsMic: true, supportsSystemAudio: true }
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
        if (cmd === 'persist_work') window.samplePersisted = true
        if (['layout', 'plugin:event|unlisten', 'work_append'].includes(cmd)) return
        if (['work_new', 'persist_work'].includes(cmd)) return '/mock/sample.jpeg'
        throw Error('Unmocked desktop operation ' + cmd)
      },
    }
  })
  await size(1280, 860)
  await load('/app', '.sc-onboarding')
  await click('Try sample project')
  await waitCanvas()
  await click('Static')
  // The initial autosave independently stages the sample JPEG. Wait for
  // that write before isolating the save and copy calls below.
  await page.waitForFunction(() => window.samplePersisted)
  await click('Export')
  await page.evaluate(() => {
    window.nativeCalls.length = 0
    window.encodedPngs = 0
    const toBlob = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      if (args[1] === 'image/png') window.encodedPngs++
      return toBlob.apply(this, args)
    }
  })
  await click('Export PNG', dialog)
  await dialog.getByText('Save canceled. Your edits are unchanged.').waitFor()
  await click('Export PNG', dialog)
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => window.encodedPngs), 1, 'Retry should reuse the flattened PNG')
  await click('Export')
  await click('Clipboard', dialog)
  await click('Copy image', dialog)
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await page.evaluate(() => window.nativeCalls), ['save_file', 'save_file', 'copy_image'])
  assert.deepEqual(writes, [])
  console.log('Area gesture, styles, denial fallback, keyboard, one-shot copy and native PNG handoff passed')
})
