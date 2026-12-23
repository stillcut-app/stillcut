import { session } from './page.mjs'
import { bucket } from './bucket.mjs'
import { fixture } from './instance.mjs'
import assert from 'node:assert/strict'
const store = await bucket()
try {
  await session(async ({ load, page, context, s, waitCanvas, click, button, shot, size }) => {
    const modal = page.locator('dialog[open]').last()
    const name = page.getByLabel('Project name')
    await load('/app', '.quick-launch')
    await shot('dashboard')
    await click('Settings')
    await click('Integrations', modal)
    await modal.getByText('API keys', { exact: true }).waitFor()
    await shot('integrations')
    await click('Set up MCP', modal)
    const setup = page.getByRole('dialog', { name: 'Set up MCP' })
    const example = await setup.getByLabel('MCP configuration example').inputValue()
    const { stillcut } = JSON.parse(example).mcpServers
    assert.equal(stillcut.command, 'node')
    assert.equal(stillcut.env.STILLCUT_MCP_WRITE, '0')
    assert.equal(stillcut.env.STILLCUT_MCP_KEY, undefined)
    assert.equal(stillcut.env.STILLCUT_MCP_ORIGIN, 'https://capture.example.org')
    assert(!example.includes(s.origin))
    const guide = 'https://github.com/stillcut-app/stillcut/blob/main/docs/mcp.md'
    assert.equal(await setup.getByRole('link', { name: 'Setup guide' }).getAttribute('href'), guide)
    await shot('mcp-setup')
    await click('Copy MCP config', setup)
    assert.equal(await page.evaluate(() => window.testCopied), example)
    await click('Close', setup)
    await click('New key', modal)
    await modal.getByLabel('Key name').fill('Shortcuts')
    await click('Create key', modal)
    const token = await modal.getByLabel('Copy key value').inputValue()
    assert(token.startsWith('sc_'))
    await click('I’ve saved it', modal)
    await click('Revoke Shortcuts', modal)
    await click('Revoke key', modal)
    await button('Revoke Shortcuts').waitFor({ state: 'hidden' })
    assert.equal(
      (await fetch(s.origin + '/api/uploads', { headers: { authorization: 'Bearer ' + token } })).status,
      401,
    )
    await click('Close', modal)
    const fixturePath = fixture(s.dir, 'mp4', 1, 3)
    await page.locator('input[type=file]').first().setInputFiles(fixturePath)
    await waitCanvas()
    await name.fill('Team review')
    await click('Save to cloud')
    assert((await modal.innerText()).includes('unedited original'))
    assert.equal(store.seen.length, 0)
    await shot('cloud-consent')
    await click('Save to cloud', modal)
    await modal.waitFor({ state: 'hidden' })
    await button('Cloud settings').waitFor()
    assert(store.seen.some(([method, path]) => method === 'PUT' && path.includes('staging')))
    const read = path => page.evaluate(p => fetch('/api/' + p).then(r => r.json()), path)
    assert.equal((await read('uploads')).length, 0)
    const [project] = await read('projects')
    assert.equal(project.revision, 2)
    assert.equal(project.title, 'Team review')
    await click('Done')
    await click('Cloud projects')
    await page.locator('.cloud-open img').waitFor()
    await shot('cloud')
    await size(375, 780)
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await shot('cloud-mobile')
    await click('Copy project ID for Team review')
    await page.getByText('Project ID copied', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.testCopied), project.id)
    await size(1366, 800)
    // Delete the local copy. Opening the private project now exercises the
    // binary download path and restores a fully editable timeline.
    await click('Projects')
    await click('Project details')
    await page.evaluate(() => {
      window.testCopied = ''
    })
    await click('Copy project ID', modal)
    assert.equal(await page.evaluate(() => window.testCopied), project.id)
    const del = modal.getByRole('button', { name: /delete/i }).first()
    await del.click()
    await page
      .locator('dialog[open]')
      .last()
      .getByRole('button', { name: /delete/i })
      .first()
      .click()
    await page.locator('.quick-launch').waitFor()
    await click('Cloud projects')
    await click('Open Team review')
    await waitCanvas()
    assert.equal(await name.inputValue(), 'Team review')
    assert(await page.locator('.tl-head').isVisible())
    await name.fill('Local changes')
    await page.evaluate(async id => {
      const response = await fetch('/api/projects/' + id, {
        method: 'PATCH',
        headers: { 'x-stillcut': '1', 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Different device', revision: 2 }),
      })
      if (response.status !== 200) throw new Error('Second device write failed')
    }, project.id)
    await click('Done')
    await modal.getByText(/newer version/).waitFor()
    await shot('cloud-conflict')
    await click('Save a cloud copy', modal)
    await page.locator('.cloud-open').first().waitFor()
    const both = await read('projects')
    assert.deepEqual(both.map(x => x.title).sort(), ['Different device', 'Local changes'])
    await click('Open Local changes')
    await waitCanvas()
    await name.fill('Synced version')
    await click('Done')
    await button('Open Synced version').waitFor()
    const synced = (await read('projects')).find(x => x.title === 'Synced version')
    assert.equal(synced.revision, 3)
    // Applying a private MCP edit invalidates the old preview. Refresh must
    // not retain a stale thumbnail from before a new cover or crop.
    const thumb = button('Open Synced version').locator('img')
    await thumb.waitFor()
    await page.evaluate(async id => {
      const path = '/api/projects/' + id
      const { revision, snapshot } = await fetch(path).then(r => r.json())
      const result = await fetch(path, {
        method: 'PATCH',
        headers: { 'x-stillcut': '1', 'content-type': 'application/json' },
        body: JSON.stringify({ revision, snapshot: { ...snapshot, thumb: '' } }),
      })
      if (!result.ok) throw new Error('Failed to clear stale cloud preview')
    }, synced.id)
    await click('Refresh')
    await thumb.waitFor({ state: 'detached' })
    await click('Delete Synced version')
    await click('Delete cloud project', modal)
    await button('Open Synced version').waitFor({ state: 'hidden' })
    assert.equal((await read('projects')).length, 1)
    assert.deepEqual(store.unexpected, [])
    assert.equal(context.pages().length, 1)
    await load('/docs/api', '#mcp')
    await page.locator('main[aria-busy="false"]').waitFor()
    await click('Copy MCP config')
    assert.equal(await page.evaluate(() => window.testCopied), example)
    assert.equal(await page.locator('a[href="' + guide + '"]').count(), 1)
    console.log(
      'MCP setup, project ID copy, private save, direct PUT, preview refresh, reopen, conflict recovery, key revoke and deletion passed',
    )
  }, store.config)
} finally {
  await store.close()
}
