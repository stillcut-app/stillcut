// Isolated web profile. All OS permission calls terminate at the in-page
// stub below. No screens, devices, files or system settings are opened.
import assert from 'node:assert/strict'
import { session } from './page.mjs'

await session(async ({ load, waitCanvas, page, click, button, shot, size }) => {
  await load('/app', '.lib-body')
  assert.equal(await page.locator('.sc-onboarding').count(), 0, 'Web launches without a setup gate')

  await page.addInitScript(() => {
    const platform = sessionStorage.getItem('mock-platform') || 'macos'
    const mac = platform === 'macos'
    const data = (window.setupTest = {
      calls: [],
      status: mac
        ? { screen: 'unknown', microphone: 'prompt', camera: 'prompt' }
        : { screen: 'onUse', microphone: 'onUse', camera: 'onUse' },
      unreadable: false,
    })
    Object.defineProperty(navigator, 'platform', { value: mac ? 'MacIntel' : 'Linux' })
    const reject = () => {
      data.calls.push('unexpected-device-access')
      return Promise.reject(new Error('Device requests are forbidden in this test'))
    }
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: reject,
        getDisplayMedia: reject,
        enumerateDevices: reject,
        addEventListener() {},
        removeEventListener() {},
      },
    })
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      convertFileSrc: source => source,
      invoke: async (cmd, args = {}) => {
        if (cmd === 'capture_caps') return { platform, supportsMic: true, supportsSystemAudio: true }
        if (cmd === 'permission_status') {
          data.calls.push('check')
          if (data.unreadable) throw new Error('Cannot read OS settings')
          return { ...data.status }
        }
        if (cmd === 'request_permission') {
          data.calls.push('request-' + args.kind)
          data.status[args.kind] = { screen: 'denied', camera: 'restricted', microphone: 'granted' }[
            args.kind
          ]
          return { ...data.status }
        }
        if (cmd === 'open_permission_settings') {
          data.calls.push('settings-' + args.kind)
          return
        }
        if (cmd === 'server') return 'http://127.0.0.1:4123'
        if (cmd === 'api') {
          const body =
            args.path === '/api/config'
              ? { origin: 'http://127.0.0.1:4123', version: 'test', downloads: [], limit: 32e6, seconds: 60 }
              : { devices: [{ current: true, id: 'test' }], items: [], used: 0 }
          return { status: 200, body: JSON.stringify(body) }
        }
        if (cmd === 'plugin:event|listen') return 1
        if (cmd === 'layout' || cmd === 'plugin:event|unlisten' || cmd === 'work_append') return
        if (cmd === 'work_new' || cmd === 'persist_work') return '/mock/sample.jpeg'
        data.calls.push('unexpected-' + cmd)
        throw new Error('Unmocked command ' + cmd)
      },
    }
  })
  const at = step => page.locator('.sc-onboarding[data-step="' + step + '"]').waitFor()
  const state = (kind, status) =>
    page.locator('[data-permission="' + kind + '"][data-state="' + status + '"]').waitFor()
  const calls = () => page.evaluate(() => window.setupTest.calls.filter(c => c !== 'check'))
  const checkFrame = async name => {
    await page.evaluate(() => document.fonts.ready)
    const dimensions = await page
      .locator('.sc-onboarding')
      .evaluate(el => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight])
    assert(
      dimensions.every(n => n <= 1),
      name + ' overflow ' + dimensions.join(' × '),
    )
    await shot('setup-' + name)
  }
  async function firstRun(platform) {
    await page.evaluate(platform => {
      localStorage.removeItem('stillcut-setup-v1')
      sessionStorage.setItem('mock-platform', platform)
    }, platform)
    await load('/app', '.sc-onboarding')
    await at('welcome')
    assert.deepEqual(await page.evaluate(() => window.setupTest.calls), [])
  }
  await size(420, 536)
  await firstRun('macos')
  await checkFrame('welcome')
  await size(360, 430)
  await checkFrame('welcome-small')
  await click('Get started')
  await at('permissions')
  await state('screen', 'unknown')
  assert.deepEqual(await calls(), [])
  await checkFrame('permissions-small')
  await size(420, 536)
  await checkFrame('permissions')
  await click('Allow screen recording')
  await state('screen', 'denied')
  assert.deepEqual(await calls(), ['request-screen'])
  await checkFrame('denied')
  await click('Open settings for screen recording')
  await page.evaluate(() => {
    window.setupTest.status.screen = 'granted'
    window.dispatchEvent(new Event('focus'))
  })
  await state('screen', 'granted')
  await click('Allow microphone')
  await state('microphone', 'granted')
  await click('Allow camera')
  await state('camera', 'restricted')
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await checkFrame('restricted-dark')
  await page.evaluate(() => (window.setupTest.unreadable = true))
  await click('Check again')
  await page.getByRole('alert').waitFor()
  await state('screen', 'unavailable')
  await page.evaluate(() => {
    window.setupTest.unreadable = false
    document.documentElement.dataset.theme = 'light'
  })
  await click('Check again')
  await state('screen', 'granted')
  assert.deepEqual(await calls(), [
    'request-screen',
    'settings-screen',
    'request-microphone',
    'request-camera',
  ])
  await click('Continue')
  await at('ready')
  await checkFrame('ready')
  await size(360, 430)
  await checkFrame('ready-small')
  await click('Back')
  await state('screen', 'granted')
  await click('Continue')
  await click('Open recorder')
  await page.locator('.cr-launch').waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem('stillcut-setup-v1')), 'done')
  await load('/app', '.cr-launch')
  await size(900, 660)
  await click('Settings')
  await click('Review setup')
  await at('welcome')
  await size(420, 536)
  await click('Skip')
  await page.locator('.cr-launch').waitFor()
  assert.deepEqual(await calls(), [], 'Reopening setup and skipping require no device access')
  console.log(
    'Mac setup, explicit permissions, denial, retry, keyboard hints, persistence and review passed.',
  )

  for (const platform of ['windows', 'linux']) {
    await firstRun(platform)
    await click('Get started')
    await state('screen', 'onUse')
    await checkFrame(platform)
    assert.equal(await page.getByRole('button', { name: /^Allow / }).count(), 0)
    assert.equal(await button('Open settings for screen recording').count(), 0)
    if (platform === 'windows') {
      await click('Open settings for microphone')
      assert.deepEqual(await calls(), ['settings-microphone'])
    } else assert.equal(await page.getByRole('button', { name: /^Open settings for/ }).count(), 0)
    await click('Continue')
    await at('ready')
    await size(360, 430)
    await checkFrame(platform + '-shortcuts')
    await click('Skip')
    await page.locator('.cr-launch').waitFor()
    await size(420, 536)
  }
  await firstRun('macos')
  await click('Try sample project')
  await size(1280, 800)
  await waitCanvas()
  assert.deepEqual(await page.evaluate(() => window.setupTest.calls), [])
  console.log('On-use permissions and direct offline sample access passed without real device access.')
})
