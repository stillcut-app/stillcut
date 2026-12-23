// Use the production HTTP server and real, synthetic JPEG files. WebKit can
// sporadically fail to decode image requests fulfilled by page.route.
import assert from 'node:assert/strict'
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { session } from './page.mjs'

const origin = process.env.STILLCUT_STOCK_PREVIEW
if (origin && !/^http:\/\/127\.0\.0\.1:(4123|5135)$/.test(origin))
  throw Error('Expected the local test preview.')

// Expose no real artwork in screenshots, including the test runner's failure path.
if (origin) delete process.env.STILLCUT_SCREENSHOTS
const dir = origin ? undefined : mkdtempSync(join(tmpdir(), 'stillcut-stock-'))
const ranking = [
  'Sonoma',
  'Big Sur Graphic',
  'Monterey Graphic',
  'Catalina',
  'Ventura Graphic',
  'Mac Purple',
  'Radial Sky Blue',
  'iMac Green',
  'Mac Yellow',
  'iMac Pink',
]
const id = title => title.toLowerCase().replaceAll(' ', '-')
const label = title => title + ' wallpaper'

try {
  if (dir) {
    cpSync('web/dist', dir, {
      recursive: true,
      filter: file => basename(file) !== 'local-wallpapers' && !lstatSync(file).isSymbolicLink(),
    })
    const index = join(dir, 'index.html')
    const html = readFileSync(index, 'utf8')
    assert(html.includes('</head>'))
    writeFileSync(index, html.replace('</head>', '<meta name="stillcut-local-stock"></head>'))
  }
  await session(check, dir ? { STILLCUT_WEB: dir } : {})
} finally {
  if (dir) rmSync(dir, { recursive: true, force: true })
}

async function fixtures(page, root) {
  const folder = join(root, 'local-wallpapers')
  mkdirSync(folder)
  // Reverse the catalogue so the order of quick picks must come from the app.
  const items = ranking.map(title => ({ title, system: 'macOS', id: id(title) })).reverse()
  const images = await page.evaluate(titles => {
    const canvas = document.createElement('canvas')
    const g = canvas.getContext('2d')
    function jpeg(width, fill) {
      canvas.width = width
      canvas.height = (width * 9) / 16
      g.fillStyle = fill
      g.fillRect(0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/jpeg', 0.95)
    }
    return titles.map((title, i) => {
      const shade =
        title === 'Sonoma' ? '#c72f00' : title === 'Mac Purple' ? '#0035cd' : 'hsl(' + i * 31 + ',72%,54%)'
      return [jpeg(160, shade), jpeg(640, shade)]
    })
  }, ranking)
  for (const [i, title] of ranking.entries()) {
    const [thumb, full] = images[i]
    for (const [suffix, data] of [
      ['-thumb.jpg', thumb],
      ['.jpg', full],
    ]) {
      assert(data.startsWith('data:image/jpeg;base64,'))
      writeFileSync(join(folder, id(title) + suffix), Buffer.from(data.split(',')[1], 'base64'))
    }
  }
  // A malformed path must be ignored, even when it uses a recognized title.
  writeFileSync(
    join(folder, 'catalog.json'),
    JSON.stringify([{ title: 'Sonoma', system: 'macOS', id: '../other' }, ...items]),
  )
}

async function check({ page, context, s, button, click, waitCanvas }) {
  const src = origin || s.origin
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' })
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 0 })
  })
  if (dir) await fixtures(page, dir)
  const catalog = await fetch(src + '/local-wallpapers/catalog.json', {
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
  })
  assert(catalog.ok, 'Expected the loopback stock catalogue')
  const data = await catalog.json()
  const names = data.filter(row => row.system === 'macOS' && row.id === id(row.title)).map(row => row.title)
  const titles = ranking.filter(title => names.includes(title)).slice(0, 6)
  assert.equal(titles.length, 6, 'Provide at least six stock quick picks')
  const initial = titles[0]
  const chosen = titles.find(title => title === 'Mac Purple' && title !== initial) || titles[1]
  const requests = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.origin === src && url.pathname.startsWith('/local-wallpapers/'))
      requests.push(basename(url.pathname))
  })
  const full = () => requests.filter(name => name.endsWith('.jpg') && !name.endsWith('-thumb.jpg'))
  await page.goto(src + '/app?demo', { waitUntil: 'domcontentloaded' })
  await waitCanvas()
  const labels = async () =>
    page
      .locator('.ins-swatches.walls button')
      .evaluateAll(nodes => nodes.map(el => el.getAttribute('aria-label')))
  await button(label(initial)).waitFor()
  assert.deepEqual(await labels(), titles.map(label))
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.ins-swatches.walls img')].filter(e => e.complete && e.naturalWidth > 40)
        .length === 6,
  )
  assert.deepEqual(
    await page
      .locator('.ins-swatches.walls img')
      .evaluateAll(nodes => nodes.map(img => new URL(img.src).pathname)),
    titles.map(title => '/local-wallpapers/' + id(title) + '-thumb.jpg'),
  )
  assert.equal(await button(label(initial)).getAttribute('aria-pressed'), 'true')
  const pixel = () =>
    page.evaluate(() =>
      Array.from(
        document
          .querySelector('canvas[aria-label="Project preview"]')
          .getContext('2d')
          .getImageData(15, 15, 1, 1).data,
      ),
    )
  const first = await pixel()
  assert.deepEqual(full(), [id(initial) + '.jpg'])
  if (!origin) assert(first[0] > 130 && first[2] < 30)
  const selected = () =>
    page.waitForFunction(
      name =>
        document
          .querySelector('.ins-swatches.walls button[aria-pressed=true]')
          ?.getAttribute('aria-label') === name,
      label(chosen),
    )
  await click(label(chosen))
  await selected()
  await page.waitForFunction(first => {
    const pix = document
      .querySelector('canvas[aria-label="Project preview"]')
      .getContext('2d')
      .getImageData(15, 15, 1, 1).data
    return [0, 1, 2].some(i => Math.abs(pix[i] - first[i]) > 15)
  }, first)
  if (!origin) assert((await pixel())[2] > 140)
  await click('Browse wallpapers')
  const sheet = page.locator('.wp-sheet')
  const active = sheet.locator('.wp-grid .wp-tile[aria-pressed=true] b')
  await active.waitFor()
  assert.equal(await active.innerText(), chosen)
  const classics = names.filter(name => /^(Catalina|Big Sur|Monterey|Ventura)\b/.test(name))
  if (classics.length && names.length > 8) {
    await click('Classics', sheet)
    assert.deepEqual((await sheet.locator('.wp-grid .wp-tile b').allTextContents()).sort(), classics.sort())
    assert.equal(await sheet.locator('[data-download]').count(), 0, 'Prepared classics must open offline')
  }
  assert.deepEqual(full(), [id(initial) + '.jpg', id(chosen) + '.jpg'])
  await sheet.getByText('Stillcut', { exact: true }).click()
  await click('Glacier wallpaper')
  await sheet.waitFor({ state: 'hidden' })
  await click('Undo', page.locator('.tl-tools'))
  await selected()
  assert.deepEqual(await labels(), titles.map(label))
  console.log(
    origin
      ? 'Verified local macOS quick picks ' + titles.join(', ') + ' and ' + classics.length + ' classics.'
      : 'Verified real JPEG fixtures, ranked tiles, one initial full decode, canvas, classics filter, selection and undo.',
  )
}
