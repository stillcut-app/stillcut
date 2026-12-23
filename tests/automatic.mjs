// Production UI + server. All media comes from a 640 × 360 canvas in an isolated
// profile. No system devices, user files, or clipboard permissions are involved.
import assert from 'node:assert/strict'
import { session } from './page.mjs'
await session(async ({ load, waitCanvas, page, s, click, context, shot, runtime }) => {
  await context.addInitScript(() => {
    const fake = async () => {
      const c = document.createElement('canvas')
      c.width = 640
      c.height = 360
      const g = c.getContext('2d')
      let i = 0
      function draw() {
        g.fillStyle = '#1537a4'
        g.fillRect(0, 0, 640, 360)
        g.fillStyle = 'white'
        g.fillRect((i++ * 3) % 600, 40, 40, 40)
      }
      draw()
      const stream = c.captureStream(24)
      const tick = setInterval(() => {
        if (!stream.active) {
          clearInterval(tick)
          return
        }
        draw()
      }, 40)
      window.testStream = stream
      return stream
    }
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getDisplayMedia: fake,
        getUserMedia: () => Promise.reject(new Error('Unexpected input')),
        enumerateDevices: async () => [],
        addEventListener() {},
        removeEventListener() {},
      },
    })
    // Reproduce WKWebView's binary storage restriction for the first project.
    const real = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, ...args) {
      if (this.name === 'source' && value instanceof Blob) {
        window.rejectedBlob = true
        throw new DOMException('Error preparing Blob/File data to be stored in object store', 'UnknownError')
      }
      return real.call(this, value, ...args)
    }
  })
  const uploads = []
  page.on('request', req => {
    if (req.url().startsWith(s.origin + '/api/uploads?') && req.method() === 'POST') uploads.push(req.url())
  })
  const dialog = page.locator('dialog[open]').last()
  const capture = async (mode, hold = false) => {
    await load('/app?new=' + mode, '.cr-launch')
    await click('Display')
    if (mode === 'video') {
      if (hold)
        await page.evaluate(() => {
          const send = XMLHttpRequest.prototype.send
          XMLHttpRequest.prototype.send = function (body) {
            if (!(body instanceof Blob)) return send.call(this, body)
            XMLHttpRequest.prototype.send = send
            window.releaseUpload = () => send.call(this, body)
          }
        })
      await click('Record screen')
      await page.getByRole('button', { name: 'Stop', exact: true }).waitFor()
      await page.waitForTimeout(1250)
      await click('Stop')
    } else await click('Capture screen')
    await page.waitForFunction(() => window.testStream?.active === false)
  }
  async function checkLink(type, manual = false) {
    const value = page.getByLabel('Copy link value')
    await value.waitFor({ timeout: 30000 })
    const link = await value.inputValue()
    assert(link.startsWith(s.origin + '/m/'))
    if (type === 'video/mp4') {
      const notice = page.getByRole('complementary', { name: 'Recording link' })
      await notice
        .getByText(manual ? 'Recording uploaded · This computer only' : 'Link copied · This computer only', {
          exact: true,
        })
        .waitFor()
      assert.equal(await dialog.count(), 0, 'Showing a local recording link should not interrupt editing')
      assert(await page.getByRole('button', { name: 'Done', exact: true }).isEnabled())
      if (manual) {
        assert(await page.getByLabel('Project name').evaluate(input => input === document.activeElement))
        assert.equal(await page.evaluate(() => window.testCopied), undefined)
        await click('Copy link', notice)
      }
    }
    await page.waitForFunction(expected => window.testCopied === expected, link)
    const head = await context.request.head(link)
    assert.equal(head.status(), 200)
    assert.equal(head.headers()['content-type'], type)
    if (type === 'video/mp4') await click('Dismiss recording link')
    else await click('Done', dialog)
    return link
  }
  await load('/app/settings', 'dialog[open]')
  assert.equal(uploads.length, 0)
  await dialog.getByRole('switch', { name: 'Auto-upload' }).click()
  await click('Enable auto-upload', dialog)
  await dialog.getByRole('switch', { name: 'Copy direct link' }).click()
  await page.getByLabel('Default link expiry').selectOption('86400')
  await click('Close', dialog)
  await capture('image')
  await page.waitForFunction(() => window.rejectedBlob === true)
  const png = await checkLink('image/png')
  await page.locator('.file-image img').waitFor()
  await page.locator('.file-image').click()
  await waitCanvas()
  assert.equal(
    await page.evaluate(() => {
      const canvas = document.querySelector('.st-art canvas')
      return canvas.getContext('2d').getImageData(300, 150, 1, 1).data[2] > 130
    }),
    true,
  )
  await click('Delete local project')
  await click('Delete project', dialog)
  await page.locator('.quick-launch').waitFor()
  assert.equal(
    await page.evaluate(async () => {
      const db = await new Promise(r => {
        const req = indexedDB.open('stillcut-projects')
        req.onsuccess = () => r(req.result)
      })
      const count = await new Promise(r => {
        const req = db.transaction('source').objectStore('source').count()
        req.onsuccess = () => r(req.result)
      })
      db.close()
      return count
    }),
    0,
    'Deleting a project must also clear the fallback binary chunks',
  )
  assert.equal((await context.request.get(png)).status(), 200)
  console.log(
    'Auto-uploaded a real PNG, copied its direct URL, reopened a local binary fallback and deleted it independently.',
  )
  await click('Settings')
  await dialog.getByRole('switch', { name: 'Keep a local project' }).click()
  await click('Close', dialog)
  const canRecord = await page.evaluate(() => typeof MediaRecorder !== 'undefined')
  if (!canRecord) {
    // The Linux Playwright WebKit build can capture a canvas without exposing
    // a video recorder. Exercise its real import fallback and cancellation.
    await load('/app?new=video', '.cr-launch')
    const pending = page.waitForEvent('filechooser')
    await click('Choose a file')
    const chooser = await pending
    assert.match(await chooser.element().getAttribute('accept'), /video\/mp4/)
    await chooser.setFiles([])
    assert.equal(uploads.length, 1)
    console.log('MediaRecorder unavailable. Verified import and cancellation without an upload.')
  }
  await capture(canRecord ? 'video' : 'image', canRecord)
  if (canRecord) {
    await page.waitForFunction(() => !!window.releaseUpload)
    await waitCanvas()
    await page.getByRole('progressbar', { name: 'Upload progress' }).waitFor()
    assert.equal(await dialog.count(), 0, 'Uploading must not block editing after Stop')
    assert(await page.getByLabel('Project name').isEditable())
    for (const name of ['Done', 'Back to library', 'Delete local project', 'Share capture', 'Save to cloud'])
      assert(await page.getByRole('button', { name, exact: true }).isDisabled(), name)
    await shot('editing-during-upload')
    await page.evaluate(() => window.releaseUpload())
  }
  const next = await checkLink(canRecord ? 'video/mp4' : 'image/png')
  if (canRecord) {
    await waitCanvas()
    await click('Done')
    await page.locator('.quick-launch').waitFor()
  }
  assert.equal(await page.locator('.file').count(), 0)
  assert.equal(uploads.length, 2)
  assert(uploads.every(url => url.includes('ttl=86400')))
  const id = next.split('/').at(-2)
  const item = await (await context.request.get(s.origin + '/api/public/' + id)).json()
  assert.equal(item.video, canRecord)
  if (canRecord) assert(item.duration > 0.3)
  assert.equal(item.expires - item.created, 86400)
  console.log('Verified a 24h expiry and no local copy for', canRecord ? 'a recording.' : 'a screenshot.')
  if (canRecord) {
    await capture('video', true)
    await page.waitForFunction(() => !!window.releaseUpload)
    await waitCanvas()
    await page.getByLabel('Project name').fill('Edited before upload finished')
    await page.evaluate(() => {
      const write = navigator.clipboard.writeText
      navigator.clipboard.writeText = async () => {
        navigator.clipboard.writeText = write
        throw new DOMException('Denied', 'NotAllowedError')
      }
      window.releaseUpload()
    })
    await checkLink('video/mp4', true)
    await click('Done')
    await page.getByText('Edited before upload finished', { exact: true }).first().waitFor()
    await page.locator('.file-image').first().click()
    await waitCanvas()
    assert.equal(await page.getByLabel('Project name').inputValue(), 'Edited before upload finished')
    await click('Delete local project')
    await click('Delete project', dialog)
    await page.locator('.quick-launch').waitFor()
    assert.equal(uploads.length, 3)
    console.log('Edited during an automatic upload with retention off and reopened the edited recording.')
  }
  const expected = uploads.length + 1
  // Truncate only the next outbound binary, leaving the original in memory.
  // The actual server should reject it even with a service worker installed.
  await page.addInitScript(() => {
    const send = XMLHttpRequest.prototype.send
    XMLHttpRequest.prototype.send = function (body) {
      if (body instanceof Blob) {
        XMLHttpRequest.prototype.send = send
        return send.call(this, body.slice(0, 4))
      }
      return send.call(this, body)
    }
  })
  const failure = page.waitForResponse(r => r.url().startsWith(s.origin + '/api/uploads?'))
  await capture('image')
  assert.equal((await failure).status(), 422)
  await dialog.getByText(/Choose a readable PNG/).waitFor()
  await shot('recovery')
  await click('Keep in editor', dialog)
  await waitCanvas()
  await click('Done')
  await page.locator('.file-image').waitFor()
  assert.equal(uploads.length, expected, 'Recovering opens a project without retrying the upload')
  console.log('Recovered a failed automatic upload in the editor.')
  if (runtime === 'chrome') {
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
    const path = await page.evaluate(async png => {
      const content = await (await fetch(png)).blob()
      const form = new FormData()
      form.append('capture', content, 'original.png')
      const result = await fetch('/app/import', { method: 'POST', body: form })
      return result.url.slice(location.origin.length)
    }, png)
    assert.match(path, /^\/app\?import=[a-f0-9-]+$/)
    await load(path, '.st-art canvas')
    await waitCanvas()
    assert.equal(uploads.length, expected, 'Files received by Web Share Target are never auto-uploaded')
    assert.equal(
      await page.evaluate(async () => (await (await caches.open('stillcut-import')).keys()).length),
      0,
    )
    console.log('Share target imported an image locally and cleared the temporary cache.')
  }
})
