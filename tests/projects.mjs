// Two editor windows share one temporary origin and a single browser process.
// All media is synthetic. Check the original, edit history and preview as one unit.
import assert from 'node:assert/strict'
import { session } from './page.mjs'
import { Resvg } from '@resvg/resvg-js'

await session(async ({ page, context, load, button, click, waitCanvas, shot }) => {
  const img = new Resvg(
    '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="360"><rect fill="#46ef51" width="600" height="360"/></svg>',
    { font: { loadSystemFonts: false } },
  )
    .render()
    .asPng()
  const file = (name = 'Fresh.png') =>
    page.locator('input[type=file]').first().setInputFiles({
      name,
      mimeType: 'image/png',
      buffer: img,
    })
  const readAll = () =>
    page.evaluate(async () => {
      const db = await new Promise((ok, no) => {
        const o = indexedDB.open('stillcut-projects')
        o.onsuccess = () => ok(o.result)
        o.onerror = () => no(o.error)
      })
      try {
        const tx = db.transaction(['list', 'source', 'document'])
        const read = req =>
          new Promise((ok, no) => {
            req.onsuccess = () => ok(req.result)
            req.onerror = () => no(req.error)
          })
        const [list, sources, docs] = await Promise.all(
          ['list', 'source', 'document'].map(name => read(tx.objectStore(name).getAll())),
        )
        return list.map((item, i) => ({
          title: item.title,
          id: item.id,
          revision: item.revision,
          stored: sources[i]?.size,
          masked: !!docs[i]?.doc?.annotations?.some(a => a.type === 'redact'),
        }))
      } finally {
        db.close()
      }
    })
  const open = async (target, name) => {
    await target.getByRole('button', { name: 'Open ' + name, exact: true }).click()
    await target.locator('.st-art canvas').waitFor()
  }
  const done = async target => {
    await click('Done', target)
    await target.locator('.files').waitFor()
  }
  await load('/app', '.quick-launch')
  await file()
  await waitCanvas()
  await click('Crop')
  await page.locator('.crop-box').waitFor()
  const before = await readAll()
  assert.equal(before.length, 1)
  assert.equal(before[0].stored, img.length)
  await page.reload()
  await open(page, 'Fresh')
  await waitCanvas()
  await done(page)
  const [clean] = await readAll()
  assert(clean.revision > 1, 'A saved project should get its first document revision.')
  const newTab = await context.newPage()
  const errors = []
  newTab.on('pageerror', e => errors.push(e.message))
  newTab.setDefaultTimeout(12000)
  try {
    await newTab.goto(page.url())
    await open(newTab, 'Fresh')
    await open(page, 'Fresh')
    const hide = button('Hide permanently on export').first()
    if (!(await hide.isVisible())) await click('Annotate')
    await hide.click()
    const r = await page.locator('.st-art canvas').boundingBox()
    await page.mouse.move(r.x + r.width * 0.22, r.y + r.height * 0.22)
    await page.mouse.down()
    await page.mouse.move(r.x + r.width * 0.78, r.y + r.height * 0.78, { steps: 2 })
    await page.mouse.up()
    await page.getByLabel('Project name').fill('Protected')
    await done(page)
    const [protectedItem] = await readAll()
    assert(protectedItem.masked)
    // An untouched stale editor must not overwrite edits just by closing.
    await done(newTab)
    assert.deepEqual((await readAll())[0], protectedItem)
    await open(newTab, 'Protected')
    await open(page, 'Protected')
    await newTab.getByLabel('Project name').fill('Second window')
    await done(newTab)
    await page.getByLabel('Project name').fill('Older window')
    await click('Done')
    await page.getByText(/another window/).waitFor()
    await shot('conflict')
    assert.equal((await readAll())[0].title, 'Second window')
    await click('Save a copy')
    await page.locator('.files').waitFor()
    const copies = await readAll()
    assert.deepEqual(copies.map(r => r.title).sort(), ['Older window copy', 'Second window'])
    assert(copies.every(r => r.masked && r.stored === img.length))
    // A remove in another window must not leave a phantom row with no source.
    await open(page, 'Second window')
    await open(newTab, 'Second window')
    await click('Delete local project', newTab)
    await click('Delete project', newTab.locator('dialog[open]'))
    await newTab.locator('.files').waitFor()
    await page.getByLabel('Project name').fill('Deleted')
    await click('Done')
    await page.getByText(/another window/).waitFor()
    await click('Close without saving')
    await page.locator('.files').waitFor()
    const rows = await readAll()
    assert.deepEqual(
      rows.map(r => r.title),
      ['Older window copy'],
    )
    await open(page, 'Older window copy')
    await waitCanvas()
    assert(
      await page
        .locator('.st-art canvas')
        .evaluate(c => c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data[1] < 180),
      'Recovered copy still has the mask.',
    )
    await done(page)
    assert.deepEqual(errors, [])
  } finally {
    await newTab.close()
  }

  const bad = Buffer.from('unsupported synthetic codec')
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({ name: 'Unsupported.mp4', mimeType: 'video/mp4', buffer: bad })
  await button('Save original').waitFor()
  await click('Back to library')
  await button('Open Unsupported').waitFor()
  assert(
    (await readAll()).some(row => row.stored === bad.length),
    'Original must survive a decoder error.',
  )
  console.log(
    'Verified reload during Crop, no-op close, concurrent redaction, save as copy, deletion and unreadable source recovery.',
  )
})
