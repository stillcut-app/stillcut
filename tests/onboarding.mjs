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
    const profile = 'test-shortcuts-' + platform
    const getKeys = () => {
      const bindings = JSON.parse(sessionStorage.getItem(profile) || 'null') || {
        screenshot: 'CmdOrCtrl+Shift+2',
        display: null,
        record: 'CmdOrCtrl+Shift+6',
        replay: 'CmdOrCtrl+Shift+7',
        'toggle-replay': null,
      }
      return Object.fromEntries(
        Object.entries(bindings).map(([id, binding]) => [
          id,
          { binding, global: platform !== 'linux' && !!binding },
        ]),
      )
    }
    const handlers = new Map()
    const data = (window.setupTest = {
      calls: [],
      getKeys,
      capturing: false,
      rejectKeys: false,
      status: mac
        ? { screen: 'unknown', microphone: 'prompt', camera: 'prompt' }
        : { screen: 'onUse', microphone: 'onUse', camera: 'onUse' },
      unreadable: false,
    })
    Object.defineProperty(navigator, 'platform', { value: mac ? 'MacIntel' : 'Linux' })
    // The sample chooses its wallpaper before the editor mounts. Only an
    // explicit click on the onboarding button can enable this canned reply.
    let sample = false
    document.addEventListener(
      'click',
      event => {
        if (
          event.target instanceof Element &&
          event.target.closest('.sc-onboarding button')?.textContent?.trim() === 'Try sample project'
        ) {
          sample = true
        }
      },
      true,
    )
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
      transformCallback: callback => {
        const id = handlers.size + 1
        handlers.set(id, callback)
        return id
      },
      convertFileSrc: source => source,
      invoke: async (cmd, args = {}) => {
        if (cmd === 'update_check' && data.offer) return { version: data.offer }
        if (cmd === 'update_install') {
          data.calls.push('install-' + args.version)
          throw new Error('Simulated update interrupted')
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
        if (cmd === 'active_shortcuts') return getKeys()
        if (cmd === 'shortcut_capture') {
          data.capturing = args.active
          return
        }
        if (cmd === 'set_shortcuts') {
          if (data.rejectKeys) throw new Error('Simulated shortcut write failure')
          const keys = Object.values(args.bindings).filter(Boolean)
          if (keys.length !== new Set(keys).size) throw new Error('Duplicate shortcut')
          sessionStorage.setItem(profile, JSON.stringify(args.bindings))
          return getKeys()
        }
        if (cmd === 'capture_sources') {
          data.calls.push('displays')
          return []
        }
        if (cmd === 'capture_caps')
          return {
            platform,
            supportsMic: true,
            supportsSystemAudio: true,
            wayland: platform === 'linux',
            requiresDisplaySelection: platform === 'linux',
            supportsWindowRecording: platform !== 'linux',
          }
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
        if (sample && cmd === 'system_wallpapers') return []
        if (sample && document.querySelector('.sc-studio') && cmd === 'browser_icon') return null
        if (cmd === 'server') return 'http://127.0.0.1:4123'
        if (cmd === 'api') {
          const body =
            args.path === '/api/config'
              ? { origin: 'http://127.0.0.1:4123', version: 'test', downloads: [], limit: 32e6, seconds: 60 }
              : { devices: [{ current: true, id: 'test' }], items: [], used: 0 }
          return { status: 200, body: JSON.stringify(body) }
        }
        if (cmd === 'plugin:event|listen') {
          if (args.event === 'stillcut-shortcut-input')
            data.captured = binding => handlers.get(args.handler)({ payload: binding })
          return args.handler
        }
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
  const keyboardDialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  const shortcutFor = label => button('Set shortcut for ' + label, keyboardDialog)
  async function rebind(label, key) {
    await shortcutFor(label).focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => window.setupTest.capturing)
    if (key) {
      await page.keyboard.press(key)
      await page.waitForFunction(() => !window.setupTest.capturing)
    }
  }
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
  const checks = () => page.evaluate(() => window.setupTest.calls.filter(c => c === 'check').length)
  const initialChecks = await checks()
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.waitForTimeout(240)
  assert.equal(await checks(), initialChecks, 'Ordinary refocus should not probe permission state again')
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
  await click('Edit keyboard shortcuts')
  const area = shortcutFor('Select an area')
  await area.waitFor()
  assert.deepEqual(await area.locator('kbd').allTextContents(), ['⇧', '⌘', '2'])
  await rebind('Select an area', 'Escape')
  assert(await keyboardDialog.isVisible(), 'Escape cancels the recording of a new key')
  assert(await button('Save changes').isDisabled())
  await rebind('Select an area')
  // Registered native keys can arrive over IPC without a DOM key event.
  await page.evaluate(() => window.setupTest.captured('CmdOrCtrl+Shift+6'))
  await click('Swap keys')
  assert.deepEqual(await area.locator('kbd').allTextContents(), ['⇧', '⌘', '6'])
  await click('Reset defaults')
  assert(await button('Save changes').isDisabled())
  await rebind('Capture full display', 'Meta+Shift+k')
  assert.deepEqual(await shortcutFor('Capture full display').locator('kbd').allTextContents(), [
    '⇧',
    '⌘',
    'K',
  ])
  await shot('shortcuts-mac')
  await click('Cancel', keyboardDialog)
  assert.equal(await page.evaluate(() => window.setupTest.getKeys().display.binding), null)
  await click('Review setup')
  await at('welcome')
  await size(420, 536)
  await click('Skip')
  await page.locator('.cr-launch').waitFor()
  assert.deepEqual(await calls(), [], 'Reopening setup and skipping require no device access')
  await firstRun('macos')
  await click('Get started')
  await state('screen', 'unknown')
  await click('Continue')
  await at('ready')
  await page.getByText(/Use macOS picker once/).waitFor()
  await checkFrame('mac-optional-permission')
  assert.deepEqual(await calls(), [], 'Skipping permissions must never trigger the picker')
  await click('Open recorder')
  await page.locator('.cr-launch').waitFor()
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
    if (platform === 'linux') await page.getByText(/Stillcut window in front/).waitFor()
    await click('Skip')
    await page.locator('.cr-launch').waitFor()
    await size(420, 536)
    if (platform === 'linux') {
      await page.keyboard.press('Control+Shift+2')
      await page.getByText('No display available.').waitFor()
      assert.deepEqual(
        await calls(),
        ['displays'],
        'Local keys must open the display chooser once, without starting capture',
      )
      await page.keyboard.press('Escape')
      await page.locator('.cr-launch').waitFor()
      await page.keyboard.press('Control+Shift+6')
      await page.getByText('No display available.').waitFor()
      assert.deepEqual(await calls(), ['displays', 'displays'])
    } else {
      await page.keyboard.press('Control+Shift+2')
      await page.keyboard.press('Control+Shift+6')
      await page.waitForTimeout(120)
      assert.deepEqual(
        await calls(),
        ['settings-microphone'],
        'Do not replay a registered native shortcut in the webview',
      )
      // Check the review and cancellation paths without contacting a release
      // service or starting a native installer on a developer machine.
      await page.evaluate(() => (window.setupTest.offer = '2.0.5'))
      await click('Settings')
      await page.locator('.settings-news').click()
      await click('Check now')
      await click('Review update')
      await page.getByText('Install 2.0.5 and restart?', { exact: true }).waitFor()
      await click('Cancel')
      assert.deepEqual(await calls(), ['settings-microphone'])
      await click('Review update')
      await click('Install and restart')
      await page.getByText('Simulated update interrupted').waitFor()
      await button('Review update').waitFor()
      assert.deepEqual(await calls(), ['settings-microphone', 'install-2.0.5'])
      assert.equal(await button('Install and restart').count(), 0)
    }
  }

  // A local-only Wayland map changes immediately, survives a relaunch, and
  // never starts a capture when the keys are being edited.
  await firstRun('linux')
  await click('Skip')
  await page.locator('.cr-launch').waitFor()
  await size(920, 660)
  await click('Settings')
  await click('Edit keyboard shortcuts')
  await area.waitFor()
  assert.deepEqual(await area.locator('kbd').allTextContents(), ['Ctrl', 'Shift', '2'])
  assert.equal(await keyboardDialog.getByText('In Stillcut', { exact: true }).count(), 3)
  await rebind('Select an area')
  await page.keyboard.press('a')
  await keyboardDialog.getByText(/common editing shortcuts/).waitFor()
  await page.keyboard.press('Control+Shift+6')
  await click('Keep existing')
  await rebind('Select an area', 'Control+Shift+9')
  await rebind('Capture full display', 'PrintScreen')
  assert.deepEqual(await shortcutFor('Capture full display').locator('kbd').allTextContents(), ['PrtSc'])
  await rebind('Capture full display', 'Alt+Shift+g')
  await rebind('Toggle replay', 'F8')
  await rebind('Save replay', 'Backspace')
  await click('Clear shortcut for Start or stop recording')
  await size(360, 530)
  assert(
    await keyboardDialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1),
    'Shortcut dialog overflow',
  )
  await shot('shortcuts-linux')
  await size(920, 660)
  await page.evaluate(() => (window.setupTest.rejectKeys = true))
  await click('Save changes')
  await keyboardDialog.getByText(/Simulated shortcut write failure/).waitFor()
  assert.equal(await page.evaluate(() => window.setupTest.getKeys().screenshot.binding), 'CmdOrCtrl+Shift+2')
  await page.evaluate(() => (window.setupTest.rejectKeys = false))
  await click('Save changes')
  await keyboardDialog.waitFor({ state: 'hidden' })
  await click('Close', page.getByRole('dialog', { name: 'Settings' }))
  const keys = await page.evaluate(() => window.setupTest.getKeys())
  assert.equal(keys.replay.binding, null)
  assert.equal(keys.record.binding, null)
  assert.equal(keys['toggle-replay'].binding, 'F8')
  assert.equal(keys.display.binding, 'Alt+Shift+G')
  await page.keyboard.press('Control+Shift+2')
  await page.keyboard.press('Control+Shift+6')
  await page.waitForTimeout(100)
  assert.deepEqual(await calls(), [], 'Cleared keys and editing must not start a capture')
  await page.keyboard.press('Control+Shift+9')
  await page.getByText('No display available.').waitFor()
  assert.deepEqual(await calls(), ['displays'], 'The new binding works before a restart')
  await firstRun('linux')
  await click('Get started')
  await state('screen', 'onUse')
  await click('Continue')
  await at('ready')
  assert.deepEqual(await page.locator('.ob-keys').allTextContents(), ['CtrlShift9', 'Off'])
  await click('Skip')
  await page.locator('.cr-launch').waitFor()
  await click('Settings')
  await click('Edit keyboard shortcuts')
  await click('Reset defaults')
  await click('Save changes')
  await keyboardDialog.waitFor({ state: 'hidden' })
  const defaults = await page.evaluate(() => window.setupTest.getKeys())
  assert.equal(defaults.replay.binding, 'CmdOrCtrl+Shift+7')
  assert.equal(defaults.screenshot.binding, 'CmdOrCtrl+Shift+2')
  assert.equal(defaults.record.binding, 'CmdOrCtrl+Shift+6')
  assert.equal(defaults['toggle-replay'].binding, null)
  assert.equal(defaults.display.binding, null)
  console.log('Shortcut capture, conflict, cancel, rollback, persistence, reset and live fallback passed.')
  await firstRun('macos')
  await click('Try sample project')
  await size(1280, 800)
  await waitCanvas()
  assert.deepEqual(await page.evaluate(() => window.setupTest.calls), [])
  console.log('On-use permissions and direct offline sample access passed without real device access.')
})
