/**
 * Isolated recorder tests. No user media is opened, only synthetic MediaStreams
 * and a local fake of the Tauri IPC boundary. Set STILLCUT_CAPTURE_PREVIEWS for
 * optional screenshot artifacts or STILLCUT_CAPTURE_BROWSER=webkit for Safari UI.
 * STILLCUT_SCREENSHOTS and STILLCUT_BROWSER are suite-wide fallbacks.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { chromium, firefox, webkit } from 'playwright'
import AxeBuilder from '@axe-core/playwright'
const runtime =
  process.env.STILLCUT_CAPTURE_BROWSER ||
  process.env.STILLCUT_BROWSER ||
  (existsSync('/Applications/Google Chrome.app') ? 'chrome' : 'chromium')
const previews = process.env.STILLCUT_CAPTURE_PREVIEWS || process.env.STILLCUT_SCREENSHOTS
const dir = await mkdtemp(join(tmpdir(), 'stillcut-recorder-'))
const root = fileURLToPath(new URL('../web', import.meta.url))
const fixture = '/@fs/' + fileURLToPath(new URL('./capture-scaffold.tsx', import.meta.url))
let vite, browser
async function serve() {
  const local = 'http://127.0.0.1:5135'
  try {
    const script = await fetch(local + '/src/capture/controller.ts', { signal: AbortSignal.timeout(1000) })
    if (script.ok && (await script.text()).includes('function useRecorder')) {
      const result = await fetch(local + fixture)
      if (result.ok && (await result.text()).includes('testCapture')) return local
    }
  } catch {
    /* No Stillcut development session is running. */
  }
  vite = await createServer({
    root,
    configFile: false,
    logLevel: 'error',
    appType: 'custom',
    server: {
      host: '127.0.0.1',
      port: 5236,
      hmr: false,
      watch: null,
      fs: { allow: [fileURLToPath(new URL('../', import.meta.url))] },
    },
    cacheDir: join(dir, 'vite'),
    optimizeDeps: {
      include: [
        'react',
        'react/jsx-runtime',
        'react-dom',
        'react-dom/client',
        'lucide-react',
        '@tauri-apps/api/core',
        '@base-ui/react/switch',
        '@base-ui/react/toggle',
        '@base-ui/react/toggle-group',
      ],
    },
  })
  await vite.listen()
  return vite.resolvedUrls.local[0].replace(/\/$/, '')
}
try {
  const base = await serve()
  browser =
    runtime === 'webkit' || runtime === 'firefox'
      ? await (runtime === 'firefox' ? firefox : webkit).launch()
      : await chromium.launch({
          channel: runtime === 'chrome' ? 'chrome' : undefined,
          args: ['--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader'],
        })
  const context = await browser.newContext()
  const page = await context.newPage()
  const errors = []
  await page.route('**/favicon.ico', route => route.fulfill({ status: 204 }))
  // Give each case its own stable document. Replacing a text/plain response
  // with document.write can leave a navigation pending on the first import.
  await page.route('**/capture-fixture?*', route =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta charset="utf-8"><body><div id="root"></div>',
    }),
  )
  page.setDefaultTimeout(7500)
  page.on('pageerror', e => {
    errors.push(e.message)
    console.error(e.message)
  })
  page.on('console', m => {
    if (['warning', 'error'].includes(m.type())) console.error(m.type(), m.text().slice(0, 200))
  })
  const btn = name => page.getByRole('button', { name, exact: true })
  const click = name => btn(name).click()
  const resolution = page.locator('select[aria-label="Resolution"]')
  const fps = page.locator('select[aria-label="Frame rate"]')
  const quality = page.locator('select[aria-label="Video quality"]')
  const status = () =>
    page.evaluate(() => ({
      busy: window.testCapture.busy(),
      live: window.testCapture.live(),
      results: window.testCapture.result.length,
    }))
  const capture = async name => {
    if (!previews) return
    await mkdir(previews, { recursive: true })
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: join(previews, name + '.png'), animations: 'disabled' })
  }
  async function load(query = '', width = 1280, height = 720) {
    await page.setViewportSize({ width, height })
    await page.goto(base + '/capture-fixture?' + query)
    if (query.includes('holdCaps'))
      await page.evaluate(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }))
    if (!vite)
      await page.evaluate(async () => {
        const { default: refresh } = await import('/@react-refresh')
        refresh.injectIntoGlobalHook(window)
        window.$RefreshReg$ = () => {}
        window.$RefreshSig$ = () => type => type
        window.__vite_plugin_react_preamble_installed__ = true
      })
    await page.evaluate(fixture => import(fixture), fixture)
    await page.locator('.cr-launch').waitFor()
    await page.locator('.cr-preview-image').evaluateAll(els => Promise.all(els.map(el => el.decode())))
    assert.deepEqual(await status(), { busy: false, live: 0, results: 0 })
    const overflow = await page.locator('.cr-launch').evaluate(el => el.scrollWidth - el.clientWidth)
    assert.equal(overflow, 0, 'launcher horizontal overflow')
  }
  async function drag(x1, y1, x2, y2) {
    await page.mouse.move(x1, y1)
    await page.mouse.down()
    await page.mouse.move(x2, y2, { steps: 5 })
    await page.mouse.up()
  }
  async function selection() {
    await page.locator('.sc-region-hint').waitFor()
    await drag(320, 180, 960, 540)
    await page
      .locator('.sc-region-size')
      .getByText('640 × 360')
      .or(page.getByText('640 × 360', { exact: true }))
      .first()
      .waitFor()
  }
  async function waitCount(n) {
    await page.waitForFunction(count => window.testCapture.result.length === count, n)
    assert.deepEqual(await status(), { busy: false, live: 0, results: n })
  }

  await load('desktop&ffmpeg&wayland&video', 420, 536)
  await page.locator('.cr-primary', { hasText: 'Choose a display' }).waitFor()
  await page.getByText('Reopen Stillcut to pause or stop recording.').waitFor()
  assert.equal(await page.locator('.cr-primary').getAttribute('aria-describedby'), 'recording-controls-hint')
  assert.equal(await btn('Window').isDisabled(), true)
  await page.locator('.cr-primary').click()
  await page.getByText(/single window on Wayland/).waitFor()
  assert.equal(await btn('Windows').count(), 0)
  assert.equal(await page.locator('.cr-source-list button[aria-pressed="true"]').count(), 0)
  assert.equal(
    await page.evaluate(
      () => window.testCapture.calls.find(c => c.cmd === 'capture_sources').args.includeWindows,
    ),
    false,
  )
  await page.getByText('External', { exact: true }).click()
  await btn('Show preview').waitFor()
  await click(/^Recording options/)
  await click('Done')
  await btn('Show preview').waitFor()
  const callsFor = name => page.evaluate(name => window.testCapture.calls.filter(c => c.cmd === name), name)
  for (const name of ['capture_preview', 'start_recording', 'encoder_check'])
    assert.equal((await callsFor(name)).length, 0)
  await click('Show preview')
  await btn('Refresh preview').waitFor()
  assert.deepEqual(
    (await callsFor('capture_preview')).map(c => c.args.id),
    ['display:4'],
  )
  await click('Screenshot')
  await click('Window')
  assert.equal(await page.locator('#recording-controls-hint').count(), 0)
  await page.getByText('Photos').waitFor()
  assert.equal((await callsFor('capture_sources')).at(-1).args.includeWindows, true)
  console.log('Wayland display choice, window stills and explicit preview verified.')

  // The actual macOS picker owns consent. Hold its bridge reply so a UI
  // countdown, an early tray event or a failed start cannot fake success.
  await load('desktop&video&holdCaps&customKeys', 420, 536)
  await page.evaluate(() => {
    const api = window.__TAURI_INTERNALS__
    const original = api.invoke
    api.invoke = async (cmd, args) => {
      const value = await original(cmd, args)
      if (cmd === 'start_recording') {
        await new Promise((resolve, reject) => {
          window.respondToPicker = error => {
            delete window.respondToPicker
            if (error) reject(error)
            else resolve()
          }
        })
      }
      return value
    }
  })
  const pendingStart = () => page.waitForFunction(() => !!window.respondToPicker)
  const respond = error => page.evaluate(message => window.respondToPicker(message), error)
  const cue = seconds => page.evaluate(value => window.testCapture.countdown(value), seconds)
  const tray = action => page.evaluate(action => window.testCapture.hotkey(action), action)
  await click('Record screen')
  await page.evaluate(() => window.releaseCaps())
  await pendingStart()
  await page.waitForTimeout(600)
  assert.equal(await page.getByText(/macOS picker/).count(), 0, 'A slow direct start is not a picker')
  assert.deepEqual(
    (await callsFor('start_recording')).map(c => c.args.id),
    ['primary'],
  )
  for (const command of ['request_permission', 'capture_sources', 'capture_preview', 'screenshot'])
    assert.equal((await callsFor(command)).length, 0)
  await cue(2)
  await page.getByText('Recording starts in', { exact: true }).waitFor()
  await page.getByText('Stop recording', { exact: true }).waitFor()
  await page.getByText('⇧⌘9', { exact: true }).waitFor()
  await capture('native-per-capture-countdown')
  await cue(1)
  await page.getByText('1', { exact: true }).waitFor()
  await cue(0)
  await page.getByText('Recording starts in', { exact: true }).waitFor({ state: 'hidden' })
  assert.equal(await btn('Stop').count(), 0, 'A countdown alone never indicates recording has started')
  await respond()
  await btn('Stop').waitFor()
  await tray('pause')
  await btn('Resume').waitFor()
  await tray('pause')
  await btn('Pause').waitFor()
  await click('Stop')
  await waitCount(1)
  assert.deepEqual(
    (await callsFor('pause_recording')).map(c => c.args.paused),
    [true, false],
  )
  assert.deepEqual(
    await page.evaluate(() => {
      const first = window.testCapture.result[0]
      return [first.source, first.sourceKind, first.duration]
    }),
    ['/cache/record.mp4', 'display', 1.75],
  )

  // The chosen timer runs once, after macOS accepts a source. The picker
  // must open immediately, even when the longest delay is configured.
  await click(/^Recording options/)
  await page.getByLabel('Start delay').selectOption('10')
  await click('Done')
  await tray('record')
  await pendingStart()
  assert.equal((await callsFor('start_recording')).at(-1).args.delay, 10)
  await cue(10)
  await page.getByText('10', { exact: true }).waitFor()
  await cue(2)
  await page.getByText('Recording starts in', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByText('Cancelling…', { exact: true }).waitFor()
  assert.equal((await callsFor('cancel_recording_start')).length, 1)
  await respond('Capture cancelled')
  await btn('Record screen').waitFor()
  await page.getByLabel('Recording delay').selectOption('0')
  assert.equal(await page.getByRole('alert').count(), 0)
  await waitCount(1)
  await click('Window')
  await click(/^Use macOS picker once/)
  await pendingStart()
  assert.equal((await callsFor('start_recording')).at(-1).args.id, 'picker:window')
  await respond('The macOS picker couldn’t open. Close any other screen picker and try again.')
  await click('Choose another source')
  await click(/^Use macOS picker once/)
  await pendingStart()
  assert.equal((await callsFor('start_recording')).at(-1).args.id, 'picker:window')
  await respond()
  await btn('Stop').waitFor()
  await tray('stop')
  await waitCount(2)
  assert.equal(await page.evaluate(() => window.testCapture.result[1].sourceKind), 'window')

  // The one-use frame and scoped display access must survive until the
  // area is handed to the native writer, even on a late cancellation.
  await click('Area')
  await click('Main display, choose display')
  await click(/^Use macOS picker once/)
  await click('Select all')
  await click('Record area')
  await pendingStart()
  assert.deepEqual(
    (await callsFor('screenshot')).map(c => c.args),
    [{ id: 'picker:display', overlay: true, recording: true }],
  )
  const areaStart = (await callsFor('start_recording')).at(-1).args
  assert.equal(areaStart.id, 'picker:display')
  assert.deepEqual(areaStart.region, { x: 0, y: 0, width: 1, height: 1 })
  assert.equal((await callsFor('work_remove')).length, 0)
  await cue(1)
  await page.getByText('Recording starts in', { exact: true }).waitFor()
  await click('Cancel')
  await respond()
  await btn('Record area').waitFor()
  await waitCount(2)
  assert.equal((await callsFor('discard_recording')).length, 1)
  assert.equal((await callsFor('work_remove')).length, 1)
  await click('Display')
  await click('Enable microphone')
  await click('Record screen')
  await pendingStart()
  assert.equal((await callsFor('start_recording')).at(-1).args.id, 'primary', 'Picker outlived its recording')
  await respond('Allow Stillcut in Privacy & Security → Microphone or turn off the microphone.')
  await click('Microphone settings')
  assert.deepEqual(
    (await callsFor('open_permission_settings')).map(c => c.args.kind),
    ['microphone'],
  )
  assert.equal((await callsFor('request_permission')).length, 0)
  console.log(
    'Mac recording, scoped countdown, cancellation, pause controls, direct picker retry and area grant passed.',
  )

  await load('desktop', 420, 536)
  await capture('native-image')
  await click('Record')
  await capture('native-video')
  await page.getByRole('switch', { name: 'Zoom on click' }).click()
  await page.getByRole('button', { name: /^Zoom on click/ }).click()
  const scene = page.locator('.cr-fx-demo canvas')
  await btn('Preview recording effects').waitFor()
  await page.waitForFunction(() => document.querySelector('.cr-fx-demo canvas')?.width > 300)
  await page.getByRole('slider', { name: 'Zoom amount' }).fill('2.25')
  await page.getByRole('slider', { name: 'Motion blur' }).fill('35')
  await capture('record-motion')
  const startView = await scene.evaluate(c => c.toDataURL())
  await click('Preview recording effects')
  await page.waitForFunction(
    image => document.querySelector('.cr-fx-demo canvas').toDataURL() !== image,
    startView,
  )
  await click('Stop preview')
  await btn('Preview recording effects').waitFor()
  await click('Cursor')
  await page.getByRole('switch', { name: 'Editable cursor' }).click()
  await click('Breeze')
  await page.getByRole('switch', { name: 'Highlight clicks' }).click()
  assert(
    await page
      .locator('.cr-fx-demo')
      .evaluate(
        el =>
          el.getBoundingClientRect().top >=
          document.querySelector('.cr-fx-tabs').getBoundingClientRect().bottom,
      ),
  )
  await capture('record-cursor')
  await click('Audio')
  await page.getByRole('slider', { name: 'Output volume' }).fill('70')
  await capture('record-audio')
  await click('Done')
  await page.getByRole('switch', { name: 'Zoom on click' }).click()
  await click('Enable microphone')
  await click(/^Recording options/)
  assert.equal(await fps.inputValue(), '0')
  assert.match(await fps.locator('option:checked').textContent(), /120 fps/)
  assert.equal(await quality.count(), 0, 'ScreenCaptureKit controls its own recording bitrate')
  await resolution.selectOption('2160')
  assert.match(await fps.locator('option:checked').textContent(), /60 fps/)
  assert.equal(await fps.locator('option[value="120"]').count(), 0)
  await resolution.selectOption('1080')
  await page.getByRole('switch', { name: 'Zoom on click' }).click()
  await page.getByLabel('Microphone input').selectOption('my-mic')
  await capture('native-options')
  await click('Done')
  await click('Window')
  await btn(/^Use macOS picker once/).waitFor()
  await page.getByText('Photos').waitFor()
  assert.equal((await callsFor('capture_sources'))[0].args.includeWindows, true)
  await page.getByLabel('Find a window').fill('No such window')
  await page.getByText('No matching windows.').waitFor()
  await page.keyboard.press('Escape')
  await page.getByText('Photos').waitFor()
  await click('Back to capture')
  assert.equal(
    await btn('Display').getAttribute('aria-pressed'),
    'true',
    'Back must keep the previous source',
  )
  await click('Window')
  await page.getByText('Photos').waitFor()
  await capture('native-choose')
  await page.getByText('Photos').click()
  await btn('Show preview').waitFor()
  assert.equal(
    (await callsFor('capture_preview')).length,
    0,
    'Selecting a window should not capture its contents',
  )
  await click('Show preview')
  await page.locator('.cr-has-preview').waitFor()
  await btn('Recording options, 1080p Up to 60 fps').waitFor()
  await click('Record window')
  await page.setViewportSize({ width: 286, height: 56 })
  await btn('Stop').waitFor()
  await capture('native-timer')
  await click('Pause')
  await click('Resume')
  await click('Stop')
  assert.deepEqual(
    await page.evaluate(() =>
      window.testCapture.calls.filter(c => c.cmd === 'pause_recording').map(c => c.args.paused),
    ),
    [true, false],
  )
  await waitCount(1)
  await btn('Show preview').waitFor()
  assert.equal(
    (await callsFor('capture_preview')).length,
    1,
    'Returning to the launcher must not take another preview',
  )
  const request = await page.evaluate(
    () => window.testCapture.calls.find(c => c.cmd === 'start_recording').args,
  )
  assert.equal(request.id, 'window:2')
  assert.equal(request.fps, 0, 'Native Auto must resolve against the selected source at start')
  assert.equal(request.microphoneId, 'my-mic')
  assert.equal(request.mic, true)
  assert.equal(request.trackCursor, false)
  assert.equal(request.trackClicks, false)
  const effects = await page.evaluate(() => window.testCapture.result[0].effects)
  assert.equal(effects.zoom, 2.25)
  assert.equal(effects.blur, 35)
  assert.equal(effects.pointer, 'breeze')
  assert.equal(effects.volume, 70)
  assert.equal(request.autoZoom, false, 'A moving app window must not record absolute click positions.')
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.evaluate(() => window.testCapture.hotkey('screenshot'))
  await selection()
  await click('Arrow')
  await drag(720, 440, 620, 340)
  await click('Hide permanently')
  await drag(390, 235, 700, 310)
  await click('Undo')
  await click('Redo')
  await click('Text')
  await page.mouse.click(390, 410)
  await page.getByLabel('Annotation').fill('Review')
  await page.keyboard.press('Enter')
  await capture('selection')
  await click('Copy image')
  await waitCount(2)
  const still = await page.evaluate(async () => {
    const result = window.testCapture.result[1]
    const img = await createImageBitmap(result.source)
    const canvas = document.createElement('canvas')
    canvas.width = img.width
    canvas.height = img.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    return {
      action: result.action,
      w: img.width,
      h: img.height,
      color: [...ctx.getImageData(165, 90, 1, 1).data],
    }
  })
  assert.deepEqual(still, { action: 'copy', w: 640, h: 360, color: [17, 19, 24, 255] })
  await click('Record')
  await click('Area')
  await click('Record area')
  await selection()
  await click('Record area')
  await btn('Stop').waitFor()
  await page.evaluate(() => window.testCapture.flag(true))
  await page.evaluate(() => window.testCapture.hotkey('stop'))
  await waitCount(3)
  assert.deepEqual(
    await page.evaluate(() => {
      const r = window.testCapture.result[2]
      return [r.action, r.interrupted]
    }),
    ['edit', 'The capture source stopped.'],
    'A partial capture needs review.',
  )
  await page.evaluate(() => window.testCapture.flag(false))
  assert.equal(
    await page.evaluate(
      () => window.testCapture.calls.filter(c => c.cmd === 'start_recording').at(-1).args.autoZoom,
    ),
    true,
  )
  assert.deepEqual(
    await page.evaluate(
      () => window.testCapture.calls.filter(c => c.cmd === 'start_recording').at(-1).args.region,
    ),
    { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
  )
  await page.setViewportSize({ width: 420, height: 536 })
  await click('Camera')
  await capture('native-camera')
  await click('Preview camera')
  await btn('Stop preview').waitFor()
  await click('Camera')
  assert.equal((await status()).live, 1, 'reselecting camera must preserve preview')
  await click('Record camera')
  await btn('Stop').waitFor()
  assert.equal(
    await page.evaluate(() => window.testCapture.cameras.find(c => !!c.video).video.frameRate.ideal),
    120,
  )
  await page.waitForTimeout(380)
  await click('Stop')
  await waitCount(4)
  assert.deepEqual(
    await page.evaluate(() =>
      window.testCapture.calls.filter(c => c.cmd === 'camera_activity').map(c => c.args.active),
    ),
    [true, false],
  )
  await click('Preview camera')
  await btn('Stop preview').waitFor()
  await page.evaluate(() => window.testCapture.hotkey('stop'))
  await btn('Preview camera').waitFor()
  assert.deepEqual(await status(), { busy: false, live: 0, results: 4 })
  assert.deepEqual(
    await page.evaluate(() =>
      window.testCapture.calls.filter(c => c.cmd === 'camera_activity').map(c => c.args.active),
    ),
    [true, false, true, false],
  )
  await click('Screenshot')
  await btn('Area').waitFor()
  assert.equal(await btn('Area').getAttribute('aria-pressed'), 'true')
  await click('Record')
  assert.equal(await btn('Camera').getAttribute('aria-pressed'), 'true')
  await click('Display')
  await click('Record screen')
  await btn('Stop').waitFor()
  await click('Pause')
  await btn('Resume').waitFor()
  await click('Discard recording')
  await click('Discard')
  await btn('Record screen').waitFor()
  await waitCount(4)
  assert.deepEqual(
    await page.evaluate(() =>
      window.testCapture.calls
        .filter(c => c.cmd.endsWith('_recording'))
        .slice(-2)
        .map(c => c.cmd),
    ),
    ['pause_recording', 'discard_recording'],
    'Discard must skip stitching.',
  )
  console.log(
    'Native contract, hotkeys, camera lease, selected source, redaction, undo, redo and clipboard intent verified.',
  )

  // Hold a synthetic PNG in the encoder. Repeated shortcuts, a second click
  // or Escape must not switch destinations or deliver the selection twice.
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.evaluate(() => window.testCapture.hotkey('screenshot'))
  await selection()
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      HTMLCanvasElement.prototype.toBlob = encode
      window.resumePng = () => encode.apply(this, args)
    }
  })
  await page.keyboard.press('Control+s')
  await page.waitForFunction(() => !!window.resumePng)
  assert.equal(await btn('Save image').getAttribute('aria-busy'), 'true')
  assert(await btn('Copy image').isDisabled())
  await page.keyboard.press('Control+c')
  await page.keyboard.press('Escape')
  await btn('Copy image').evaluate(el => el.click())
  await capture('selection-saving')
  await page.evaluate(() => window.resumePng())
  await waitCount(5)
  assert.equal(await page.evaluate(() => window.testCapture.result.at(-1).action), 'save')
  assert.equal(
    await page.evaluate(() => window.testCapture.calls.findLast(c => c.cmd === 'layout').args.mode),
    'launcher',
  )
  await page.evaluate(() => window.testCapture.hotkey('screenshot'))
  await selection()
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (callback) {
      HTMLCanvasElement.prototype.toBlob = encode
      callback(null)
    }
  })
  await page.keyboard.press('Control+c')
  await page.locator('.sc-region [role="alert"]').waitFor()
  assert(await btn('Copy image').isEnabled(), 'Encoder failure must preserve the selection for retry')
  await page.keyboard.press('e')
  await waitCount(6)
  assert.equal(await page.evaluate(() => window.testCapture.result.at(-1).action), 'edit')
  const handoff = await page.evaluate(() => {
    const calls = window.testCapture.calls
    return calls
      .slice(calls.findLastIndex(c => c.cmd === 'screenshot'))
      .filter(c => c.cmd === 'layout')
      .map(c => c.args.mode)
  })
  assert.deepEqual(handoff, ['editor'], 'Opening the editor must skip the intermediate launcher resize')

  // All "macOS" choices below use the local IPC stub and a generated PNG.
  // Still capture must start while video refresh-rate metadata is pending.
  await load('desktop&holdCaps')
  await page.waitForFunction(() => !!window.releaseCaps)
  await page.evaluate(() => window.testCapture.hotkey('screenshot'))
  await btn('Select all').waitFor()
  assert.equal((await callsFor('capture_caps')).length, 1)
  assert.deepEqual(
    (await callsFor('screenshot')).map(c => c.args),
    [{ id: 'primary', overlay: true, recording: false }],
  )
  await page.evaluate(() => window.releaseCaps())
  await click('Cancel')
  await btn('Select area').waitFor()
  assert.deepEqual(await status(), { busy: false, live: 0, results: 0 })

  // A stale grant should recover without a surprise system picker. Revisiting
  // Settings may re-check consent but must not take a frame or start a writer.
  for (const dark of [false, true]) {
    await load('desktop&auto' + (dark ? '&dark' : ''), 420, 536)
    await page.emulateMedia({ reducedMotion: dark ? 'reduce' : 'no-preference' })
    await page.evaluate(() => {
      const api = window.__TAURI_INTERNALS__
      const invoke = api.invoke
      window.granted = false
      api.invoke = async (command, args) => {
        const response = await invoke(command, args)
        if (command === 'permission_status')
          return { ...response, screen: window.granted ? 'granted' : 'unknown' }
        if (
          (!window.granted && command === 'screenshot') ||
          ((!window.granted || window.sourcesUnavailable) && command === 'capture_sources')
        )
          throw new Error('No shareable content available: The user declined TCCs for capture')
        return response
      }
    })
    await tray('screenshot')
    const recovery = page.getByRole('region', { name: 'Screen access' })
    await recovery.waitFor()
    assert.equal(await page.locator('.cr-access h2:focus').count(), 1)
    assert.equal(await page.getByRole('alert').count(), 0)
    assert.equal(
      await recovery.evaluate(el => el.scrollWidth <= el.clientWidth && el.offsetHeight <= innerHeight),
      true,
    )
    assert.equal((await callsFor('screenshot')).at(-1).args.id, 'primary')
    await capture(dark ? 'native-access-dark' : 'native-access')
    assert.equal(await btn('Quit & reopen').count(), 0)
    await click('Open System Settings')
    await click('Show this copy in Finder')
    await btn('Quit & reopen').waitFor()
    await capture(dark ? 'native-access-reopen-dark' : 'native-access-reopen')
    const audit = await new AxeBuilder({ page })
      .include('.cr-access')
      .withRules([
        'color-contrast',
        'aria-valid-attr-value',
        'button-name',
        'aria-allowed-attr',
        'aria-hidden-focus',
      ])
      .analyze()
    assert.deepEqual(
      audit.violations.map(v => [v.id, v.nodes.map(n => n.target)]),
      [],
    )
    assert.equal((await callsFor('reopen_for_access')).length, 0)
    await click('Quit & reopen')
    assert.equal((await callsFor('reopen_for_access')).length, 1)
    assert.deepEqual(
      (await callsFor('open_permission_settings')).map(c => c.args.kind),
      ['screen'],
    )
    assert.equal((await callsFor('reveal_running_app')).length, 1)
    await click('Check access again')
    await page.getByText(/Access is still unavailable/).waitFor()
    await page.setViewportSize({ width: 375, height: 536 })
    assert(await recovery.evaluate(el => el.scrollWidth <= el.clientWidth))
    await page.setViewportSize({ width: 650, height: 330 })
    assert(await recovery.evaluate(el => el.scrollWidth <= el.clientWidth))
    await page.setViewportSize({ width: 420, height: 536 })
    await page.evaluate(() => {
      window.granted = true
      window.dispatchEvent(new Event('focus'))
    })
    await btn('Back to Stillcut').waitFor()
    await btn('Open System Settings').waitFor()
    await btn('Quit & reopen').waitFor()
    // Let the compositor finish resizing before taking the optional snapshot.
    await page.evaluate(
      () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    assert.equal(await recovery.count(), 1)
    assert.equal(await recovery.locator('.cr-panel-head').count(), 1)
    await capture(dark ? 'native-access-retry-dark' : 'native-access-retry')
    assert(await recovery.evaluate(el => el.scrollWidth <= el.clientWidth && el.offsetHeight <= innerHeight))
    assert.equal((await callsFor('screenshot')).length, 1)
    for (const command of ['capture_preview', 'start_recording', 'capture_sources', 'request_permission'])
      assert.equal((await callsFor(command)).length, 0)
    await click('Back to Stillcut')
    await click('Select area')
    await btn('Select all').waitFor()
    assert.equal((await callsFor('screenshot')).at(-1).args.id, 'primary')
    await page.keyboard.press('Escape')
    await btn('Select area').waitFor()
    await page.evaluate(() => {
      window.granted = false
    })
    await click('Window')
    await recovery.waitFor()
    await page.evaluate(() => {
      window.granted = true
      window.sourcesUnavailable = true
    })
    await click('Check access again')
    await click('Show sources')
    await page.getByText('Sources still unavailable').waitFor()
    await capture(dark ? 'native-access-source-dark' : 'native-access-source')
    assert(await recovery.evaluate(el => el.scrollWidth <= el.clientWidth && el.offsetHeight <= innerHeight))
    assert.equal((await callsFor('capture_sources')).length, 2)
    await btn('Open System Settings').waitFor()
    await btn('Show this copy in Finder').waitFor()
    await btn('Quit & reopen').waitFor()
    await page.evaluate(() => {
      window.sourcesUnavailable = false
    })
    await click('Show sources')
    await page.getByText('Photos').click()
    await btn('Show preview').waitFor()
    assert.equal((await callsFor('screenshot')).length, 2)
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await load('desktop&video&publishing', 420, 536)
  await page.evaluate(() => {
    const api = window.__TAURI_INTERNALS__
    const invoke = api.invoke
    api.invoke = async (command, args) => {
      const response = await invoke(command, args)
      if (command === 'start_recording' || command === 'replay_start')
        throw new Error('Screen access is unavailable for this copy of Stillcut.')
      return response
    }
  })
  await click('Record screen')
  await click('Open System Settings')
  assert.equal(await btn('Quit & reopen').count(), 0, 'Never offer restart during upload')
  await page.keyboard.press('Escape')
  await click('Replay')
  await click('Turn on replay')
  await btn('Open System Settings').waitFor()
  assert.equal(await btn(/^Use macOS picker once/).count(), 0, 'No one-shot share in replay mode')
  assert.equal((await callsFor('start_recording')).at(-1).args.id, 'primary')
  assert.equal((await callsFor('replay_start')).at(-1).args.id, 'primary')
  await click('Back to capture')
  await btn('Turn on replay').waitFor()
  console.log('Mac stale permission recovery, explicit settings, Finder and passive focus checks passed.')

  // Reject a stale broad grant, then exercise the one-click scoped retry.
  await load('desktop')
  await click('Main display, choose display')
  await page.getByText('Built-in Retina Display').click()
  assert.equal((await callsFor('capture_sources'))[0].args.includeWindows, false)
  await btn('Show preview').waitFor()
  await page.evaluate(() => {
    const api = window.__TAURI_INTERNALS__
    const invoke = api.invoke
    const encode = HTMLCanvasElement.prototype.toBlob
    window.pngExports = 0
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      window.pngExports++
      return encode.apply(this, args)
    }
    let shots = 0
    api.invoke = async (cmd, args) => {
      const response = await invoke(cmd, args)
      if (cmd === 'screenshot') {
        shots++
        if (shots === 1) throw new Error('Screen access is unavailable for this copy of Stillcut.')
        if (shots === 3) throw new Error('Capture cancelled')
        if (shots === 4) await new Promise(resolve => (window.resumeStill = resolve))
      }
      if (cmd === 'layout' && shots === 4) await new Promise(resolve => (window.resumeLayout = resolve))
      return response
    }
  })
  await click('Select area')
  await btn('Open System Settings').waitFor()
  assert.equal((await callsFor('screenshot')).length, 1)
  await click(/^Use macOS picker once/)
  await btn('Select all').waitFor()
  await page.waitForFunction(() => document.querySelector('.sc-region-stage img')?.naturalWidth > 0)
  assert.deepEqual(
    (await callsFor('frame_ready')).map(c => c.args),
    [{ path: '/cache/frozen.png' }],
    'Only reveal the successfully loaded frame',
  )
  assert.deepEqual(
    (await callsFor('screenshot')).map(c => c.args),
    [
      { id: 'display:1', overlay: true, recording: false },
      { id: 'picker:display', overlay: true, recording: false },
    ],
  )
  await click('Select all')
  await click('Copy image')
  await waitCount(1)
  assert.deepEqual(
    await page.evaluate(() => {
      const r = window.testCapture.result[0]
      return [r.source, r.sourceKind, r.action, window.pngExports]
    }),
    ['/cache/frozen.png', 'area', 'copy', 0],
    'Select all should transfer a pristine work file without re-encoding',
  )
  assert.equal((await callsFor('work_remove')).length, 0)

  await click('Select area')
  await btn('Select area').waitFor()
  assert.equal(await page.getByRole('alert').count(), 0, 'Dismissing the OS picker should return quietly')
  await click('Select area')
  await page.waitForFunction(() => !!window.resumeStill)
  await click('Cancel')
  await page.getByText('Cancelling…', { exact: true }).waitFor()
  await page.evaluate(() => window.testCapture.hotkey('screenshot'))
  await page.evaluate(() => window.resumeStill())
  await page.waitForFunction(() => !!window.resumeLayout)
  assert.equal((await status()).busy, true, 'An unfinished layout reset must not race a new capture')
  await page.evaluate(() => window.testCapture.hotkey('screenshot'))
  await page.evaluate(() => window.resumeLayout())
  await btn('Select area').waitFor()
  await waitCount(1)
  assert.deepEqual(
    (await callsFor('screenshot')).map(c => c.args.id),
    ['display:1', 'picker:display', 'display:1', 'display:1'],
  )
  assert.equal((await callsFor('frame_ready')).length, 1, 'No flash after a cancelled capture')
  assert.equal((await callsFor('work_remove')).length, 1)
  for (const command of ['request_permission', 'capture_preview', 'open_permission_settings'])
    assert.equal((await callsFor(command)).length, 0, 'Unexpected macOS action ' + command)

  await click('Select area')
  await click('Select all')
  await click('Hide permanently')
  await drag(390, 235, 700, 310)
  await click('Save image')
  await waitCount(2)
  assert.deepEqual(
    await page.evaluate(async () => {
      const result = window.testCapture.result[1]
      const bitmap = await createImageBitmap(result.source)
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(bitmap, 450, 260, 1, 1, 0, 0, 1, 1)
      bitmap.close()
      return [result.action, window.pngExports, ...ctx.getImageData(0, 0, 1, 1).data]
    }),
    ['save', 1, 17, 19, 24, 255],
    'A marked full display must be rendered with the redaction',
  )
  assert.equal((await callsFor('work_remove')).length, 2)
  console.log(
    'Scoped retry, picker cancellation, delayed layout, native PNG transfer and mandatory redaction passed.',
  )

  await click('Replay')
  await click('Turn on replay')
  await page.waitForFunction(() => window.testCapture.calls.some(c => c.cmd === 'replay_start'))
  assert.equal(
    (await callsFor('replay_start')).at(-1).args.id,
    'display:1',
    'A scoped grant leaked into replay',
  )
  // Restore coordinates, never the contents of the old display. Quick
  // copying is opt-in and Shift must always leave time to add redactions.
  await load('desktop')
  await click('Screenshot options')
  await page.getByRole('switch', { name: 'Copy on release' }).click()
  await click('Done')
  await click('Select area')
  await page.locator('.sc-region-hint').waitFor()
  await page.mouse.move(350, 227)
  await page.locator('.sc-loupe:not([hidden])').waitFor()
  assert.equal(await page.locator('.sc-loupe span').textContent(), '350 · 227')
  await capture('magnifier')
  await page.keyboard.press('m')
  await page.locator('.sc-loupe').waitFor({ state: 'detached' })
  await page.keyboard.press('m')
  await page.mouse.move(230, 110)
  await page.mouse.down()
  await page.mouse.move(870, 470, { steps: 5 })
  await page.keyboard.down('Space')
  await page.mouse.move(960, 540, { steps: 3 })
  await page.mouse.up()
  await page.keyboard.up('Space')
  await waitCount(1)
  assert.deepEqual(
    await page.evaluate(async () => {
      const r = window.testCapture.result[0]
      const image = await createImageBitmap(r.source)
      return [r.action, image.width, image.height]
    }),
    ['copy', 640, 360],
  )
  await click('Select area')
  await btn('Restore last area').waitFor()
  await page.keyboard.press('l')
  await page.locator('.sc-region-select').waitFor()
  const restored = await page.locator('.sc-region-select').boundingBox()
  assert.ok(
    Math.abs(restored.x - 320) <= 1 && Math.abs(restored.y - 180) <= 1,
    'Space-drag preserves size and shifts both corners',
  )
  await page.keyboard.press('Escape')
  await click('Select area')
  await page.locator('.sc-region-hint').waitFor()
  await page.keyboard.down('Shift')
  await drag(90, 132, 410, 266)
  await page.keyboard.up('Shift')
  await btn('Hide permanently').waitFor()
  assert.equal((await status()).results, 1)
  await click('Edit')
  await waitCount(2)
  assert.equal(await page.evaluate(() => window.testCapture.result[1].action), 'edit')
  await click('Screenshot options')
  await page.getByRole('switch', { name: 'Copy on release' }).click()
  await click('Done')

  await load()
  await capture('web-compact')
  await page.evaluate(() => window.testCapture.flag(true))
  await click('Select area')
  await page.getByRole('alert').waitFor()
  await click('Dismiss')
  await page.evaluate(() => window.testCapture.flag(false))
  await click('Preview screen')
  await btn('Stop preview').waitFor()
  assert.equal((await status()).live, 1)
  await click('Select area')
  await selection()
  assert.equal((await status()).live, 0)
  await page.keyboard.press('Alt+Shift+ArrowLeft')
  await page.getByText('630 × 360', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.cr-launch').waitFor()
  assert.deepEqual(await status(), { busy: false, live: 0, results: 0 })
  await page.getByRole('switch', { name: 'Auto-upload' }).click()
  await click('Select area')
  await selection()
  await click('Share')
  await waitCount(1)
  assert.equal(
    await page.evaluate(() => window.testCapture.result[0].action),
    undefined,
    'Automatic sharing must still check the original upload consent after encoding',
  )
  assert.deepEqual(
    await page.evaluate(async () => {
      const img = await createImageBitmap(window.testCapture.result[0].source)
      return [img.width, img.height]
    }),
    [640, 360],
  )

  await click('Record')
  await click('Enable microphone')
  await page.evaluate(() => window.testCapture.deferMic())
  await click('Record screen')
  await page.waitForFunction(() => window.testCapture.pendingMic())
  assert.equal((await status()).live, 1)
  await click('Cancel')
  await page.locator('.cr-launch').waitFor()
  assert.deepEqual(await status(), { busy: false, live: 0, results: 1 })
  await page.evaluate(() => window.testCapture.resumeMic())
  await page.waitForFunction(() => !window.testCapture.pendingMic() && window.testCapture.live() === 0)
  assert.deepEqual(
    await status(),
    { busy: false, live: 0, results: 1 },
    'granting access after cancellation must not record or upload',
  )
  await click('Area')
  await click('Enable system audio')
  await click('Record area')
  await selection()
  await click('Record area')
  await btn('Stop').waitFor()
  await page.waitForTimeout(740)
  await click('Pause')
  await page.waitForTimeout(340)
  await click('Resume')
  await page.waitForTimeout(760)
  await click('Stop')
  await waitCount(2)
  const movie = await page.evaluate(async () => {
    const { source, duration } = window.testCapture.result[1]
    const data = await new Promise(r => {
      const f = new FileReader()
      f.onload = () => r(f.result)
      f.readAsDataURL(source)
    })
    return { data, duration }
  })
  assert(movie.duration > 1.3 && movie.duration < 3, 'recorded duration')
  const file = join(dir, 'capture')
  await writeFile(file, Buffer.from(movie.data.split(',').at(-1), 'base64'))
  const media = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file]))
  const video = media.streams.find(s => s.codec_type === 'video')
  assert.deepEqual([video.width, video.height], [640, 360])
  assert.equal(media.streams.filter(s => s.codec_type === 'audio').length, 1)
  const sample = execFileSync('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-threads',
    '1',
    '-filter_threads',
    '1',
    '-i',
    file,
    '-frames:v',
    '1',
    '-vf',
    'crop=30:30:0:0,scale=1:1,format=rgb24',
    '-f',
    'rawvideo',
    '-',
  ])
  assert(sample[1] > 180 && sample[0] < 50, 'region leaked the red outer frame ' + [...sample])
  console.log(
    'Browser capture, optional preview, cancellation, pause/resume, mixed audio and cropped output verified.',
  )
  await load('mobile&video', 375, 718)
  await capture('mobile')
  await click('Import screen recording')
  assert.equal(await page.evaluate(() => window.testCapture.calls[0].cmd), 'import')
  await click('Preview camera')
  await btn('Stop preview').waitFor()
  await click('Record camera')
  await click('Discard recording')
  await click('Discard')
  await page.locator('.cr-launch').waitFor()
  assert.deepEqual(await status(), { busy: false, live: 0, results: 0 })
  await load('video&dark', 375, 640)
  await capture('dark')
  await click('Add camera overlay')
  await click('Record screen')
  await btn('Stop').waitFor()
  await page.waitForTimeout(450)
  await capture('bubble-live')
  await click('Stop')
  await waitCount(1)
  assert.deepEqual(await page.evaluate(() => window.testCapture.screens[0].video.frameRate), {
    ideal: 120,
    max: 120,
  })

  await load('video')
  const budgets = []
  for (const mode of ['high', 'balanced', 'compact']) {
    await click(/^Recording options/)
    if (!budgets.length) {
      assert.equal(await quality.inputValue(), 'high')
      await fps.selectOption('120')
    }
    await quality.selectOption(mode)
    if (mode === 'compact') await capture('web-compact-options')
    await click('Done')
    await click('Record screen')
    await btn('Stop').waitFor()
    await page.waitForTimeout(380)
    await click('Stop')
    await waitCount(budgets.length + 1)
    budgets.push(await page.evaluate(() => window.testCapture.encoders.at(-1).videoBitsPerSecond))
    assert.deepEqual(await page.evaluate(() => window.testCapture.screens.at(-1).video.frameRate), {
      ideal: 120,
      max: 120,
    })
  }
  assert(
    budgets[0] > budgets[1] && budgets[1] > budgets[2] && budgets[2] > 0,
    'Each compression tier must lower the requested bitrate',
  )
  await load('video')
  await click(/^Recording options/)
  assert.equal(await fps.inputValue(), '120')
  assert.equal(await quality.inputValue(), 'compact')

  await load('desktop&ffmpeg&video', 420, 536)
  await click(/^Recording options/)
  assert.equal(await fps.inputValue(), '120', 'Keep the saved rate while using a slower capture backend')
  await page.getByText('Limited to 60 fps for this setup.').waitFor()
  await fps.selectOption('24')
  await resolution.selectOption('720')
  await quality.selectOption('compact')
  await capture('native-compact-options')
  await click('Done')
  await btn('Recording options, 720p 24 fps').waitFor()
  await click('Record screen')
  await btn('Stop').waitFor()
  await click('Stop')
  await waitCount(1)
  assert.deepEqual(
    await page.evaluate(() => {
      const { fps, height, quality } = window.testCapture.calls.find(c => c.cmd === 'start_recording').args
      return { fps, height, quality }
    }),
    { fps: 24, height: 720, quality: 'compact' },
  )
  console.log(
    'Auto, 120 fps requests, display and 4K limits, saved manual rates and compression tiers verified.',
  )
  await load('desktop&ffmpeg&video&overlay&auto', 420, 536)
  await btn('Add camera overlay').waitFor()
  await click(/^Recording options/)
  assert.equal(
    await page.evaluate(() => window.testCapture.calls.some(c => c.cmd === 'capture_cameras')),
    false,
  )
  await fps.selectOption('119')
  await click('Done')
  const chooseOverlay = async () => {
    await click('Add camera overlay')
    const picker = page.getByLabel('Camera input', { exact: true })
    await picker.waitFor()
    assert.equal(await picker.inputValue(), '')
    assert.equal(await btn('Done').isDisabled(), true)
    await page.getByText('Limited to 60 fps for this setup.').waitFor()
    await picker.selectOption({ label: 'Synthetic webcam' })
    await click('Done')
    await btn('Record screen + camera').waitFor()
  }
  await chooseOverlay()
  await click('Record screen + camera')
  await click('Pause')
  await click('Resume')
  await page.evaluate(() => window.testCapture.flag(true))
  await click('Stop')
  await waitCount(1)
  const lastStart = () =>
    page.evaluate(() => window.testCapture.calls.filter(c => c.cmd === 'start_recording').at(-1).args)
  assert.equal((await lastStart()).overlayCameraId, 'camera:0000000000000001')
  assert.equal((await lastStart()).mic, false)
  assert.equal(
    await page.evaluate(() => window.testCapture.result[0].action),
    'edit',
    'Interrupted takes require review',
  )
  await btn('Record screen').waitFor()
  await page.evaluate(() => window.testCapture.flag(false))
  await chooseOverlay()
  await page.evaluate(() => window.testCapture.hotkey('record'))
  await btn('Stop').waitFor()
  assert.equal((await lastStart()).overlayCameraId, null, 'Global shortcuts must never arm the camera')
  await click('Stop')
  await waitCount(2)
  assert.equal(
    await page.evaluate(() => window.testCapture.cameras.length),
    0,
    'No web camera stream is opened',
  )
  console.log(
    'Native overlay requires a device per take, caps the rate, clears after stop and ignores shortcut starts.',
  )
  assert.equal(errors.length, 0, errors.join('; '))
  console.log(
    'Camera-only, import fallback, face bubble, discard, dark theme and source cleanup verified on ' +
      runtime +
      '.',
  )
} finally {
  await browser?.close()
  await vite?.close()
  await rm(dir, { recursive: true, force: true })
}
