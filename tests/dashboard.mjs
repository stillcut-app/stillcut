import assert from 'node:assert/strict'
import AxeBuilder from '@axe-core/playwright'
import { session } from './page.mjs'
import { readFileSync } from 'node:fs'

await session(async ({ page, context, size, load, click, button, waitCanvas, shot, s }) => {
  const mod = page.locator('dialog[open]').last()
  const main = page.getByRole('main')
  const heading = main.locator('h1')
  const projects = page.locator('.files .file')
  const metadata = () =>
    page.evaluate(async () => {
      const db = await new Promise(r => {
        const req = indexedDB.open('stillcut-projects')
        req.onsuccess = () => r(req.result)
      })
      const read = store =>
        new Promise(r => {
          const req = db.transaction(store).objectStore(store).getAll()
          req.onsuccess = () => r(req.result)
        })
      const [list, sources, docs] = await Promise.all(['list', 'source', 'document'].map(read))
      db.close()
      return { list: list.map(({ thumb, ...meta }) => meta), sizes: sources.map(b => b.size), docs }
    })
  const overflow = async label => {
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    const problems = await page.evaluate(() =>
      [
        document.documentElement,
        ...document.querySelectorAll(
          '.sc-workspace, .lib-top,.lib-menu,.lib-body,.lib-caption,.quick-launch,.lib-tools,.dialog-heading,dialog[open],.lib-filter,.batch-actions,.dash-templates,.project-sections',
        ),
      ]
        .filter(
          el =>
            el.clientWidth > 0 &&
            el.scrollWidth - el.clientWidth > 2 &&
            getComputedStyle(el).overflowX !== 'auto',
        )
        .map(el => [el.className || el.localName, el.scrollWidth - el.clientWidth]),
    )
    assert.deepEqual(problems, [], label + ' fits')
  }
  async function audit(name) {
    if (!process.env.STILLCUT_AUDIT) return
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    const issues = violations.map(v => [
      name,
      v.id,
      v.nodes.slice(0, 4).map(n => n.target + ' ' + n.failureSummary?.slice(0, 160)),
    ])
    if (issues.length) console.log(JSON.stringify(issues))
    if (process.env.STILLCUT_AUDIT === 'strict') assert.deepEqual(issues, [])
  }
  const done = async () => {
    await waitCanvas()
    await click('Done')
    await heading.waitFor()
  }
  await load('/app', '.quick-launch')
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.starter-image img')].length === 3 &&
      [...document.querySelectorAll('.starter-image img')].every(i => i.naturalWidth > 0),
  )
  await audit('empty')
  for (const [w, h] of [
    [1440, 900],
    [1024, 728],
    [861, 567],
    [860, 720],
    [720, 470],
    [630, 805],
    [391, 850],
    [320, 568],
  ]) {
    await size(w, h)
    await overflow('home at ' + w)
    await shot('home-' + w)
  }
  await audit('small home')
  await click('Collections')
  await mod.getByText('New collection').waitFor()
  await overflow('folders on mobile')
  await page.keyboard.press('Escape')
  await size(1366, 800)
  await click('Collapse sidebar')
  await button('Expand sidebar').waitFor()
  await audit('narrow')
  await shot('collapsed')
  await page.reload()
  await click('Expand sidebar')
  await page.keyboard.press('Control+k')
  const finder = page.getByRole('combobox', { name: 'Find projects and actions' })
  await finder.fill('canvas')
  await audit('finder')
  await page.keyboard.press('Enter')
  await button('Create canvas').waitFor()
  await click('1:1', mod)
  await click('Mint', mod)
  await page.getByLabel('Width in px').fill('880')
  await click('Swap dimensions', mod)
  await shot('dimensions')
  await click('Create canvas', mod)
  await waitCanvas()
  await page.getByLabel('Project name').fill('Workshop notes')
  await click('Done')
  await projects.first().waitFor()
  let stored = await metadata()
  assert.equal(stored.list.length, 1)
  assert.equal(stored.list[0].width, 1080)
  assert.equal(stored.list[0].height, 880)
  await click('Templates')
  await page.locator('.starter-grid').waitFor()
  await audit('templates')
  await shot('templates')
  for (const label of ['Static', 'Motion']) {
    await click(label, main)
    assert.equal(await page.locator('.starter-grid article').count(), 3)
  }
  await click('All templates')
  const templates = [
    'Browser walkthrough',
    'Product spotlight',
    'Annotated guide',
    'Click tutorial',
    'Social card',
    'Launch title',
  ]
  for (const [index, name] of templates.entries()) {
    await click('Use ' + name)
    await waitCanvas()
    await shot('example-' + index)
    await done()
  }
  const chooser = page.waitForEvent('filechooser')
  await click('Use my image in Product spotlight')
  await (
    await chooser
  ).setFiles({
    name: 'My image.png',
    mimeType: 'image/png',
    buffer: readFileSync('web/public/icon-512.png'),
  })
  await done()
  await click('Projects')
  await page.locator('.file').nth(7).waitFor()
  await shot('populated')
  stored = await metadata()
  const added = stored.list.findIndex(p => p.title === 'My image')
  // The actual source bytes stay unchanged. Library dimensions describe
  // the new 16:9 composition including the 48/1280 browser header.
  assert.equal(stored.sizes[added], readFileSync('web/public/icon-512.png').length)
  assert.equal(stored.list[added].width, Math.round(((512 + (512 * 48) / 1280) * 16) / 9))
  assert.equal(stored.docs[added].doc.browserBrand, 'helium')
  assert.equal(stored.docs[added].doc.frameTitle, '')
  const originals = stored.sizes
  await click('Select projects')
  await click('Select all')
  await click('Add tags')
  await mod.getByLabel('Tags, separated by commas').fill('Demo, #Review, Demo')
  await click('Add tags', mod)
  await page.locator('.file-tags').nth(7).waitFor()
  await click('Select projects')
  await click('Select all')
  await click('Add to favorites')
  await page.locator('.is-star').nth(7).waitFor()
  assert.equal((await metadata()).list.filter(p => p.star && p.tags.length === 2).length, 8)
  await click('Select projects')
  await click('Select all')
  await shot('selected')
  await size(320, 680)
  await shot('selected-small')
  await overflow('mobile selection')
  await size(1366, 800)
  await click('Add to collection')
  await mod.getByLabel('Collection name').fill('Client work')
  await click('Violet')
  await click('Create collection', mod)
  await heading.getByText('Client work').waitFor()
  assert.equal(await projects.count(), 8)
  await shot('collection')
  await audit('collection')
  await click('New collection')
  await mod.getByLabel('Collection name').fill(' CLIENT work ')
  await click('Create collection', mod)
  await page.getByText(/already have a collection/).waitFor()
  await click('Cancel', mod)
  await click('Edit collection')
  await mod.getByLabel('Collection name').fill('Campaign')
  await click('Save changes', mod)
  await heading.getByText('Campaign').waitFor()
  await click('Select projects')
  await click('Select Workshop notes')
  await click('Remove from collection')
  await page.getByText('Removed from collection', { exact: true }).waitFor()
  assert.equal(await projects.count(), 7)
  await click('Add projects')
  await mod.getByRole('checkbox', { name: 'Workshop notes' }).check()
  await click('Add 1')
  await projects.nth(7).waitFor()
  await page.reload()
  await click('Campaign')
  await projects.nth(7).waitFor()
  await click('List view')
  await page.locator('.files.list').waitFor()
  await shot('list')
  await click('Quick find')
  await finder.fill('review work')
  assert.equal(await mod.getByRole('option').count(), 1)
  await shot('search')
  await page.keyboard.press('Enter')
  await waitCanvas()
  assert.equal(await page.getByLabel('Project name').inputValue(), 'Workshop notes')
  await done()
  await heading.getByText('Campaign').waitFor()
  const second = await context.newPage()
  try {
    await second.goto(s.origin + '/app')
    await second.getByRole('button', { name: 'Campaign', exact: true }).click()
    await second.getByRole('button', { name: 'Edit collection' }).click()
    await second.getByLabel('Collection name').fill('Next campaign')
    await second.getByRole('button', { name: 'Save changes' }).click()
    await heading.getByText('Next campaign').waitFor()
  } finally {
    await second.close()
  }
  await click('Delete collection')
  await click('Delete collection', mod)
  await heading.getByText('Your projects').waitFor()
  assert.equal(await projects.count(), 8)
  assert.deepEqual((await metadata()).sizes, originals, 'organizing must not rewrite source data')
  await size(375, 780)
  await overflow('small list')
  await shot('list-small')
  console.log(
    'Dashboard checked six editable starters, custom template, canvas, collections, multi-edit, navigation and local recovery',
  )
})
