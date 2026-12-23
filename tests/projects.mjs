// Two editor windows share one temporary origin and a single browser process.
// All media is synthetic. Check the original, edit history and preview as one unit.
import assert from 'node:assert/strict'
import { session } from './page.mjs'
import { Resvg } from '@resvg/resvg-js'

await session(async ({ page, context, load, button, click, waitCanvas, shot }) => {
  await context.addInitScript(() => {
    const commit = IDBTransaction.prototype.commit
    if (!commit) return
    window.testCommits = 0
    // WebKit can reject a File asynchronously after put() returns. An explicit
    // commit while that request is pending can persist the other stores alone.
    const pending = new WeakSet()
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, ...keys) {
      const request = put.call(this, value, ...keys)
      if (this.name === 'source' && value instanceof Blob) {
        const tx = this.transaction
        pending.add(tx)
        const clear = () => pending.delete(tx)
        request.addEventListener('success', clear)
        request.addEventListener('error', clear)
      }
      return request
    }
    IDBTransaction.prototype.commit = function () {
      if (this.db.name === 'stillcut-projects' && this.mode === 'readwrite') window.testCommits++
      if (pending.has(this)) window.prematureCommit = true
      return commit.call(this)
    }
  })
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
        // A private WebKit profile can use one or more part keys per source.
        // Read by project id, and check the actual part sizes as well.
        const [list, sources, keys, docs, docKeys] = await Promise.all([
          read(tx.objectStore('list').getAll()),
          read(tx.objectStore('source').getAll()),
          read(tx.objectStore('source').getAllKeys()),
          read(tx.objectStore('document').getAll()),
          read(tx.objectStore('document').getAllKeys()),
        ])
        return list.map(item => {
          const source = sources[keys.indexOf(item.id)]
          if (source?.kind === 'chunks') {
            const parts = keys.flatMap((key, i) =>
              Array.isArray(key) && key[0] === item.id ? [sources[i]] : [],
            )
            if (
              parts.length !== source.count ||
              parts.reduce((n, part) => n + part.byteLength, 0) !== source.size
            )
              throw new Error('Stored recording parts do not match the project index.')
          }
          return {
            title: item.title,
            id: item.id,
            revision: item.revision,
            stored: source?.size,
            masked: !!docs[docKeys.indexOf(item.id)]?.doc?.annotations?.some(a => a.type === 'redact'),
          }
        })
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
  assert.equal(await page.evaluate(() => !!window.prematureCommit), false)
  assert.equal(before[0].stored, img.length)
  await page.reload()
  await open(page, 'Fresh')
  await waitCanvas()
  await done(page)
  const [clean] = await readAll()
  // The initial document can autosave before the first reload. Closing a
  // reopened project with no changes should not require an additional write.
  assert(clean.revision > 1, 'A saved project should get its first document revision.')
  assert.equal(clean.stored, img.length)
  const newTab = await context.newPage()
  const errors = []
  newTab.on('pageerror', e => errors.push(e.message))
  newTab.setDefaultTimeout(12000)
  try {
    await newTab.goto(page.url())
    await open(newTab, 'Fresh')
    await open(page, 'Fresh')
    const writes = await page.evaluate(() => window.testCommits)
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
    assert.equal(protectedItem.stored, img.length)
    assert(protectedItem.revision > clean.revision)
    if (writes !== undefined) {
      assert((await page.evaluate(() => window.testCommits)) > writes, 'Redaction commits a new revision.')
    }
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
  await click('Try again')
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
