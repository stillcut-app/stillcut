// A clean desktop webview with a fake IPC bridge. The fixture never opens
// an OS capture, microphone, system clipboard or file outside the profile.
import assert from 'node:assert/strict'
import { session } from './page.mjs'

await session(async ({ page, load, button, click, shot, size }) => {
  await page.addInitScript(() => {
    localStorage.setItem('stillcut-setup-v1', 'done')
    Object.defineProperty(navigator, 'platform', { value: 'Linux' })
    const handlers = new Map(),
      listeners = new Map()
    const emit = (event, payload) => {
      for (const token of listeners.get(event) || []) handlers.get(token)?.({ payload, event })
    }
    const stub = (window.replayTest = {
      calls: [],
      emit,
      refusal: false,
      failIndex: false,
      status: { active: false },
      shots: [],
      acknowledgments: [],
      receipt: { id: 'wO55QLdXHF9H6x5yrzBaZA', path: '/mock/clip.mp4', created: 1704108612, seconds: 14.8 },
    })
    const shortcuts = {
      screenshot: 'CmdOrCtrl+Shift+2',
      display: 'CmdOrCtrl+Shift+4',
      record: 'Alt+F9',
      replay: 'Alt+F10',
      'toggle-replay': 'Alt+F8',
    }
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
    window.__TAURI_INTERNALS__ = {
      transformCallback: callback => {
        const id = handlers.size + 1
        handlers.set(id, callback)
        return id
      },
      convertFileSrc: path => path,
      invoke: async (cmd, args = {}) => {
        if (cmd === 'plugin:event|listen') {
          const group = listeners.get(args.event) || new Set()
          group.add(args.handler)
          listeners.set(args.event, group)
          return args.handler
        }
        if (cmd === 'plugin:event|unlisten') {
          listeners.get(args.event)?.delete(args.eventId)
          return
        }
        if (cmd === 'active_shortcuts')
          return Object.fromEntries(
            Object.entries(shortcuts).map(([id, binding]) => [id, { binding, global: false }]),
          )
        if (cmd === 'server') return 'http://127.0.0.1:4123'
        if (cmd === 'api' && (!args.method || args.method === 'GET')) {
          return {
            status: 200,
            body: JSON.stringify(
              args.path === '/api/config'
                ? {
                    origin: 'http://127.0.0.1:4123',
                    version: 'test',
                    downloads: [],
                    limit: 32e6,
                    seconds: 60,
                  }
                : { devices: [{ current: true, id: 'test' }], items: [], used: 0 },
            ),
          }
        }
        if (cmd === 'capture_caps')
          return {
            platform: 'linux',
            wayland: true,
            supportsMic: true,
            supportsSystemAudio: true,
            supportsWindowRecording: false,
            supportsQuality: true,
            supportsCursorToggle: true,
            maxFps: 30,
            requiresDisplaySelection: false,
          }
        if (cmd === 'capture_sources') {
          if (args.includeWindows) stub.calls.push('unexpected-windows')
          return [
            {
              id: 'display:4',
              width: 1440,
              height: 900,
              name: 'Studio display',
              kind: 'display',
              primary: true,
            },
            {
              id: 'display:5',
              width: 1920,
              height: 1080,
              name: 'Second monitor',
              kind: 'display',
              primary: false,
            },
          ]
        }
        if (cmd === 'screenshot') {
          stub.shots.push(args)
          throw new Error('Screenshot fixture done')
        }
        if (cmd === 'encoder_check') return { ready: true }
        if (cmd === 'layout') return
        if (cmd === 'replay_inbox') return JSON.parse(sessionStorage.getItem('saved') || '[]')
        if (cmd === 'replay_status') return { ...stub.status }
        if (cmd === 'replay_start') {
          stub.calls.push(cmd)
          stub.options = args
          if (stub.refusal) throw new Error('Display access was denied.')
          stub.status = {
            ...args,
            active: true,
            starting: false,
            saving: false,
            stopping: false,
            bytes: 1024,
            available: 0,
          }
          emit('stillcut-replay', stub.status)
          return
        }
        if (cmd === 'replay_stop') {
          stub.calls.push(cmd)
          stub.status = { active: false }
          emit('stillcut-replay', stub.status)
          return
        }
        if (cmd === 'replay_save') {
          stub.calls.push(cmd)
          sessionStorage.setItem('saved', JSON.stringify([stub.receipt]))
          emit('stillcut-replay', { ...stub.status, saving: true })
          setTimeout(() => {
            emit('stillcut-replay', stub.status)
            emit('stillcut-replay-saved', stub.receipt)
            emit('stillcut-replay-saved', stub.receipt)
          }, 30)
          return
        }
        if (cmd === 'replay_ack') {
          stub.acknowledgments.push(args.id)
          sessionStorage.removeItem('saved')
          return
        }
        if (cmd === 'persist_work') {
          if (stub.failIndex) throw new Error('Simulated disk failure')
          return args.path
        }
        if (cmd === 'open_video') throw new Error('No synthetic thumbnail decoder')
        stub.calls.push('unexpected-' + cmd)
        throw new Error('Unexpected ' + cmd)
      },
    }
  })
  const info = () => page.evaluate(() => window.replayTest.calls)
  const clips = () =>
    page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open('stillcut-projects', 1)
          req.onerror = reject
          req.onsuccess = () => {
            const db = req.result
            const rows = db.transaction('list').objectStore('list').getAll()
            rows.onsuccess = () => {
              db.close()
              resolve(rows.result)
            }
            rows.onerror = reject
          }
        }),
    )
  const fit = async () => {
    assert.deepEqual(
      await page
        .locator('.rp-panel, .cr-launch')
        .evaluateAll(nodes =>
          nodes.map(el => [el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth]),
        ),
      [
        [0, 0],
        [0, 0],
      ],
    )
  }
  await size(420, 536)
  await load('/app', '.cr-launch')
  await page.getByText('Ctrl+Shift+2', { exact: true }).waitFor()
  await shot('shortcut-launcher')
  await click('Display')
  await page.getByText('Ctrl+Shift+4', { exact: true }).waitFor()
  await page.keyboard.press('Control+Shift+4')
  await page.getByText('Screenshot fixture done', { exact: false }).first().waitFor()
  assert.deepEqual(await page.evaluate(() => window.replayTest.shots), [
    { id: 'primary', overlay: false, recording: false },
  ])
  await page.keyboard.press('Escape')
  await click('Record')
  await page.getByText('Alt+F9', { exact: true }).waitFor()
  await page.keyboard.press('Alt+F10')
  await button('Turn on replay').waitFor()
  assert.deepEqual(await info(), [], 'Save while off can only open the controls')
  await fit()
  await shot('replay-idle')
  await size(360, 480)
  await fit()
  await size(420, 536)
  await click('15s')
  await click('Replay display, Main display')
  await page.getByRole('button', { name: /Studio display/ }).click()
  await click('Replay microphone')
  await click('Replay system audio')
  await click('Replay options')
  await page.getByLabel('Replay resolution').selectOption('720')
  await page.getByLabel('Replay frame rate').selectOption('24')
  await page.getByLabel('Replay quality').selectOption('compact')
  await page.getByRole('switch', { name: 'Show cursor' }).click()
  await shot('replay-options')
  await click('Done')
  await page.evaluate(() => (window.replayTest.refusal = true))
  await click('Turn on replay')
  await page.locator('.cr-message').waitFor()
  await page.keyboard.press('Escape')
  await page.evaluate(() => (window.replayTest.refusal = false))
  await click('Turn on replay')
  await button('Buffering…').waitFor()
  assert.equal(await button('Buffering…').isDisabled(), true)
  assert.deepEqual(await page.evaluate(() => window.replayTest.options), {
    id: 'display:4',
    seconds: 15,
    mic: true,
    systemAudio: true,
    microphoneId: null,
    quality: 'compact',
    fps: 24,
    height: 720,
    cursor: false,
  })
  await page.evaluate(() => {
    let t = window.replayTest
    Object.assign(t.status, { available: 14.8, bytes: 18314241 })
    t.emit('stillcut-replay', t.status)
  })
  await button('Save replay').waitFor()
  await page.getByText('Alt+F10', { exact: true }).waitFor()
  assert.equal(
    await button('Save replay').getAttribute('aria-description'),
    'With Stillcut in front · Alt+F10',
  )
  await fit()
  await shot('replay-active')
  // Picking a different source for the next capture must not relabel an
  // existing recording, including when its next status update arrives.
  await click('Record')
  await click('Studio display, choose display')
  await page.getByRole('button', { name: /Second monitor/ }).click()
  await button('Second monitor, choose display').waitFor()
  await click('Screenshot')
  await button('Capture screen').waitFor()
  await page.keyboard.press('Alt+F10')
  await page.waitForFunction(() => window.replayTest.acknowledgments.length > 0)
  assert.equal((await clips()).length, 1)
  assert.equal((await clips())[0].clip, true)
  await button('Capture screen').waitFor()
  await page.keyboard.press('Alt+F9')
  await button('Save replay').waitFor()
  assert.equal(await page.locator('.rp-source strong').textContent(), 'Studio display')
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await size(360, 480)
  await fit()
  await shot('replay-dark')
  await page.keyboard.press('Alt+F8')
  await button('Turn on replay').waitFor()
  await button('Replay display, Second monitor').waitFor()
  assert.deepEqual(await info(), ['replay_start', 'replay_start', 'replay_save', 'replay_stop'])
  assert.deepEqual(await page.evaluate(() => window.replayTest.acknowledgments), ['wO55QLdXHF9H6x5yrzBaZA'])
  // A full library can fail after a clip is already safely on disk.
  await size(420, 536)
  await click('Turn on replay')
  await page.evaluate(() => {
    let t = window.replayTest
    t.failIndex = true
    t.receipt = { ...t.receipt, id: 'cJ10Zd535PjCPnvqiNG_BQ', path: '/mock/clip-2.mp4' }
    Object.assign(t.status, { available: 6, bytes: 360000 })
    t.emit('stillcut-replay', t.status)
  })
  await click('Save replay')
  await page
    .getByText(/Replay saved on disk/)
    .first()
    .waitFor()
  assert.equal((await clips()).length, 1)
  await click('Turn off replay')
  await page.reload()
  await page.waitForFunction(() => window.replayTest.acknowledgments.length === 1)
  assert.equal((await clips()).length, 2)
  await click('Replay')
  assert.equal(await button('Replay microphone').getAttribute('aria-pressed'), 'false')
  assert.equal(await button('Replay system audio').getAttribute('aria-pressed'), 'false')
  assert.equal(await button('15s').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(await info(), [])
  console.log(
    'Replay controls, direct display hotkey, audio consent, deduplication, disk recovery and local-only saves passed',
  )
})
