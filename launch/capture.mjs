// One private browser context, the production build, a fresh loopback server and
// one eight-second, synthetic file. No permission prompts, live devices or
// network services. Preserve element bounds so a release UI change also moves
// the camera, click targets and video inserts in the film.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { root, plates, sourceFile, work, rect } from './stage.mjs'
import { visit } from './source.mjs'

process.chdir(root)
delete process.env.STILLCUT_SCREENSHOTS
const { session } = await import('../tests/page.mjs')
assert(existsSync(sourceFile), 'Run node launch/source.mjs first.')
const playback = join(work, 'playback.mp4')
const states = Object.create(null)
const manifest = join(work, 'plates.json')
const file = name => join(plates, name + '.png')
const viewport = { width: 1440, height: 900 }
mkdirSync(plates, { recursive: true })
const joined = (...items) => {
  const x = Math.floor(Math.min(...items.map(r => r.x)))
  const y = Math.floor(Math.min(...items.map(r => r.y)))
  return {
    x,
    y,
    width: Math.ceil(Math.max(...items.map(r => r.x + r.width))) - x,
    height: Math.ceil(Math.max(...items.map(r => r.y + r.height))) - y,
  }
}
const bounds = async item => {
  if (Array.isArray(item)) return joined(...(await Promise.all(item.map(bounds))))
  await item.waitFor({ state: 'visible' })
  const result = await item.boundingBox()
  assert(result?.width > 0 && result.height > 0, 'Missing plate geometry')
  return result
}
let privateId = ''
await session(async ({ page, context, s, load, click, button, waitCanvas, runtime }) => {
  assert(['chrome', 'chromium'].includes(runtime), 'Capture needs a Chromium browser.')
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    return url.origin === s.origin || !/^https?:/.test(url.protocol) ? route.continue() : route.abort()
  })
  await context.addInitScript(() => {
    for (const key of ['getDisplayMedia', 'getUserMedia'])
      if (navigator.mediaDevices && key in navigator.mediaDevices)
        Object.defineProperty(navigator.mediaDevices, key, {
          value: () => Promise.reject(new Error('Devices disabled for film')),
        })
    if (navigator.mediaDevices)
      Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', { value: async () => [] })
  })
  const cdp = await context.newCDPSession(page)
  await cdp.send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 2, mobile: false })
  const element = sel => page.locator(sel).first()
  async function rest(ms = 120) {
    await page.mouse.move(2, 2)
    await page.evaluate(async () => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      await document.fonts.ready
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r())))
    })
    await page.waitForTimeout(ms)
  }
  async function snap(name, part, items = {}, scale = 1) {
    await rest()
    const canvasOnly = ['clay', 'plain', 'mist'].includes(name)
    if (canvasOnly || items.canvas) {
      // Changing CDP's scale for a tightly cropped control can trigger the
      // editor’s ResizeObserver. A valid box can still contain no pixels.
      await page.waitForFunction(() => {
        const c = document.querySelector('canvas[aria-label="Project preview"]')
        return (
          c?.width >= 640 &&
          c?.height >= 360 &&
          c.getContext('2d')?.getImageData(c.width / 2, c.height / 2, 1, 1).data[3] === 255
        )
      })
    }
    const area = part ? joined(await bounds(part)) : { ...viewport, x: 0, y: 0 }
    assert(
      area.x >= 0 &&
        area.y >= 0 &&
        area.x + area.width <= viewport.width &&
        area.y + area.height <= viewport.height,
      'Plate outside viewport: ' + name + ' ' + JSON.stringify(area),
    )
    const boxes = {}
    for (const [label, item] of Object.entries(items)) {
      const { x, y, width, height } = await bounds(item)
      boxes[label] = rect(x - area.x, y - area.y, width, height)
    }
    // Fail closed on the visible pixels' DOM text, including overlaid dialogs,
    // input values and transient toasts. Do not copy URLs or this scan to disk.
    const safe = await page.evaluate(
      ({ area, id }) => {
        const hit = r =>
          r.left < area.x + area.width &&
          r.right > area.x &&
          r.top < area.y + area.height &&
          r.bottom > area.y &&
          r.width > 0 &&
          r.height > 0
        const unsafe = value =>
          /localhost|\b(?:\d{1,3}\.){3}\d{1,3}\b|\/(?:Users|private|var|tmp|home)\/|fakepath|\[::1\]|@[^ ]+\.[a-z]+/i.test(
            value,
          ) ||
          (id && value.includes(id))
        const list = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        const range = document.createRange()
        while (list.nextNode()) {
          if (!unsafe(list.currentNode.nodeValue || '')) continue
          range.selectNodeContents(list.currentNode)
          if (hit(range.getBoundingClientRect())) return false
        }
        return ![...document.querySelectorAll('input,textarea')].some(
          e => hit(e.getBoundingClientRect()) && unsafe(e.value),
        )
      },
      { area, id: privateId },
    )
    assert(safe, 'Withheld private on-screen content in ' + name)
    const result = canvasOnly
      ? { data: await part.evaluate(c => c.toDataURL('image/png').split(',')[1]) }
      : await cdp.send('Page.captureScreenshot', {
          format: 'png',
          clip: { ...area, scale },
          captureBeyondViewport: scale !== 1,
          fromSurface: true,
        })
    writeFileSync(file(name), Buffer.from(result.data, 'base64'))
    states[name] = { w: area.width, h: area.height, boxes }
    writeFileSync(manifest, JSON.stringify(states, null, 2))
    console.log('Captured', name, area.width, area.height)
  }

  await load('/app?new=image', '.cr-launch')
  const launcher = element('.cr-launch')
  const capture = {
    brand: launcher.locator('.cr-brand'),
    symbol: launcher.locator('.cr-brand img'),
    segment: launcher.locator('.cr-segment'),
    mode: button('Record', launcher),
    screen: launcher.locator('.cr-preview-image'),
    primary: launcher.locator('.cr-primary'),
  }
  await snap('still', launcher, capture, 1.8)
  await click('Record', launcher)
  const display = button('Display', launcher)
  if ((await display.isVisible()) && (await display.getAttribute('aria-pressed')) !== 'true')
    await display.click()
  assert.match(await capture.primary.innerText(), /Record/i)
  await snap('record', launcher, capture, 1.8)
  // Match cut to the synthetic file in lieu of the OS source chooser.
  await load('/app', '.quick-launch')
  await page.locator('input[type=file]').first().setInputFiles(sourceFile)
  await waitCanvas()
  const canvas = page.getByLabel('Project preview', { exact: true })
  const head = element('.tl-head')
  const timeline = element('.sc-timeline')
  const editor = {
    canvas,
    timeline,
    clips: button('Clips'),
    options: button('Export options'),
    save: button('Export'),
  }
  const home = async () => {
    await head.focus()
    await page.keyboard.press('Home')
    await rest(240)
  }
  const film = async () => {
    await page.locator('.tl-filmstrip[data-ready=true]').first().waitFor()
    await rest(420)
  }
  await page.getByLabel('Project name', { exact: true }).fill('Offtrail')
  await home()
  await film()
  const ticks = element('.tl-ticks')
  const before = await bounds(ticks)
  await page.mouse.click(before.x + (before.width * 4.5) / 8, before.y + 7)
  await rest(380)
  await snap('editor', null, editor)
  await home()
  if (!(await editor.clips.isVisible())) await editor.options.click()
  await editor.clips.click()
  const dialog = page.locator('dialog.sc-clips[open]')
  const part = sel => dialog.locator(sel).first()
  const time = name => dialog.getByLabel(name, { exact: true })
  const grip = {
    name: part('.cp-summary'),
    rail: part('.cp-rail'),
    fill: part('.cp-fill'),
    left: part('.cp-start'),
    right: part('.cp-end'),
    start: time('Start'),
    end: time('End'),
    trim: button('Trim project', dialog),
  }
  async function limit(field, value) {
    const input = time(field)
    await input.fill(value)
    await input.press('Tab')
  }
  await time('Clip name').fill('Offtrail')
  await limit('Start', '0.000')
  await limit('End', '8.000')
  await snap('clip', dialog, grip, 1.4)
  await limit('Start', '2.000')
  await snap('from', dialog, grip, 1.4)
  await limit('End', '6.000')
  await snap('cut', dialog, grip, 1.4)
  await grip.trim.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(Number(await head.getAttribute('aria-valuemax')), 4)
  await film()
  const bar = await bounds(ticks)
  await page.mouse.click(bar.x + bar.width * 0.1, bar.y + 7)
  const lanes = { head, track: element('.tl-video-lane'), motion: element('.tl-motion-lane'), ticks }
  const add = button('Add zoom', lanes.motion)
  await snap('lane', timeline, { ...lanes, add }, 1.6)
  await add.click()
  await rest(320)
  const zoom = element('.tl-zooms')
  await snap('zoom', timeline, { ...lanes, zoom }, 1.6)
  const focus = button('Set focus on canvas')
  if (!(await focus.isVisible())) await zoom.click()
  await snap('zoomed', null, { ...editor, zoom, focus })
  await focus.click()
  await rest(300)
  await snap('focus', null, editor)
  const box = await bounds(canvas)
  await page.mouse.click(
    box.x + (box.width * visit.button[0]) / visit.width,
    box.y + (box.height * visit.button[1]) / visit.height,
  )
  await rest(360)
  await snap('detail', null, editor)
  await home()
  await click('Background', element('.ins-rail'))
  await click('Looks', element('.ins-scroll'))
  const gallery = element('.looks-picker')
  const looks = Object.fromEntries(
    ['Clay', 'Plain', 'Mist'].map(name => [name.toLowerCase(), button('Apply ' + name + ' look', gallery)]),
  )
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.looks-grid img')].filter(e => e.complete && e.naturalWidth).length >= 6,
  )
  await snap('looks', gallery, looks, 1.6)
  for (const [name, choice] of Object.entries(looks)) {
    await choice.click()
    await choice.and(page.locator('[aria-pressed=true]')).waitFor()
    await rest(230)
    await snap('looks-' + name, gallery, looks, 1.6)
    await snap(name, canvas)
  }
  await snap('styled', null, { ...editor, gallery })
  await editor.options.click()
  const link = button('Create share link')
  await snap('menu', element('.st-menu'), { link }, 1.9)
  await snap('export', null, { ...editor, link })
  await link.click()
  const setup = element('.export-dialog')
  await setup.getByLabel('Resolution', { exact: true }).selectOption('1080')
  await setup.getByLabel('Frame rate', { exact: true }).selectOption('60')
  await setup.getByLabel('Compression', { exact: true }).selectOption('high')
  await snap('setup', setup, { go: button('Continue', setup) })
  await click('Continue', setup)
  const error = page.locator('.export-dialog [role=alert]')
  await page.getByText('Share a capture', { exact: true }).or(error).first().waitFor({ timeout: 90000 })
  assert(!(await error.isVisible()), 'Video export failed')
  const publish = element('.publish-dialog')
  await publish.getByLabel('Title', { exact: true }).fill('Offtrail walkthrough')
  const upload = button('Upload and copy link', publish)
  await snap('upload', upload, {}, 2.25)
  await upload.click()
  const field = page.getByLabel('Copy link value')
  await field.waitFor({ timeout: 45000 })
  const url = await field.inputValue()
  assert(url.startsWith(s.origin + '/s/'), 'Share must stay on the temporary server')
  privateId = url.split('/').pop()
  assert(/^[a-zA-Z0-9_-]+$/.test(privateId))
  await rest(200)
  await field.evaluate(e => {
    e.value = 'https://stillcut.example/s/offtrail'
  })
  const copy = element('.publish-dialog .copy-input')
  await snap('link', copy, { field, copy: copy.locator('button').last() }, 2.2)
  await snap(
    'sent',
    [element('.publish-thumb'), copy],
    { line: copy, field, copy: copy.locator('button').last() },
    1.6,
  )
  await copy.locator('button').last().click()
  await rest()
  await field.evaluate(e => {
    e.value = 'https://stillcut.example/s/offtrail'
  })
  await snap('copied', copy, { field, copy: copy.locator('button').last() }, 2.2)
  const response = await context.request.get(s.origin + '/m/' + privateId + '/clip.mp4')
  assert(response.ok(), 'Playback unavailable')
  writeFileSync(playback, await response.body())
  await load(url.slice(s.origin.length), '.shared-media video')
  const media = element('.shared-media video')
  await page.waitForFunction(() => document.querySelector('.shared-media video')?.readyState >= 1)
  await media.evaluate(v => {
    v.currentTime = v.duration - 0.016
  })
  await page.waitForFunction(() => {
    const v = document.querySelector('.shared-media video')
    return v && !v.seeking && v.currentTime > 3.9 && v.readyState >= 2
  })
  await rest(350)
  const info = element('.share-head')
  await snap('viewer', null, {
    media,
    info,
    brand: element('.sc-share > header .brand'),
    symbol: element('.sc-share > header .brand img'),
    title: element('.share-head h1'),
    copy: button('Copy link', info),
  })
})

await import('./prepare.mjs')
