// Check the public HTML as a crawler would see it, then use the same pages
// in a fresh browser. The demo never reads a real clipboard or display.
import { session } from './page.mjs'
import assert from 'node:assert/strict'
import AxeBuilder from '@axe-core/playwright'

await session(async ({ load, page, click, button, s, size, shot, waitCanvas, runtime }) => {
  const get = path => fetch(s.origin + path)
  const sitemap = await (await get('/sitemap.xml')).text()
  const paths = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(([, url]) => {
    assert.equal(new URL(url).origin, s.origin)
    return new URL(url).pathname
  })
  const errors = []
  page.on('console', message => {
    if (/hydration|react error|didn.t match/i.test(message.text())) errors.push(message.text())
  })
  assert.equal(new Set(paths).size, 21)
  assert(!paths.includes('/app') && !paths.includes('/report'))
  assert((await (await get('/robots.txt')).text()).includes('Sitemap: ' + s.origin + '/sitemap.xml'))
  assert.equal((await get('/pages/home.html')).status, 404)
  const seen = new Set()
  const links = new Set()
  for (const path of paths.concat('/report')) {
    const response = await get(path)
    const doc = await response.text()
    assert.equal(response.status, 200, path)
    assert.match(doc, /<h1[> ]/, path)
    assert(!doc.includes('stillcut.invalid') && !doc.includes('stillcut-head'), path)
    assert(doc.includes('rel="canonical" href="' + s.origin + path + '"'), path)
    assert(doc.includes('property="og:image" content="' + s.origin + '/social.png"'))
    const title = doc.match(/<title>(.+?)<\/title>/)?.[1]
    assert(title?.includes('Stillcut') && !seen.has(title), path)
    seen.add(title)
    for (const [, value] of doc.matchAll(/(?:src|href)="(\/[^"]*)"/g)) {
      const p = new URL(value, s.origin)
      assert.equal(p.origin, s.origin)
      if (!p.pathname.startsWith('/app')) links.add(p.pathname)
    }
  }
  for (const path of links) assert.equal((await fetch(s.origin + path, { method: 'HEAD' })).status, 200, path)
  console.log('Checked', seen.size, 'pre-rendered pages, metadata, sitemap,', links.size, 'local resources')
  const audit = async path => {
    if (!process.env.STILLCUT_AUDIT) return
    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    for (const v of result.violations) {
      console.log(
        path,
        v.id,
        v.nodes.length,
        JSON.stringify(v.nodes.slice(0, 3).map(n => n.target + ' — ' + n.failureSummary?.slice(0, 125))),
      )
      errors.push(path + ' ' + v.id)
    }
  }
  // Public HTML is visible before hydration has connected interactive tools.
  const settled = () =>
    page.waitForFunction(
      () =>
        document.querySelector('.site-top') &&
        document.querySelector('main[aria-busy="false"]') &&
        document.fonts.status === 'loaded',
    )
  async function checkLayout() {
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
      false,
      page.url() + ' page overflow',
    )
  }
  await size(1440, 900)
  await load('/', '.area-guide')
  await page.locator('.selection-picture img').evaluate(img => img.decode())
  await settled()
  await shot('homepage')
  const area = page.locator('.selection-picture')
  const old = await page.locator('.area-readout').textContent()
  await area.press('Shift+ArrowRight')
  await page.waitForFunction(dim => document.querySelector('.area-readout').textContent !== dim, old)
  await click('Undo selection change')
  assert.equal(await page.locator('.area-readout').textContent(), old)
  const rect = await area.boundingBox()
  const line = async (dx, dy, held) => {
    await page.mouse.move(rect.x + rect.width * 0.31, rect.y + rect.height * 0.42)
    await page.mouse.down()
    await page.mouse.move(rect.x + rect.width * dx, rect.y + rect.height * dy, { steps: 10 })
    if (held) await held()
    await page.mouse.up()
  }
  const guideLeft = (await page.locator('.area-guide').boundingBox()).x
  const original = await page.locator('.edit-link').getAttribute('href')
  await line(0.34, 0.44, async () => {
    // The local preview moves before release, without generating a new
    // editor URL on every pointer event.
    await page.waitForFunction(
      x => document.querySelector('.area-guide').getBoundingClientRect().x > x + 5,
      guideLeft,
    )
    assert.equal(await page.locator('.edit-link').getAttribute('href'), original)
  })
  assert(!(await page.locator('.edit-link').getAttribute('href')).includes('376,190'))
  await click('Draw an arrow')
  await line(0.54, 0.55)
  await page.locator('svg.marks polyline').waitFor({ state: 'attached' })
  await click('Draw a rectangle')
  await line(0.57, 0.6)
  await page.locator('svg.marks rect').waitFor({ state: 'attached' })
  await click('Undo selection change')
  assert.equal(await page.locator('svg.marks rect').count(), 0)
  await click('Draw freehand')
  await line(0.44, 0.62)
  await shot('selection')
  if (runtime === 'chrome' || runtime === 'chromium') {
    await click('Copy selection')
    await page.waitForFunction(() => window.testCopiedImage?.size > 1000)
    assert.equal(await page.evaluate(() => window.testCopiedImage.type), 'image/png')
  }
  await page.getByRole('link', { name: 'Edit selection' }).click()
  await waitCanvas()
  assert.equal(await page.getByLabel('Project name').inputValue(), 'Summit crossing')
  await shot('selection-editor')
  await click('Done')
  console.log('Move, resize, draw, undo, copy and edit a selection')
  await load('/', '.site-top')
  await size(390, 844)
  await settled()
  await shot('homepage-phone')
  await click('Menu')
  const nav = page.getByRole('navigation', { name: 'Main' })
  await nav.getByText('Docs').click()
  await page.waitForURL('**/docs')
  await settled()
  const field = page.getByRole('searchbox', { name: 'Search guides' })
  await field.fill('bucket')
  const directory = page.getByRole('navigation', { name: 'Guide directory' })
  await directory.getByText('Cloud storage', { exact: true }).waitFor()
  await directory.getByText('Cloud storage', { exact: true }).click()
  await page.waitForURL('**/docs/storage')
  await settled()
  await page.locator('.guide-layout').waitFor()
  await checkLayout()
  await shot('storage-phone')
  await button('Copy example').last().click()
  await page.waitForFunction(() => window.testCopied?.includes('AllowedOrigins'))
  assert.deepEqual(JSON.parse(await page.evaluate(() => window.testCopied))[0].AllowedOrigins, [s.origin])
  await checkLayout()
  for (const path of [
    '/capture',
    '/editor',
    '/sharing',
    '/download',
    '/docs',
    '/docs/self-hosting',
    '/docs/api',
    '/docs/ai',
    '/docs/import',
    '/docs/devices',
    '/docs/recording',
    '/docs/screenshots',
    '/docs/sharing',
    '/docs/storage',
    '/changelog',
    '/security',
    '/privacy',
    '/aup',
    '/terms',
    '/help',
    '/report',
  ]) {
    await size(360, 780)
    await load(path, 'main h1')
    await settled()
    await checkLayout()
    if (path === '/capture') {
      await click('Screenshot')
      await page.getByText('A shortcut for the small stuff.').waitFor()
    }
    if (path === '/sharing') {
      await click('0:03 Follow the second zoom')
      await page.waitForFunction(() => document.querySelector('video').currentTime > 3)
    }
    if (path === '/download') {
      for (const [os, cpu, extension] of [
        ['macOS', 'Intel', 'mac-x64.dmg'],
        ['Windows', 'ARM64 portable', 'windows-arm64.zip'],
        ['Windows', 'x64', 'windows-x64.exe'],
        ['Linux', 'ARM64', 'linux-arm64.deb'],
      ]) {
        await page.getByLabel(os + ' build', { exact: true }).selectOption({ label: cpu })
        const link = page.getByRole('link', { name: 'Download ' + os + ' ' + cpu + ' ' })
        assert((await link.getAttribute('href')).endsWith('/Stillcut-' + extension))
      }
      await page.getByText('Which build do I need?').click()
      await checkLayout()
      await click('Developers')
      await page.getByText('Checksums', { exact: true }).waitFor()
      await click('Self-hosting')
      await page.getByText('Self-hosted release', { exact: true }).waitFor()
    }
    await size(1280, 790)
    await checkLayout()
    if (['/docs', '/docs/api', '/download', '/capture', '/sharing', '/security', '/help'].includes(path)) {
      await shot('page-' + path.slice(1).replace('/', '-'))
      await audit(path)
    }
  }
  assert.deepEqual(errors, [])
  console.log('Mobile and desktop navigation, package tabs, docs, snippet copy, video timestamps')
})
