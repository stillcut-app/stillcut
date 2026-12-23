import assert from 'node:assert/strict'
import { Resvg } from '@resvg/resvg-js'
import { session } from './page.mjs'

// Bundled demo and generated image only. Keep the look database in the test profile.
await session(async ({ page, load, click, button, waitCanvas, shot, size }) => {
  const rail = page.locator('.ins-rail')
  const pane = page.locator('.ins-scroll')
  const gallery = pane.locator('.looks-picker')
  const editor = page.locator('dialog.look-dialog[open]')
  const open = () => click('Looks', pane)
  const back = () => click('Back to background', gallery)
  const apply = async name => {
    const choice = button('Apply ' + name + ' look', gallery)
    await choice.click()
    await choice.and(page.locator('[aria-pressed=true]')).waitFor()
  }
  const save = async name => {
    await click('Save look', gallery)
    await editor.getByLabel('Look name').fill(name)
    await click('Save look', editor)
    await editor.waitFor({ state: 'hidden' })
    await button('Edit ' + name + ' look', gallery).waitFor()
  }
  const storage = () =>
    page.evaluate(async () => {
      const read = request =>
        new Promise((ok, fail) => {
          request.onsuccess = () => ok(request.result)
          request.onerror = () => fail(request.error)
        })
      const db = await read(indexedDB.open('stillcut-looks'))
      try {
        const tx = db.transaction(['looks', 'images'])
        const [rows, count] = await Promise.all([
          read(tx.objectStore('looks').getAll()),
          read(tx.objectStore('images').count()),
        ])
        return { rows: rows.map(({ name, appearance, custom }) => ({ name, appearance, custom })), count }
      } finally {
        db.close()
      }
    })

  await load('/app?demo', '.tl-head')
  await waitCanvas()
  assert.equal(await button('Background', pane).getAttribute('aria-expanded'), 'true')
  assert.equal(await pane.locator('.walls button').count(), 6)
  assert.equal(await button('Glacier wallpaper').getAttribute('aria-pressed'), 'true')
  await open()
  await page.waitForFunction(() => document.querySelectorAll('.looks-grid img').length === 6)
  await shot('looks')
  await apply('Mist')
  await back()
  await click('Frame and shadow', rail)
  assert.equal(await button('Mac', pane).getAttribute('aria-pressed'), 'true')
  assert.equal(await page.getByLabel('Frame title').inputValue(), 'offtrail.example')
  await click('Undo', page.locator('.tl-tools'))
  assert.equal(await button('Browser', pane).getAttribute('aria-pressed'), 'true')
  await click('Background', rail)
  assert.equal(await button('Glacier wallpaper').getAttribute('aria-pressed'), 'true')
  await click('Redo', page.locator('.tl-tools'))
  await open()
  assert.equal(await button('Apply Mist look').getAttribute('aria-pressed'), 'true')
  await save('Review')
  await apply('Clay')
  await click('Edit Review look', gallery)
  await editor.getByLabel('Look name').fill('mist')
  assert(await button('Update look', editor).isDisabled(), 'bundled names are reserved')
  await editor.getByLabel('Look name').fill('Review 2')
  await editor.getByLabel('Replace with current settings').check()
  await click('Update look', editor)
  await editor.waitFor({ state: 'hidden' })
  await apply('Plain')
  await apply('Review 2')
  await back()
  assert.equal(await pane.getByLabel('Padding value').inputValue(), '12')
  assert.equal(await pane.getByLabel('Radius value').inputValue(), '45')

  const buffer = new Resvg(
    '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40"><rect width="60" height="40" fill="#438a7e"/></svg>',
    { font: { loadSystemFonts: false } },
  )
    .render()
    .asPng()
  await pane
    .locator('.fill-choices input[type=file]')
    .setInputFiles({ name: 'Lake.png', mimeType: 'image/png', buffer })
  await button('Choose image').waitFor()
  await open()
  await save('Photo')
  await back()
  await click('Color', pane)
  await open()
  await save('Matte')
  const saved = await storage()
  assert.equal(saved.count, 1, 'inactive custom backgrounds are excluded')
  assert.equal(saved.rows.length, 3)
  for (const { name, appearance, custom } of saved.rows) {
    assert.deepEqual(Object.keys(appearance).sort(), [
      'background',
      'border',
      'borderColor',
      ...(appearance.frame === 'browser' && appearance.browserBrand ? ['browserBrand', 'browserDark'] : []),
      'frame',
      'padding',
      'radius',
      'shadow',
    ])
    assert.equal(custom, name === 'Photo')
    assert.equal(appearance.background.image, undefined)
  }
  await click('Done')
  await page.locator('.file').first().waitFor()
  await load('/app?demo', '.tl-head')
  await waitCanvas()
  await open()
  await apply('Photo')
  await back()
  await button('Choose image').waitFor()
  await open()
  await click('Edit Photo look', gallery)
  await click('Delete look', editor)
  await click('Delete look', page.getByRole('dialog', { name: 'Delete look?', exact: true }))
  await editor.waitFor({ state: 'hidden' })
  assert.equal((await storage()).count, 0)
  await back()
  await button('Choose image').waitFor()
  await size(390, 844)
  await click('Background', rail)
  await open()
  await shot('looks-mobile')
  assert(await pane.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'no sideways scroll')
  await apply('Summit')
  await back()
  assert.equal(await button('Summit wallpaper').getAttribute('aria-pressed'), 'true')
})
