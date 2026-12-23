// Load all Storybook fixtures together in a fresh headless context. This never
// grants device access or asks the operating system to pick a display.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { readFileSync, existsSync } from 'node:fs'
import { preview } from 'vite'
const entries = JSON.parse(readFileSync('workshop/dist/index.json', 'utf8')).entries
const server = await preview({
  configFile: false,
  root: 'workshop',
  build: { outDir: 'dist' },
  preview: { host: '127.0.0.1', port: 0, open: false },
  logLevel: 'error',
})
const base = server.resolvedUrls.local[0]
let browser
try {
  browser = await chromium.launch({
    channel:
      process.env.STILLCUT_BROWSER === 'chrome' || existsSync('/Applications/Google Chrome.app')
        ? 'chrome'
        : undefined,
    headless: true,
  })
  const page = await browser.newPage({ viewport: { width: 1366, height: 800 } })
  await page.addInitScript(() => {
    if (navigator.mediaDevices)
      for (const method of ['getUserMedia', 'getDisplayMedia']) {
        Object.defineProperty(navigator.mediaDevices, method, {
          value: () => Promise.reject(new Error('Device unavailable in a workshop check')),
        })
      }
  })
  await page.route('**/*', route =>
    route.request().url().startsWith(base) ? route.continue() : route.abort(),
  )
  const errors = []
  page.setDefaultTimeout(12000)
  page.on('pageerror', e => errors.push(e.message))
  let count = 0
  for (const [id, entry] of Object.entries(entries)) {
    if (entry.type !== 'story') continue
    const dark = id.endsWith('--static') || id.endsWith('--auto-upload')
    await page.goto(
      base + 'iframe.html?viewMode=story&id=' + id + '&globals=appearance:' + (dark ? 'dark' : 'light'),
    )
    const main = page.locator('#storybook-root')
    const ready = id.startsWith('capture-')
      ? '.cr-launch'
      : id.startsWith('library-')
        ? '.lib-caption'
        : id.startsWith('editor-')
          ? 'canvas[aria-label="Project preview"]'
          : '.sc-options'
    await main.locator(ready).first().waitFor()
    if (dark) assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark')
    if (id.endsWith('--link')) {
      await main.getByRole('switch').click()
      assert.equal(await main.getByRole('switch').getAttribute('aria-checked'), 'true')
      await main.getByRole('button', { name: 'Review', exact: true }).click()
      await page.locator('dialog[open]').waitFor()
      await page.keyboard.press('Escape')
    }
    if (id.endsWith('--motion')) {
      await main.getByRole('button', { name: 'Static', exact: true }).click()
      await main.locator('.st-static').waitFor()
    }
    count++
    console.log(id)
  }
  assert(count >= 8)
  assert.deepEqual(errors, [])
  console.log('Passed', count, 'interactive UI fixtures.')
} finally {
  await browser?.close()
  await server.close()
}
