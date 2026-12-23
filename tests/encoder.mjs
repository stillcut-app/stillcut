// Isolated web profile. All file, device, terminal and clipboard interactions
// terminate at this stub. No real process, file picker or peripheral is used.
import assert from 'node:assert/strict'
import { session } from './page.mjs'

await session(async ({ load, page, click, button, shot, size }) => {
  await page.addInitScript(() => {
    localStorage.setItem('stillcut-setup-v1', 'done')
    const platform = sessionStorage.getItem('mock-platform') || 'windows'
    const win = platform === 'windows'
    const missing = {
      source: 'system',
      state: 'missing',
      ready: false,
      path: null,
      version: null,
      audio: null,
      backend: win ? 'gdigrab' : 'rawvideo',
      arm64: win,
      package: win
        ? {
            version: '8.1.3',
            source: 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/tag/fixture',
            bytes: 106200000,
            installedBytes: 211410000,
          }
        : undefined,
      message: 'Install FFmpeg or choose an existing copy to record your screen.',
    }
    const choice = {
      ...missing,
      source: 'choice',
      state: 'found',
      path: win ? 'C:\\Video Tools\\FFmpeg\\bin\\ffmpeg.exe' : '/opt/video/bin/ffmpeg',
      message: 'Check the path. Only run a program you trust.',
    }
    const data = (window.encoderMock = { calls: [], status: missing, cancel: true, supported: false })
    Object.defineProperty(navigator, 'platform', { value: win ? 'Win32' : 'Linux' })
    const deny = async () => {
      data.calls.push('device')
      throw Error('Unexpected device request')
    }
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: deny,
        getDisplayMedia: deny,
        enumerateDevices: deny,
        addEventListener() {},
        removeEventListener() {},
      },
    })
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      convertFileSrc: s => s,
      invoke: async (cmd, args = {}) => {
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
        if (cmd === 'capture_caps')
          return { platform, supportsMic: true, supportsSystemAudio: !win, maxFps: 60, supportsQuality: true }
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
        if (cmd === 'plugin:event|unlisten' || cmd === 'layout') return
        if (cmd === 'encoder_status') return data.status
        if (cmd === 'encoder_install') {
          if (!win || data.active || !args.id || Object.keys(args).sort().join() !== 'id,progress')
            throw Error('Unexpected installation arguments')
          data.calls.push('download')
          args.progress.onmessage(0)
          args.progress.onmessage(41)
          if (data.mode === 'fail') throw 'The downloaded package did not match the verified build.'
          if (data.mode === 'ready') {
            args.progress.onmessage(95)
            args.progress.onmessage(98)
            return (data.status = {
              ...missing,
              source: 'selected',
              path: 'C:\\Stillcut\\encoders\\fixture\\ffmpeg.exe',
              state: 'ready',
              ready: true,
              version: '8.1.3',
              audio: true,
              message: 'Screen recording is ready.',
            })
          }
          return new Promise((resolve, reject) => {
            data.active = { id: args.id, reject }
          })
        }
        if (cmd === 'encoder_cancel') {
          if (args.id !== data.active?.id) throw Error('Unexpected cancellation')
          data.calls.push('cancel')
          data.active.reject('Download cancelled.')
          data.active = null
          return
        }
        if (cmd === 'encoder_choose') {
          data.calls.push('chooser')
          if (data.cancel) {
            data.cancel = false
            return null
          }
          return choice
        }
        if (cmd === 'encoder_check') {
          data.calls.push(args.selected ? 'test' : args.force ? 'retry' : 'check')
          if (!args.selected) return data.status
          if (!data.supported)
            return {
              ...choice,
              state: 'invalid',
              message: 'This build is missing the libx264 video encoder.',
            }
          return (data.status = {
            ...choice,
            source: 'selected',
            ready: true,
            state: 'ready',
            version: '8.1.1',
            audio: true,
            message: 'Screen recording is ready.',
          })
        }
        if (cmd === 'encoder_forget') {
          data.calls.push('forget')
          return (data.status = missing)
        }
        if (cmd === 'copy_link') {
          data.calls.push(args.text)
          return
        }
        if (cmd === 'open_link') {
          data.calls.push(args.url)
          return
        }
        if (/capture_|start_recording|screenshot|permission|camera/.test(cmd))
          data.calls.push('device:' + cmd)
        throw Error('Unmocked command ' + cmd)
      },
    }
  })
  const setup = page.getByRole('region', { name: 'Screen recorder setup' })
  const calls = () => page.evaluate(() => window.encoderMock.calls)
  const open = async () => {
    await page.getByRole('button', { name: /^Recording options/ }).click()
    await page.getByRole('button', { name: /^Screen recorder setup/ }).click()
    await setup.waitFor()
  }
  async function screen(width, height, name) {
    await size(width, height)
    const dimensions = await setup.evaluate(element =>
      [element, ...element.querySelectorAll('.ec-main,.ec-path,.ec-actions,.ec-command,.ec-package')].map(
        e => e.scrollWidth - e.clientWidth,
      ),
    )
    assert(
      dimensions.every(n => n <= 1),
      'Unexpected horizontal overflow ' + dimensions.join(', '),
    )
    const actions = await setup.locator('.ec-actions').boundingBox()
    assert(actions && actions.y + actions.height <= height, 'Actions are visible without scrolling')
    await shot('encoder-' + name)
  }
  await size(420, 536)
  await load('/app', '.cr-launch')
  await click('Record')
  assert.deepEqual(await calls(), [], 'Opening the launcher does not run FFmpeg')
  await click('Record screen')
  await button('Download and use').waitFor()
  assert.deepEqual(await calls(), ['check'], 'An unavailable encoder opens setup before native capture')
  await setup.getByText('FFmpeg 8.1.3').waitFor()
  await setup.getByText('ARM64 · 107 MB').waitFor()
  await setup.getByText(/318 MB of free space/).waitFor()
  await screen(420, 536, 'windows')
  await click('BtbN on GitHub · GPL build')
  assert.equal((await calls()).at(-1), 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/tag/fixture')
  await click('Download and use')
  await button('Cancel download').waitFor()
  assert.equal(await setup.getByRole('progressbar').getAttribute('value'), '41')
  assert(await button('Back').isDisabled())
  assert.equal(await button('Choose FFmpeg').count(), 0)
  await screen(360, 430, 'download')
  await click('Cancel download')
  await setup.getByText(/Download cancelled/).waitFor()
  assert.deepEqual((await calls()).slice(-2), ['download', 'cancel'])
  await click('Download and use')
  await button('Cancel download').waitFor()
  await page.keyboard.press('Escape')
  await button('Record screen').waitFor()
  assert.deepEqual(
    (await calls()).slice(-2),
    ['download', 'cancel'],
    'Closing setup cancels a pending download',
  )
  await open()
  await setup.getByText('Install with WinGet').click()
  await setup.getByText(/Windows 11 on Arm/).waitFor()
  await click('Copy install command')
  assert.equal(
    (await calls()).at(-1),
    'winget install --id Gyan.FFmpeg.Essentials --exact --source winget --scope user',
  )
  await click('Check again')
  assert.equal((await calls()).at(-1), 'retry')
  await click('Choose FFmpeg')
  await button('Choose FFmpeg').waitFor()
  assert.equal((await calls()).at(-1), 'chooser')
  await click('Choose FFmpeg')
  await button('Test and use').waitFor()
  assert.equal((await calls()).at(-1), 'chooser', 'File selection requires additional consent before testing')
  await screen(360, 430, 'trust')
  await click('Cancel')
  await button('Choose FFmpeg').waitFor()
  assert(!(await calls()).includes('test'))
  await click('Choose FFmpeg')
  await click('Test and use')
  await setup.getByText(/missing the libx264/).waitFor()
  await screen(360, 430, 'invalid')
  await page.evaluate(() => (window.encoderMock.supported = true))
  await click('Choose FFmpeg')
  await click('Test and use')
  await setup.getByText('Ready to record').waitFor()
  await screen(420, 536, 'ready')
  await click('Done')
  await button('Record screen').waitFor()
  assert.deepEqual(
    (await calls()).slice(-4),
    ['chooser', 'test', 'chooser', 'test'],
    'Success returns to the launcher without recording',
  )
  await open()
  await click('Forget selection')
  await click('Keep selection')
  assert(!(await calls()).includes('forget'))
  await click('Forget selection')
  await click('Use automatic detection')
  await button('Download and use').waitFor()
  assert.equal((await calls()).at(-1), 'forget')
  await page.evaluate(() => (window.encoderMock.mode = 'fail'))
  await click('Download and use')
  await setup
    .getByRole('alert')
    .filter({ hasText: /did not match/ })
    .waitFor()
  await screen(360, 430, 'package-error')
  await page.evaluate(() => (window.encoderMock.mode = 'ready'))
  await click('Retry download')
  await setup.getByText('Ready to record').waitFor()
  await setup.getByText('FFmpeg 8.1.3').waitFor()
  assert.deepEqual((await calls()).slice(-2), ['download', 'download'], 'Retry never starts capture')
  await click('Back')
  await page.evaluate(() => {
    window.encoderMock.status = {
      ...window.encoderMock.status,
      source: 'environment',
      ready: false,
      state: 'missing',
      path: 'C:\\Apps\\custom\\ffmpeg.exe',
      message: 'Check STILLCUT_FFMPEG and restart.',
    }
  })
  await open()
  await setup.getByText(/Check STILLCUT_FFMPEG/).waitFor()
  assert.equal(await button('Choose FFmpeg').count(), 0, 'Environment override cannot be silently replaced')
  assert.equal(await button('Download and use').count(), 0)
  assert(!(await calls()).some(v => v.startsWith('device')))
  await page.evaluate(() => sessionStorage.setItem('mock-platform', 'linux'))
  await load('/app', '.cr-launch')
  await click('Record')
  await open()
  await button('Copy install command').waitFor()
  assert.equal(
    await button('Download and use').count(),
    0,
    'Linux keeps its native package manager instructions',
  )
  assert.deepEqual(await calls(), [], 'Setup is passive until the user asks for an action')
  await screen(360, 430, 'linux')
  await click('Copy install command')
  await click('Other FFmpeg builds')
  assert.deepEqual(await calls(), ['sudo apt install ffmpeg', 'https://ffmpeg.org/download.html#build-linux'])
  await page.keyboard.press('Escape')
  await button('Record screen').waitFor()
})
