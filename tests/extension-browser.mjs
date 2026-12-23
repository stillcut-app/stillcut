/**
 * Isolated Chromium profile, one synthetic local origin. The test-only manifest
 * pre-grants that origin so the runner never automates a browser permission
 * prompt. Capture, cleanup, download and import all run through real MV3 APIs.
 * Pass --production to import into an isolated copy of the bundled Rust app.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { cp, mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { server as productionServer } from './instance.mjs'
const production = process.argv.includes('--production')
const temp = await mkdtemp(join(tmpdir(), 'stillcut-extension-'))
const ext = join(temp, 'extension')
const root = fileURLToPath(new URL('../extension', import.meta.url))
const previews = process.env.STILLCUT_CAPTURE_PREVIEWS
const requests = []
const server = createServer((req, res) => {
  requests.push([req.method, req.url])
  res.setHeader('content-type', 'text/html;charset=utf-8')
  if (req.url === '/test') {
    res.end(`<!doctype html><meta charset="utf-8"><style>
    *{margin:0}body{height:2420px;background:#1ad270}
    body:before{content:"";position:absolute;top:320px;width:100%;height:90px;background:#ff7844}
    @media(prefers-color-scheme:dark){body{background:#3869ff}}
    </style><main>Private test page</main>`)
    return
  }
  if (req.url === '/app?import=extension') {
    res.end(`<!doctype html><meta charset="utf-8"><p>Waiting</p>
    <script>
      const nonce=location.hash.slice(1)
      if(/^[a-f0-9]{32}$/.test(nonce))addEventListener('message',async function accept(e){
        const {file}=e.data||{}
        if(e.source!==window || e.origin!==location.origin || e.data?.type!=='stillcut-extension-v1' ||
           e.data?.nonce!==nonce || !(file instanceof Blob) || file.type!=='image/png')return
        removeEventListener('message',accept)
        history.replaceState(null,'','/app')
        window.postMessage({type:'stillcut-extension-received-v1',nonce},location.origin)
        const image=await createImageBitmap(file)
        document.querySelector('p').textContent=image.width+' × '+image.height
      })
    </script>`)
    return
  }
  res.end('')
})
let context, instance
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  if (production) {
    await readFile('web/dist/index.html').catch(() => {
      throw new Error('Build the production website before running --production.')
    })
    instance = await productionServer()
  }
  await cp(root, ext, { recursive: true })
  const manifest = JSON.parse(await readFile(join(ext, 'manifest.json')))
  manifest.host_permissions = ['http://127.0.0.1/*']
  await writeFile(join(ext, 'manifest.json'), JSON.stringify(manifest))
  context = await chromium.launchPersistentContext(join(temp, 'profile'), {
    channel: 'chromium',
    headless: true,
    viewport: null,
    acceptDownloads: true,
    colorScheme: null,
    args: ['--window-size=1280,800', '--disable-extensions-except=' + ext, '--load-extension=' + ext],
  })
  context.setDefaultTimeout(7500)
  const uploads = []
  if (instance)
    context.on('request', req => {
      const url = new URL(req.url())
      if (
        url.origin === instance.origin &&
        (url.pathname.startsWith('/api/uploads') || req.headers()['content-type']?.startsWith('image/'))
      ) {
        uploads.push(url.pathname)
      }
    })
  let [worker] = context.serviceWorkers()
  if (!worker) worker = await context.waitForEvent('serviceworker')
  const id = new URL(worker.url()).hostname
  const tab = context.pages()[0]
  await tab.goto(origin + '/test')
  await tab.evaluate(() => scrollTo(0, 320))
  const errors = []
  const popup = await context.newPage()
  popup.on('pageerror', err => {
    errors.push(err.message)
    console.error('Popup:', err.message)
  })
  popup.on('console', message => {
    if (message.type() === 'error') console.error('Popup console:', message.text())
  })
  await tab.bringToFront()
  await popup.goto('chrome-extension://' + id + '/popup.html')
  await popup.setViewportSize({ width: 350, height: 550 })
  const measure = () =>
    tab.evaluate(() => ({
      w: innerWidth,
      h: innerHeight,
      x: scrollX,
      y: scrollY,
      outerW: outerWidth,
      outerH: outerHeight,
      dark: matchMedia('(prefers-color-scheme:dark)').matches,
    }))
  const original = await measure()
  async function shot(name) {
    if (!previews) return
    await mkdir(previews, { recursive: true })
    await popup.screenshot({ path: join(previews, 'ext-' + name + '.png') })
  }
  async function click(id) {
    await popup.locator('#' + id).evaluate(el => el.click())
  }
  async function capture() {
    await click('capture')
    await popup.waitForFunction(
      () => !document.getElementById('error').hidden || !document.getElementById('result').hidden,
    )
    const error = await popup.locator('#error').textContent()
    assert(!error, error)
    // Chrome reserves some vertical space for its debugging notice, even
    // after a successful detach in headless Chromium. Keep that notice and
    // check the extension session separately from browser-owned UI height.
    const detached = await popup.evaluate(async () => {
      const [source] = await chrome.tabs.query({ currentWindow: true, active: true })
      try {
        await chrome.debugger.sendCommand({ tabId: source.id }, 'Page.getLayoutMetrics')
        return false
      } catch (e) {
        return /not attached|not connected/i.test(e.message)
      }
    })
    assert.equal(detached, true, 'debugger still active on the selected tab')
    const after = await measure()
    assert.deepEqual({ ...after, h: original.h }, original, 'selected tab was not restored')
    assert(
      after.h === original.h || (original.h - after.h >= 40 && original.h - after.h <= 60),
      'unexpected viewport after debugger detach ' + JSON.stringify(after),
    )
    return popup.locator('#shot').evaluate(el => [el.naturalWidth, el.naturalHeight])
  }
  await shot('popup')
  const mismatch = await popup.evaluate(() =>
    chrome.runtime.sendMessage({
      action: 'capture',
      tabId: -2,
      kind: 'full',
      size: 'current',
      theme: 'current',
    }),
  )
  assert(mismatch.error && !mismatch.png, 'unselected tab accepted')
  await popup.evaluate(() => {
    document.querySelector('input[value=dark]').click()
    document.querySelector('#size').value = 'phone'
  })
  assert.deepEqual(await capture(), [390, 2420])
  await shot('preview')
  const [download] = await Promise.all([popup.waitForEvent('download'), click('save')])
  const file = join(temp, 'test.png')
  await download.saveAs(file)
  const pixel = execFileSync('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-threads',
    '1',
    '-filter_threads',
    '1',
    '-i',
    file,
    '-frames:v',
    '1',
    '-vf',
    'crop=30:30:18:2000,scale=1:1,format=rgb24',
    '-f',
    'rawvideo',
    '-',
  ])
  assert(pixel[2] > 230 && pixel[1] < 140, 'theme rendering failed ' + [...pixel])
  await click('again')
  await popup.evaluate(() => {
    document.querySelector('input[value=light]').click()
    document.querySelector('input[value=visible]').click()
    document.querySelector('#size').value = 'tablet'
  })
  assert.deepEqual(await capture(), [820, 1180])
  const pixels = await popup.locator('#shot').evaluate(el => {
    const canvas = document.createElement('canvas')
    canvas.width = el.naturalWidth
    canvas.height = el.naturalHeight
    const ctx = canvas.getContext('2d')
    ctx.drawImage(el, 0, 0)
    return [24, 1000].map(y => [...ctx.getImageData(25, y, 1, 1).data])
  })
  assert.deepEqual(
    pixels,
    [
      [255, 120, 68, 255],
      [26, 210, 112, 255],
    ],
    'viewport pixels should begin at selected scroll, light mode',
  )
  await click('again')
  await popup.evaluate(() => {
    document.querySelector('input[value=current]').click()
    document.querySelector('#size').value = 'current'
  })
  const current = await measure()
  assert.deepEqual(await capture(), [current.w, current.h])
  console.log(
    'Chrome MV3 full page, viewport, selected tab, layout and theme, scroll restoration and local PNG verified.',
  )
  const expected = await popup.locator('#shot').evaluate(el => {
    const panel = document.createElement('canvas')
    const ctx = panel.getContext('2d')
    ctx.drawImage(el, Math.floor(el.naturalWidth / 2), Math.floor(el.naturalHeight / 2), 1, 1, 0, 0, 1, 1)
    return [...ctx.getImageData(0, 0, 1, 1).data]
  })
  await popup.fill('#server', instance?.origin ?? origin)
  // Submit in a background extension tab, preserving the selected fixture tab.
  const importPage = context.waitForEvent('page', { timeout: 12000 })
  await click('open')
  const received = await Promise.race([
    importPage,
    popup
      .waitForFunction(() => !document.getElementById('error').hidden, null, { timeout: 10000 })
      .then(async () => {
        throw new Error(await popup.locator('#error').textContent())
      }),
  ])
  if (instance) {
    // Production import must render the actual capture in the editor without
    // publishing it. Compare the center pixel with the extension preview.
    await received.getByLabel('Project preview', { exact: true }).waitFor({ timeout: 20000 })
    await received.waitForFunction(
      expected => {
        const preview = document.querySelector('canvas[aria-label="Project preview"]')
        if (!preview?.width || !preview.height) return false
        const panel = document.createElement('canvas')
        panel.width = panel.height = 1
        const ctx = panel.getContext('2d')
        ctx.drawImage(
          preview,
          Math.floor(preview.width / 2),
          Math.floor(preview.height / 2),
          1,
          1,
          0,
          0,
          1,
          1,
        )
        const pixel = ctx.getImageData(0, 0, 1, 1).data
        return expected.every((value, i) => Math.abs(pixel[i] - value) <= 12)
      },
      expected,
      { timeout: 15000 },
    )
    assert.equal(received.url(), instance.origin + '/app', 'handoff token was not cleared')
    assert.deepEqual(uploads, [], 'the editor must not automatically upload extension imports')
    if (previews)
      await received.screenshot({ path: join(previews, 'ext-editor.png'), animations: 'disabled' })
    console.log('Production Rust server accepted the handoff. Editor canvas matches the selected capture.')
  } else await received.getByText(current.w + ' × ' + current.h).waitFor({ timeout: 15000 })
  assert(
    requests.every(
      ([method, path]) =>
        method === 'GET' && ['/test', '/app?import=extension', '/favicon.ico'].includes(path),
    ),
  )
  assert.deepEqual(errors, [])
  console.log('Local editor import and one-use nonce verified. No capture bytes sent over HTTP.')
} finally {
  await context?.close()
  await instance?.close()
  server.close()
  await rm(temp, { recursive: true, force: true })
}
