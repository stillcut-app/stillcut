// All API calls and persistence requests are isolated from the real browser and server.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { session } from './page.mjs'

async function check({ page, context, s: { origin }, shot }) {
  const mb = 1024 ** 2
  let used = 472 * mb
  await context.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    const json =
      path === '/api/config'
        ? {
            origin,
            version: '1.0.0',
            limit: 32 * mb,
            seconds: 1800,
            libraryLimit: 2048 * mb,
            maxItems: 500,
            downloads: [],
          }
        : path === '/api/library'
          ? {
              devices: [{ current: true, id: 'temporary', name: 'Test device', created: 1735689600 }],
              items: [],
              used,
            }
          : []
    return route.fulfill({ json })
  })
  await context.addInitScript(() => {
    window.testRequests = 0
    if (location.search.includes('estimate')) return
    const failing = location.search.includes('blocked')
    if (failing) {
      localStorage.setItem('sc-library-display', '{"density":42,"showTags":"false"}')
      const set = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key === 'sc-library-display') throw new DOMException('Denied', 'SecurityError')
        return set.call(this, key, value)
      }
    }
    Object.defineProperty(navigator, 'storage', {
      value: {
        estimate: async () => {
          if (failing) throw new DOMException('Unavailable')
          return { usage: 230 * 1024 ** 2, quota: 1024 ** 3 }
        },
        persisted: async () => window.testRequests > 1,
        persist: failing ? undefined : async () => ++window.testRequests > 1,
      },
    })
  })
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  const button = name => settings.getByRole('button', { name, exact: true })
  const toggle = name => settings.getByRole('switch', { name, exact: true })
  const url = origin + '/app/settings'
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await button('Protect projects').waitFor()
  await page.evaluate(() => document.fonts.ready)
  const meter = name => settings.getByRole('meter', { name })
  await settings.getByText('472.0 MB').waitFor()
  assert.equal(await meter('Local storage').getAttribute('aria-valuenow'), String(230 * mb))
  assert.equal(await meter('Server storage').getAttribute('aria-valuenow'), String(used))
  assert.equal(await page.evaluate(() => window.testRequests), 0)
  assert.equal(await page.locator('.dash-link-local').getAttribute('data-count'), '0')
  await shot('settings-general')
  used = 810 * mb
  await button('Refresh storage').click()
  await settings.getByText('810.0 MB').waitFor()
  await button('Protect projects').click()
  await settings.getByText('Your browser declined', { exact: false }).waitFor()
  await button('Try again').click()
  await settings.getByText('Persistent storage enabled').waitFor()
  assert.equal(await page.evaluate(() => window.testRequests), 2)
  await button('Server').click()
  await settings.getByText('30 min').waitFor()
  await shot('settings-server')
  await button('Devices').click()
  await shot('settings-devices')
  await button('General').click()

  const other = await context.newPage()
  other.setDefaultTimeout(7500)
  try {
    await other.goto(url, { waitUntil: 'domcontentloaded' })
    await other.getByRole('button', { name: 'Comfortable', pressed: true }).waitFor()
    await button('Compact').click()
    await toggle('Show sidebar counts').press('Space')
    assert.equal(await page.locator('.sc-workspace').getAttribute('data-density'), 'compact')
    assert.equal(await page.locator('.dash-link-local').getAttribute('data-count'), null)
    await other.getByRole('button', { name: 'Compact', pressed: true }).waitFor()
    await other.getByRole('switch', { name: 'Show sidebar counts', checked: false }).waitFor()
    await other.getByRole('switch', { name: 'Show project tags' }).click()
    await settings.getByRole('switch', { name: 'Show project tags', checked: false }).waitFor()
  } finally {
    await other.close()
  }
  await settings.getByLabel('Appearance').selectOption('dark')
  await shot('settings-compact')
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await settings.getByRole('button', { name: 'Compact', pressed: true }).waitFor()
  assert.equal(await toggle('Show sidebar counts').getAttribute('aria-checked'), 'false')
  assert.equal(await toggle('Show project tags').getAttribute('aria-checked'), 'false')
  await button('Reset display').click()
  assert.equal(await settings.getByLabel('Appearance').inputValue(), 'light')
  assert.equal(await toggle('Show project tags').getAttribute('aria-checked'), 'true')
  await button('Customize').click()
  await page.getByRole('dialog', { name: 'Capture defaults' }).waitFor()
  await page.keyboard.press('Escape')
  await settings.waitFor()
  assert(await button('Customize').evaluate(el => el === document.activeElement))
  await button('Server').click()
  await button('General').click()

  for (const [width, height] of [
    [390, 820],
    [320, 570],
    [670, 370],
  ]) {
    await page.setViewportSize({ width, height })
    await shot('settings-' + width)
    for (const name of ['General', 'Server', 'Devices', 'Integrations']) {
      await button(name).click()
      if (name === 'Integrations') await settings.locator('.integrations').waitFor()
      if (name === 'Server') await settings.getByText('30 min').waitFor()
      assert(
        await settings.locator('.settings-rows').evaluate(el => el.scrollWidth <= el.clientWidth + 1),
        name + ' overflow at ' + width,
      )
      assert(
        await settings.evaluate(
          el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
        ),
        'dialog overflow at ' + width,
      )
    }
    await button('General').click()
    await toggle('Auto-upload').scrollIntoViewIfNeeded()
    assert.equal(await toggle('Auto-upload').getAttribute('aria-checked'), 'false')
    await button('Server').click()
    await button('General').click()
    assert.equal(await settings.locator('.settings-rows').evaluate(el => el.scrollTop), 0)
  }
  await page.goto(url + '?blocked', { waitUntil: 'domcontentloaded' })
  await settings.getByText('Storage estimate unavailable').waitFor()
  assert.equal(await button('Protect projects').count(), 0)
  assert.equal(await toggle('Show project tags').getAttribute('aria-checked'), 'true')
  await button('Compact').click()
  await settings.getByText('Display changes will only last', { exact: false }).waitFor()
  await button('Devices').click()
  await button('General').click()
  assert.equal(await button('Compact').getAttribute('aria-pressed'), 'true')
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })

  // Use real browser storage for this final pass. Seed a tiny local screenshot
  // in this isolated context, without requesting persistence permission.
  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('stillcut-projects', 1)
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction(['list', 'source', 'document'], 'readwrite')
          const thumb = document.createElement('canvas').toDataURL()
          const id = 'prefs-fixture'
          tx.objectStore('list').put(
            {
              id,
              thumb,
              title: 'Temporary project',
              tags: ['demo'],
              star: false,
              video: false,
              width: 300,
              height: 150,
              seconds: 0,
              created: 1735689600,
              updated: 1735689600,
            },
            id,
          )
          tx.objectStore('source').put(thumb, id)
          tx.objectStore('document').put({ mode: 'static' }, id)
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.onabort = () => reject(tx.error)
        }
      }),
  )
  await page.setViewportSize({ width: 1280, height: 780 })
  await page.goto(url + '?estimate', { waitUntil: 'domcontentloaded' })
  const projectTag = page.locator('.file-tags').getByText('#demo')
  await projectTag.waitFor({ state: 'attached' })
  await toggle('Show project tags').click()
  await projectTag.waitFor({ state: 'detached' })
  await toggle('Show project tags').click()
  await projectTag.waitFor({ state: 'attached' })
  const usage = await page.evaluate(async () => {
    const result = await navigator.storage?.estimate?.().catch(() => undefined)
    return result?.quota && result?.usage !== undefined
  })
  if (usage) {
    assert(Number(await meter('Local storage').getAttribute('aria-valuemax')) > 0)
    assert(Number(await meter('Local storage').getAttribute('aria-valuenow')) >= 0)
  }
  await shot('settings-browser')
  console.log(
    'Checked display settings, tab sync, quota, storage consent, session fallback and narrow layouts.',
  )
}

if (process.env.STILLCUT_DEV) {
  const origin = new URL(process.env.STILLCUT_DEV).origin
  assert.equal(new URL(origin).hostname, '127.0.0.1')
  const browser = await chromium.launch({
    channel: existsSync('/Applications/Google Chrome.app') ? 'chrome' : undefined,
  })
  try {
    const context = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block' })
    // Keep an unrelated live-reload event out of this isolated proof.
    await context.routeWebSocket(/^ws:\/\/127\.0\.0\.1.*$/, () => {})
    const page = await context.newPage()
    const errors = []
    page.setDefaultTimeout(7500)
    page.on('pageerror', e => errors.push(e.message))
    const out = process.env.STILLCUT_SCREENSHOTS
    if (out) mkdirSync(out, { recursive: true })
    const shot = async name => {
      if (out) await page.screenshot({ path: join(out, name + '.png'), animations: 'disabled' })
    }
    try {
      await check({ page, context, shot, s: { origin } })
      assert.deepEqual(errors, [])
    } catch (error) {
      await shot('settings-failure')
      if (errors.length) console.error(errors)
      throw error
    }
  } finally {
    await browser.close()
  }
} else await session(check, {}, { serviceWorkers: 'block' })
