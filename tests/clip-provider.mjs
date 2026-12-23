// The real dialog and desktop client meet a fake local IPC surface. This test
// never signs in, opens a desktop app, or sends a transcript to a provider.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, webkit } from 'playwright'
import { createServer } from 'vite'

const dir = await mkdtemp(join(tmpdir(), 'stillcut-clip-provider-'))
const root = fileURLToPath(new URL('../web', import.meta.url))
const fixture = '/@fs/' + fileURLToPath(new URL('./clip-scenario.mjs', import.meta.url))
let vite, browser
async function serve() {
  const local = 'http://127.0.0.1:5135'
  try {
    const script = await fetch(local + '/src/studio/clip-ops.ts', { signal: AbortSignal.timeout(1000) })
    if (script.ok && (await script.text()).includes('function makeCut')) {
      const result = await fetch(local + fixture, { signal: AbortSignal.timeout(1500) })
      if (result.ok && (await result.text()).includes('renderClipScenario')) return local
    }
  } catch {
    // No suitable Stillcut dev server is running.
  }
  vite = await createServer({
    root,
    configFile: false,
    logLevel: 'error',
    appType: 'custom',
    server: {
      host: '127.0.0.1',
      port: 5237,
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
        '@tauri-apps/api/event',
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
  const origin = await serve()
  const runtime =
    process.env.STILLCUT_BROWSER || (existsSync('/Applications/Google Chrome.app') ? 'chrome' : 'chromium')
  browser =
    runtime === 'webkit'
      ? await webkit.launch()
      : await chromium.launch({ channel: runtime === 'chrome' ? 'chrome' : undefined })
  const page = await browser.newPage({ viewport: { width: 1024, height: 820 }, reducedMotion: 'reduce' })
  const errors = []
  page.setDefaultTimeout(9000)
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin || url.pathname.startsWith('/api/')) {
      errors.push('Unexpected request to ' + url.origin + url.pathname)
      return route.abort()
    }
    if (url.pathname === '/clips-check')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta charset="utf-8"><body><div id="root"></div>',
      })
    return route.continue()
  })
  await page.goto(origin + '/clips-check')
  if (!vite)
    await page.evaluate(async () => {
      const { default: refresh } = await import('/@react-refresh')
      refresh.injectIntoGlobalHook(window)
      window.$RefreshReg$ = () => {}
      window.$RefreshSig$ = () => type => type
      window.__vite_plugin_react_preamble_installed__ = true
    })
  await page.evaluate(async path => {
    const state = (window.clipScenario = {
      transcriptions: 0,
      requests: [],
      saved: [],
      applied: [],
      connections: [],
      usage: 0,
      cancellations: 0,
    })
    let pending
    window.__TAURI_INTERNALS__ = {
      async invoke(command, args) {
        if (command === 'assistant_manage_usage') {
          if (!state.usage++) throw new Error('Usage settings could not open.')
          return
        }
        if (command === 'assistant_cancel') {
          state.cancellations++
          pending?.([])
          return
        }
        if (command !== 'assistant_plan') throw new Error('Unexpected command ' + command)
        state.requests.push(args)
        if (state.requests.length === 1)
          throw new Error('ChatGPT usage limit reached. Manage usage in ChatGPT settings.')
        if (state.requests.length === 3)
          return new Promise(resolve => {
            pending = resolve
          })
        return [
          { title: 'Hook', start: 0, end: 1, reason: 'Opening' },
          { title: 'Outcome', start: 2, end: 3, reason: 'Results' },
          { title: 'Out of bounds', start: 8, end: 9, reason: 'Invalid' },
        ]
      },
    }
    await import(path)
  }, fixture)
  const button = name => page.getByRole('button', { name, exact: true })
  const click = name => button(name).click()
  const state = () => page.evaluate(() => window.clipScenario)
  await click('Transcript')
  assert.equal((await state()).transcriptions, 0)
  await click('Transcribe')
  await click('Cancel')
  assert.equal(await page.locator('.cp-row').count(), 0)
  await click('Transcribe')
  await page.locator('.cp-row').last().waitFor()
  assert.equal(await page.locator('.cp-row').count(), 2)
  await click('AI edit')
  await page.getByText('Using ChatGPT plan').waitFor()
  const instruction = 'Keep the opening and outcome'
  await page.getByLabel('Editing request').fill(instruction)
  assert.equal((await state()).requests.length, 0)
  await click('Find highlights')
  await page.locator('.cp-limited').waitFor()
  assert.match(await button('Manage usage').getAttribute('class'), /primary/)
  assert.doesNotMatch(await button('Find highlights').getAttribute('class'), /primary/)
  await click('Manage usage')
  await page.getByText('Usage settings could not open.').waitFor()
  await click('Manage usage')
  await page.waitForFunction(() => window.clipScenario.usage === 2)
  await click('Find highlights')
  await page.locator('.cp-pick').first().waitFor()
  assert.equal(await page.locator('.cp-pick').count(), 2)
  const review = await state()
  assert.equal(review.applied.length + review.saved.length, 0)
  assert.deepEqual(review.requests[1], {
    instruction,
    cues: [
      { start: 0.25, end: 0.75, text: 'First scene' },
      { start: 2, end: 3, text: 'Second scene' },
    ],
  })
  await page.getByLabel('Include transcript as captions').check()
  await button('Save clip').first().click()
  await button('Saved').waitFor()
  await click('Join highlights')
  const result = await state()
  assert.equal(result.saved.length, 1)
  assert.equal(result.saved[0].captions.length, 1)
  assert.deepEqual(
    result.applied[0].clips.map(c => [c.start, c.end, c.speed]),
    [
      [6, 8, 2],
      [1, 2, 1],
    ],
  )
  assert.deepEqual(
    result.applied[0].captions.map(c => [c.start, c.end]),
    [
      [0.25, 0.75],
      [1, 2],
    ],
  )
  assert.equal(result.applied[0].annotations[0].type, 'redact')
  await click('Find highlights')
  await page.waitForFunction(() => window.clipScenario.requests.length === 3)
  await click('Cancel')
  await page.waitForFunction(() => window.clipScenario.cancellations === 1)
  assert.equal(
    await page.locator('.cp-pick').count(),
    2,
    'Cancelled requests must leave reviewed cuts intact',
  )
  await page.evaluate(() => window.renderClipScenario(false))
  await page.getByLabel('Clip name').waitFor()
  await click('Transcript')
  await click('Save to cloud')
  await click('AI edit')
  await click('Connect')
  assert.deepEqual((await state()).connections, ['transcribe', 'edit'])
  assert.deepEqual(errors, [])
  console.log('Verified review, provider limits, consent boundaries and joined edits using local fixtures.')
} finally {
  await browser?.close()
  await vite?.close()
  await rm(dir, { recursive: true, force: true })
}
