// One isolated browser. Media is generated in memory. The second device only
// uses the private test server's normal library and pairing APIs.
import assert from 'node:assert/strict'
import { request } from 'playwright'
import { session } from './page.mjs'

await session(async ({ load, waitCanvas, page, s, click, context }) => {
  const uploads = []
  context.on('request', req => {
    if (req.method() === 'POST' && req.url().startsWith(s.origin + '/api/uploads?')) uploads.push(req.url())
  })
  await context.addInitScript(() => {
    if (location.protocol !== 'http:') return
    // A previous installation only stored a boolean. It cannot grant consent.
    if (!localStorage.getItem('sc-prefs')) localStorage.setItem('sc-prefs', '{"auto":true}')
    const display = async () => {
      if (window.holdScreen) await new Promise(resolve => (window.resumeScreen = resolve))
      const canvas = document.createElement('canvas')
      canvas.width = 480
      canvas.height = 270
      const g = canvas.getContext('2d')
      g.fillStyle = '#2879ca'
      g.fillRect(0, 0, canvas.width, canvas.height)
      const stream = (window.screenStream = canvas.captureStream(24))
      let x = 0
      const tick = setInterval(() => {
        if (!stream.active) return clearInterval(tick)
        g.fillStyle = '#2879ca'
        g.fillRect(0, 0, canvas.width, canvas.height)
        g.fillStyle = '#fff'
        g.fillRect((x++ * 7) % canvas.width, 40, 40, 40)
      }, 40)
      return stream
    }
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getDisplayMedia: display,
        getUserMedia: () => Promise.reject(new Error('Unexpected input')),
        enumerateDevices: async () => [],
        addEventListener() {},
        removeEventListener() {},
      },
    })
    const fetch = window.fetch
    window.fetch = async (...args) => {
      const result = await fetch(...args)
      if (window.holdLibrary && args[0] === '/api/library') {
        window.holdLibrary = false
        await new Promise(resolve => (window.resumeLibrary = resolve))
      }
      return result
    }
  })
  const toggle = target => target.getByRole('switch', { name: 'Auto-upload', exact: true })
  const state = (checked, target = page) =>
    target.getByRole('switch', { name: 'Auto-upload', exact: true, checked }).waitFor()
  const grant = () => page.evaluate(() => JSON.parse(localStorage.getItem('sc-auto-upload') || 'null'))
  const settings = () => load('/app/settings', '.settings-modal')
  const enable = async (target = page) => {
    await state(false, target)
    await toggle(target).click()
    await click('Enable auto-upload', target)
    await state(true, target)
  }
  const launcher = async (mode = 'image') => {
    await load('/app?new=' + mode, '.cr-launch')
    await state(true)
    await click('Display')
  }
  const localCapture = async () => {
    await page.waitForFunction(() => window.screenStream?.active === false)
    await waitCanvas()
    assert.equal(uploads.length, 0)
  }
  const recover = async () => {
    await page.locator('.publish-dialog [role=alert]').waitFor()
    await click('Keep in editor')
    await localCapture()
  }

  await settings()
  await enable()
  const first = await grant()
  assert.equal(first.origin, s.origin)
  assert(first.device && first.grant)
  await page.getByRole('switch', { name: 'Keep a local project' }).click()
  const second = await context.newPage()
  second.setDefaultTimeout(12000)
  try {
    await second.goto(s.origin + '/app/settings')
    await state(true, second)
    await page.bringToFront()
    await launcher()
    await page.evaluate(() => (window.holdScreen = true))
    await click('Capture screen')
    await page.waitForFunction(() => !!window.resumeScreen)
    await toggle(second).click()
    await state(false, second)
    await enable(second)
    assert.notEqual((await grant()).grant, first.grant)
    await page.bringToFront()
    await page.evaluate(() => window.resumeScreen())
    await localCapture()

    // A later withdrawal while Publish waits for /api/library must still win.
    await launcher()
    await page.evaluate(() => (window.holdLibrary = true))
    await click('Capture screen')
    await page.waitForFunction(() => !!window.resumeLibrary)
    await toggle(second).click()
    await state(false, second)
    await page.bringToFront()
    await page.evaluate(() => window.resumeLibrary())
    await recover()
    assert.equal(await grant(), null)
    console.log('Revoke/re-enable during capture and withdrawal during publish both kept the image local.')
  } finally {
    await second.close()
  }

  const other = await request.newContext({ baseURL: s.origin, extraHTTPHeaders: { 'x-stillcut': '1' } })
  try {
    const openOther = async () => {
      const r = await other.post('/api/library', { data: { device: 'Second device' } })
      assert(r.ok())
      return r.json()
    }
    const pair = async () => {
      const r = await other.post('/api/pair')
      assert(r.ok())
      const { code } = await r.json()
      await click('Devices')
      await page.getByLabel('Code from another device').fill(code)
      await click('Link this device')
      await page.getByText('Second device', { exact: true }).waitFor()
      await click('General')
      await state(false)
      assert.equal(await grant(), null)
    }
    await openOther()
    await settings()
    await enable()
    await pair()
    await enable()
    await click('Devices')
    await page.getByRole('button', { name: /^Unlink .* on / }).click()
    await click('Disconnect')
    await page.locator('.settings-modal').waitFor({ state: 'hidden' })
    assert.equal(await grant(), null)
    await settings()
    await pair()
    await enable()
    const active = await grant()
    const devices = (await openOther()).devices
    assert(devices.some(d => !d.current && d.id === active.device))
    assert((await other.delete('/api/devices/' + active.device)).ok())
    // An open server returns a brand-new library when the old cookie has
    // been revoked. It must not receive the previous device's captures.
    await launcher()
    await click('Capture screen')
    await recover()
    assert.equal(await grant(), null)
    console.log('Pairing, unlinking this device and remote revocation invalidated scoped consent.')
  } finally {
    await other.dispose()
  }

  await settings()
  await enable()
  await context.clearCookies()
  await settings()
  await page.waitForFunction(() => !localStorage.getItem('sc-auto-upload'))
  await state(false)
  await enable()
  await page.evaluate(() => {
    const key = 'sc-auto-upload'
    const consent = JSON.parse(localStorage.getItem(key))
    localStorage.setItem(key, JSON.stringify({ ...consent, origin: 'https://other.invalid' }))
  })
  await settings()
  await page.waitForFunction(() => !localStorage.getItem('sc-auto-upload'))
  await state(false)
  await enable()
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException('Storage full', 'QuotaExceededError')
    }
  })
  await page.getByRole('switch', { name: 'Copy direct link' }).click()
  await state(false)
  assert.equal(await grant(), null)
  await toggle(page).click()
  await click('Enable auto-upload')
  await page
    .getByRole('alert')
    .filter({ hasText: /site storage/i })
    .waitFor()
  await click('Cancel')
  await state(false)
  assert.equal(await grant(), null)
  await settings()
  await enable()
  await page.evaluate(() => {
    Storage.prototype.removeItem = () => {
      throw new DOMException('Storage unavailable', 'SecurityError')
    }
  })
  await toggle(page).click()
  await state(false)
  assert.equal(await grant(), null)
  await settings()
  await enable()
  await launcher()
  await page.evaluate(() => {
    const get = Storage.prototype.getItem
    Storage.prototype.getItem = function (key) {
      if (key === 'sc-auto-upload') throw new DOMException('Storage unavailable', 'SecurityError')
      return get.call(this, key)
    }
  })
  await click('Capture screen')
  await localCapture()
  console.log('Missing session, changed server, blocked storage and legacy preferences fail closed.')

  await settings()
  assert.equal(await grant(), null)
  await enable()
  await launcher('video')
  await page.evaluate(() => {
    const start = MediaRecorder.prototype.start
    MediaRecorder.prototype.start = function (...args) {
      window.testRecorder = this
      return start.apply(this, args)
    }
  })
  await click('Record screen')
  await page.getByRole('button', { name: 'Stop', exact: true }).waitFor()
  await page.waitForTimeout(1250)
  await page.evaluate(() => window.testRecorder.dispatchEvent(new Event('error')))
  await localCapture()
  assert(await grant(), 'A recording error should only pause sharing of that recording.')
  console.log('Recovered interrupted frames for review with no automatic upload.')

  const key = await page.evaluate(async () => {
    const key = crypto.randomUUID()
    const cache = await caches.open('stillcut-import')
    await cache.put(
      '/import-' + key,
      new Response(new Blob(['unsupported'], { type: 'image/svg+xml' }), {
        headers: { 'x-time': String(Date.now()) },
      }),
    )
    return key
  })
  const path = '/app?import=' + key
  await load(path, '.lib-body')
  await page.getByText('Choose a screenshot or a video file.').waitFor()
  assert.equal(page.url(), s.origin + path)
  await page.evaluate(async key => {
    const cache = await caches.open('stillcut-import')
    const path = '/import-' + key
    if (!(await cache.match(path))) throw new Error('Rejected share-target import was discarded')
    const c = document.createElement('canvas')
    c.width = 480
    c.height = 270
    c.getContext('2d').fillRect(0, 0, 480, 270)
    await cache.put(
      path,
      new Response(await new Promise(resolve => c.toBlob(resolve)), {
        headers: { 'x-time': String(Date.now()) },
      }),
    )
  }, key)
  await page.reload()
  await waitCanvas()
  await page.waitForURL(s.origin + '/app')
  assert.equal(
    await page.evaluate(
      async key => !!(await (await caches.open('stillcut-import')).match('/import-' + key)),
      key,
    ),
    false,
  )
  assert.equal(uploads.length, 0)
  console.log('Share target retained a failed handoff and removed it only after successful local import.')
})
