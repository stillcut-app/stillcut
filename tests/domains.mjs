// One server with two origins, as in the Compose configuration. Keep a
// separate browser cookie jar and storage namespace for each origin.
import { session } from './page.mjs'
import assert from 'node:assert/strict'
const dashboard = origin => origin.replace('127.0.0.1', 'localhost')
await session(
  async ({ load, button, page, click, s, context, waitCanvas }) => {
    const publicOrigin = s.origin,
      web = dashboard(publicOrigin)
    await load('/docs/storage', '.guide-layout')
    await page.waitForFunction(
      origin => document.querySelector('.site-access a').href === origin + '/app',
      web,
    )
    const snippets = await page.locator('.code-sample pre').allTextContents()
    const origins = JSON.parse(snippets[1])[0].AllowedOrigins
    assert.deepEqual(origins, [web, publicOrigin])
    await load('/', '.area-guide')
    await page.waitForFunction(base => document.querySelector('.site-access a').href.startsWith(base), web)
    await page.locator('.selection-picture').press('Shift+ArrowLeft')
    await page.locator('.edit-link').click()
    await waitCanvas()
    assert.equal(new URL(page.url()).origin, web)
    assert.equal(await page.getByLabel('Project name').inputValue(), 'Summit crossing')
    await click('Save to cloud')
    const modal = page.locator('dialog[open]').last()
    await click('Save to cloud', modal)
    await button('Cloud settings').waitFor()
    const projects = await page.evaluate(() => fetch('/api/projects').then(r => r.json()))
    assert.equal(projects.length, 1)
    assert.equal(projects[0].title, 'Summit crossing')
    await click('Done')
    await page.locator('.lib-body').waitFor()
    const names = await context.cookies(publicOrigin)
    assert(!names.some(c => c.name.includes('stillcut')))
    const publicRead = await context.request.get(publicOrigin + '/api/projects')
    assert.equal(publicRead.status(), 401)
    const privateRead = await context.request.get(web + '/api/projects')
    assert.equal(privateRead.status(), 200)
    await load('/#editor', '.demo-window canvas[aria-label="Project preview"]')
    await waitCanvas()
    await page.getByLabel('Project name').fill('Review from website')
    await click('Export options')
    const pending = page.waitForEvent('popup')
    await click('Open dashboard to share')
    const popup = await pending
    try {
      await popup.locator('canvas[aria-label="Project preview"]').waitFor({ timeout: 15000 })
      assert.equal(new URL(popup.url()).origin, web)
      assert.equal(await popup.getByLabel('Project name').inputValue(), 'Review from website')
      assert(await popup.evaluate(() => window.opener === null))
      await button('Done', popup).click()
      await popup.locator('.lib-body').waitFor()
      assert.equal((await context.request.get(web + '/api/uploads')).status(), 200)
    } finally {
      await popup.close()
    }
    assert.equal(context.pages().length, 1)
    console.log(
      'Split origins verified. Public pages, dashboard sessions, fragment transfer, project save and edited sample handoff passed.',
    )
  },
  origin => ({ STILLCUT_WEB_ORIGIN: dashboard(origin) }),
)
