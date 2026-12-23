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
    localStorage.setItem(
      'sc-prefs',
      JSON.stringify(
        location.search.includes('new=video')
          ? { saveLocal: !location.search.includes('slowLibrary') }
          : { captureDefaults: { look: 'mist', watermark: 'Demo' } },
      ),
    )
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
  await page.waitForFunction(() => !document.querySelector('dialog[open]'))
  await page.evaluate(() => {
    window.importClicks = 0
    // Intercept the hidden file input before a real chooser can open.
    document.addEventListener(
      'click',
      event => {
        if (event.target instanceof HTMLInputElement && event.target.type === 'file') {
          event.preventDefault()
          window.importClicks++
        }
      },
      true,
    )
  })
  await page.keyboard.press('Control+i')
  await page.keyboard.press('n')
  assert.equal(await page.evaluate(() => window.importClicks), 0, 'Import interrupted a pending copy')
  assert.equal(await page.locator('.launcher-popup').count(), 0, 'New capture interrupted a pending copy')
  await shot('copy-pending')
  const image = await page.evaluate(() => window.copiedPixels)
  assert.equal(image.width, 640)
  assert(image.height > 360, 'The selected frame must be rendered before copying')
  assert(image.center[1] > 175 && image.corner[0] > 100, 'Clipboard received the unstyled screenshot')
  await page.evaluate(() => window.finishCopy())
  await page.locator('.sc-delivery').waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.sc-studio').count(), 0)
  assert.equal(await page.locator('.files .file').count(), 0)
  await page.keyboard.press('Control+i')
  assert.equal(await page.evaluate(() => window.importClicks), 1, 'Import stayed locked after copy')
  await page.keyboard.press('n')
  await page.locator('.launcher-popup').waitFor()

  // Fail just the selected PNG after clipboard.write has been issued. Keep
  // the frozen frame and the privacy mask, then retry from the same picker.
  await area('allow')
  await click('Hide permanently', region)
  const stage = await region.locator('.sc-region-stage').boundingBox()
  await page.mouse.move(stage.x + stage.width * 0.35, stage.y + stage.height * 0.3)
  await page.mouse.down()
  await page.mouse.move(stage.x + stage.width * 0.65, stage.y + stage.height * 0.7)
  await page.mouse.up()
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
      if (args[0] !== 'image/png' || this.width !== 640 || this.height !== 360)
        return encode.call(this, callback, ...args)
      HTMLCanvasElement.prototype.toBlob = encode
      window.failSelection = () => callback(null)
    }
  })
  await pressCopy(region)
  await page.waitForFunction(() => !!window.failSelection)
  assert(await button('Copy image', region).isDisabled())
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.failSelection())
  const failed = region.getByRole('alert')
  await failed.waitFor()
  assert.match(await failed.innerText(), /smaller region/i)
  assert.equal(await page.getByText(/smaller region/i).count(), 1, 'Duplicate crop error')
  assert.equal(await page.locator('.sc-delivery').count(), 0)
  assert(await button('Undo', region).isEnabled(), 'Mask was discarded after a failed crop')
  assert.deepEqual(await snapshots(), [{ gesture: true, pending: true }])
  assert.equal(await page.evaluate(() => window.copiedPixels), undefined)
  await pressCopy(region)
  await page.waitForFunction(() => !!window.copiedPixels)
  await page.locator('.sc-delivery').waitFor({ state: 'hidden' })
  const retry = await page.evaluate(() => window.copiedPixels)
  assert(retry.height > 360 && retry.corner[0] > 100, 'Retry bypassed the selected look')
  assert.deepEqual(retry.center, [17, 19, 24, 255], 'Retry lost the privacy mask')
  assert.deepEqual(await snapshots(), [
    { gesture: true, pending: true },
    { gesture: true, pending: true },
  ])
  assert.equal(await region.count(), 0)
  assert.equal(await page.locator('.sc-studio').count(), 0)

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
    if (location.search.includes('new=video')) localStorage.setItem('stillcut-setup-v1', 'done')
    else localStorage.removeItem('stillcut-setup-v1')
    const instant = location.search.includes('instant')
    const slowLibrary = location.search.includes('slowLibrary')
    const origin = instant ? 'https://share.stillcut.invalid' : 'http://127.0.0.1:4123'
    if (instant)
      localStorage.setItem('sc-auto-upload', JSON.stringify({ origin, device: 'test', grant: 'fixture' }))
    window.nativeCalls = []
    window.cancelSave = true
    const callbacks = new Map(),
      events = new Map()
    window.emitAction = payload => {
      for (const id of events.get('stillcut-action') || [])
        callbacks.get(id)?.({ event: 'stillcut-action', payload })
    }
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' })
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
    window.__TAURI_INTERNALS__ = {
      transformCallback: cb => {
        const id = callbacks.size + 1
        callbacks.set(id, cb)
        return id
      },
      convertFileSrc: src => (src.endsWith('.mp4') ? '/examples/valley.mp4' : src),
      invoke: async (cmd, args = {}, options = {}) => {
        if (cmd === 'plugin:event|listen') {
          const tokens = events.get(args.event) || new Set()
          tokens.add(args.handler)
          events.set(args.event, tokens)
          return args.handler
        }
        if (cmd === 'plugin:event|unlisten') {
          events.get(args.event)?.delete(args.eventId)
          return
        }
        if (cmd === 'layout') {
          if (args.mode === 'workspace' && window.holdWorkspace) {
            window.holdWorkspace = false
            await new Promise(resolve => {
              window.releaseWorkspace = resolve
            })
            window.releaseWorkspace = null
          } else if (window.releaseWorkspace) {
            window.overlap = args.mode
          }
          window.mode = args.mode
          return
        }
        if (cmd === 'start_recording') {
          window.nativeCalls.push(cmd + ':' + args.id)
          return
        }
        if (cmd === 'stop_recording') {
          window.nativeCalls.push(cmd)
          return { path: '/mock/cache.mp4', duration: 2, points: [] }
        }
        if (instant && cmd === 'upload') {
          window.nativeCalls.push(cmd + ':' + args.path)
          return {
            status: 200,
            body: JSON.stringify({
              id: 'mMBYNXpYQzoy_Wi8cQrcXg',
              video: true,
              title: 'Fixture',
              bytes: 1234,
            }),
          }
        }
        if (instant && cmd === 'copy_link') {
          window.nativeCalls.push(cmd + ':' + args.text)
          await new Promise(resolve => {
            window.completeCopy = resolve
          })
          return
        }
        if (cmd === 'persist_work' && args.path === '/mock/cache.mp4') {
          window.nativeCalls.push(cmd)
          if (window.failMove) throw Error('Cannot move open recording')
          return '/mock/project.mp4'
        }
        if (cmd === 'duplicate_work' && args.path === '/mock/cache.mp4') {
          window.nativeCalls.push(cmd)
          return '/mock/project.mp4'
        }
        if (cmd === 'work_remove' && args.path === '/mock/cache.mp4') {
          window.nativeCalls.push(cmd)
          return
        }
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
        if (cmd === 'server') return origin
        if (cmd === 'capture_caps')
          return { platform: 'macos', recordingBar: true, supportsMic: true, supportsSystemAudio: true }
        if (cmd === 'api') {
          if (slowLibrary && args.path === '/api/library' && !window.releaseLibrary) {
            window.nativeCalls.push('held-library')
            await new Promise(resolve => {
              window.releaseLibrary = resolve
            })
          }
          const config = {
            origin,
            version: 'test',
            downloads: [],
            limit: 32e6,
            seconds: 60,
          }
          const library = { devices: [{ current: true, id: 'test' }], items: [], used: 0 }
          return { status: 200, body: JSON.stringify(args.path === '/api/config' ? config : library) }
        }
        if (cmd === 'persist_work') window.samplePersisted = true
        if (cmd === 'work_append') return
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
  // The actual Workspace receives the tray and shortcut events. A private
  // fixture supplies the frames, with no system recording or file access.
  if (
    await page.evaluate(
      () => !!document.createElement('video').canPlayType('video/mp4; codecs="avc1.42E01E"'),
    )
  ) {
    for (const action of ['stop', 'record']) {
      await load('/app?new=video', '.cr-launch')
      await page.evaluate(fail => {
        window.failMove = fail
      }, action === 'record')
      await click('Record screen')
      await button('Stop').waitFor()
      await page.evaluate(action => window.emitAction(action), action)
      await waitCanvas()
      await page.waitForFunction(() => window.mode === 'editor')
      const expected = ['start_recording:primary', 'stop_recording', 'persist_work']
      if (action === 'record') expected.push('duplicate_work')
      assert.deepEqual(await page.evaluate(() => window.nativeCalls), expected)
      await page.getByLabel('Project name').fill('Edited after ' + action)
      await click('Done')
      await page
        .getByText('Edited after ' + action, { exact: true })
        .first()
        .waitFor()
      if (action === 'record') {
        await page.waitForFunction(() => window.nativeCalls.includes('work_remove'))
        expected.push('work_remove')
      }
      assert.deepEqual(await page.evaluate(() => window.nativeCalls), expected)
      if (action === 'stop') {
        // On a slow native resize, the library can be interactive before
        // AppKit has finished switching away from the editor window.
        const card = page.locator('.file-image[aria-label^="Open Edited after stop "]')
        await card.click()
        await waitCanvas()
        await page.waitForFunction(() => window.mode === 'editor')
        await page.evaluate(() => {
          window.holdWorkspace = true
          window.emitAction('library')
        })
        await page.waitForFunction(() => !!window.releaseWorkspace)
        await card.click()
        await waitCanvas()
        const overlap = await page.evaluate(() => {
          window.releaseWorkspace()
          return window.overlap
        })
        assert.equal(overlap, undefined, 'Editor resize must wait for the pending library resize')
        await page.waitForFunction(() => !window.releaseWorkspace && window.mode === 'editor')
        assert.equal(await page.getByLabel('Project name').inputValue(), 'Edited after stop')
        console.log('Rapid tray switch retained the native editor layout and project.')
      }
    }
    assert.deepEqual(writes, [])
    console.log(
      'Tray Stop and the record shortcut opened the editable recording, including a failed native move.',
    )
    await load('/app?new=video&instant', '.cr-launch')
    await page.getByText('Anyone with the link can view', { exact: true }).waitFor()
    await click('Record screen')
    await click('Stop')
    await page.waitForFunction(() => !!window.completeCopy)
    await waitCanvas()
    assert.equal(await dialog.count(), 0, 'Waiting for copy must not open a modal')
    assert(await button('Done').isEnabled(), 'The upload is already complete')
    await page.getByLabel('Project name').fill('Still editing')
    await page.evaluate(() => window.completeCopy())
    await page.getByText('Uploaded and copied the link').waitFor()
    assert.equal(await dialog.count(), 0)
    assert.equal(await page.locator('.sc-recording-link, .sc-recording-upload').count(), 0)
    assert(await page.getByLabel('Project name').evaluate(input => input === document.activeElement))
    assert.deepEqual(await page.evaluate(() => window.nativeCalls), [
      'start_recording:primary',
      'stop_recording',
      'persist_work',
      'upload:/mock/project.mp4',
      'copy_link:https://share.stillcut.invalid/s/mMBYNXpYQzoy_Wi8cQrcXg',
    ])
    assert.deepEqual(writes, [])
    console.log('A public link copied without leaving the editor or interrupting text input.')
    await load('/app?new=video&instant&slowLibrary', '.cr-launch')
    await page.getByText('Anyone with the link can view', { exact: true }).waitFor()
    await click('Record screen')
    await click('Stop')
    await page.waitForFunction(() => !!window.releaseLibrary)
    await waitCanvas()
    await click('Cancel upload')
    // The pending library request has no timeout in this fixture. Cancel
    // must release the job on its own and expose recovery immediately.
    const recovery = page.locator('.publish-dialog[open]')
    await recovery.getByText('Upload stopped. No media was sent.', { exact: true }).waitFor()
    await click('Keep in editor', recovery)
    await page.evaluate(() => window.releaseLibrary())
    await waitCanvas()
    await click('Done')
    await page.waitForFunction(() => window.nativeCalls.includes('work_remove'))
    assert.deepEqual(await page.evaluate(() => window.nativeCalls), [
      'start_recording:primary',
      'stop_recording',
      'held-library',
      'duplicate_work',
      'work_remove',
    ])
    assert.deepEqual(writes, [])
    console.log('Cancelled an offline library lookup and saved the original. Its late reply sent no media.')
  }
})
