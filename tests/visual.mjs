import { session } from './page.mjs'
import AxeBuilder from '@axe-core/playwright'
import assert from 'node:assert/strict'

await session(async ({ load, waitCanvas, shot, size, click, page }) => {
  const issues = []
  async function audit(place) {
    if (!process.env.STILLCUT_AUDIT) return
    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    console.log(
      place,
      'accessibility',
      JSON.stringify(
        result.violations.map(v => [
          v.id,
          v.nodes.length,
          v.nodes.slice(0, 5).map(n => n.target + ' — ' + n.failureSummary?.slice(0, 105)),
        ]),
      ),
    )
    for (const v of result.violations) issues.push([place, v.id, v.nodes.length])
  }
  async function view(name, w, h, full = false) {
    await size(w, h)
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    await page.waitForTimeout(140)
    const overflow = await page.evaluate(() => [
      document.documentElement.scrollWidth - window.innerWidth,
      Array.from(
        document.querySelectorAll(
          '.sc-studio,.st-header,.st-actions,.sc-workspace,.site-top,.sc-dialog,.lib-top,.tl-tools,.ins-rail',
        ),
      )
        .filter(e => e.scrollWidth - e.clientWidth > 2)
        .map(e => [e.className, e.scrollWidth - e.clientWidth]),
    ])
    console.log(name, overflow)
    await shot(name, full)
    assert.equal(overflow[0], 0, name + ' horizontal overflow')
    assert.deepEqual(overflow[1], [], name + ' controls should fit')
  }
  await load('/app?demo', 'canvas[aria-label="Project preview"]')
  await waitCanvas()
  await view('motion', 1440, 900)
  await audit('motion')
  await view('laptop', 1280, 720)
  await view('tablet', 820, 1024)
  await view('mobile', 390, 844)
  await click('Background', page.locator('.ins-rail'))
  await view('mobile-controls', 390, 844)
  await audit('phone inspector')
  await click('Close inspector')
  await view('mini', 320, 568)
  await view('landscape', 854, 390)
  await view('tablet-small', 768, 1024)
  await size(1440, 900)
  await click('Static')
  await view('static', 1440, 900)
  await audit('static')
  await click('Motion')
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await view('dark', 1440, 900)
  await click('Done')
  await page.locator('.file').first().waitFor()
  await view('library', 1366, 800)
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  await view('library-light', 1366, 800)
  await audit('library')
  await view('library-mobile', 375, 812)
  for (const width of [320, 360, 375, 390, 540, 680, 826]) {
    await size(width, 812)
    const gap = await page.locator('.lib-top').evaluate(el => {
      const logo = el.querySelector('.brand').getBoundingClientRect()
      const menu = el.querySelector('.lib-menu').getBoundingClientRect()
      return menu.left - logo.right
    })
    assert(gap >= 6, 'Mobile library controls overlap at ' + width + 'px')
  }
  await size(375, 812)
  await click('Settings')
  await view('settings', 375, 812)
  await click('Close')
  await size(1440, 900)
  await load('/#editor', 'canvas[aria-label="Project preview"]')
  await waitCanvas()
  await page.evaluate(() => window.scrollTo(0, 0))
  await view('landing', 1440, 900, true)
  await audit('home')
  await view('landing-mobile', 375, 812, true)
  await audit('phone home')
  await view('landing-mini', 320, 640, true)
  await view('landing-tablet', 810, 1080, true)
  await load('/app?new=video', '.cr-launch')
  await view('launch-mobile', 375, 812)
  await view('launch', 1366, 800)
  await audit('launch')
  await load('/download', '.download-row')
  await view('downloads', 1200, 820, true)
  await load('/help', '.site-doc')
  await view('help', 390, 844)
  await load('/report', '.report-form')
  await view('report', 390, 844)
  await audit('report')
  console.log('audit issues', JSON.stringify(issues))
  if (process.env.STILLCUT_AUDIT === 'strict') assert.deepEqual(issues, [])
})
