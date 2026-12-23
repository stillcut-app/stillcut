import { session } from './page.mjs'
import assert from 'node:assert/strict'
import AxeBuilder from '@axe-core/playwright'

await session(
  async ({ load, page, click, waitCanvas, shot, size, context, s, runtime }) => {
    const scheme = async (target, theme) =>
      target.waitForFunction(value => document.documentElement.dataset.theme === value, theme)
    const audit = async name => {
      if (runtime !== 'chrome' && runtime !== 'chromium') return
      const result = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze()
      const issues = result.violations.flatMap(v => v.nodes.map(n => [n.target, n.failureSummary]))
      console.log(name, 'contrast', issues.slice(0, 6))
      if (process.env.STILLCUT_AUDIT === 'strict') assert.deepEqual(issues, [])
    }
    await load('/', '.site-top')
    const theme = page.getByRole('group', { name: 'Appearance' })
    await theme.waitFor()
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' })
    await click('Match device', theme)
    await scheme(page, 'dark')
    await page.emulateMedia({ colorScheme: 'light' })
    await scheme(page, 'light')
    await click('Dark', theme)
    await scheme(page, 'dark')
    const trigger = page.locator('[data-slot="accordion-trigger"]').first()
    await trigger.focus()
    await page.keyboard.press('Enter')
    await page.locator('[data-slot="accordion-content"]').first().waitFor()
    await trigger.evaluate(async el => {
      await Promise.all(
        el
          .closest('[data-slot="accordion-item"]')
          .getAnimations({ subtree: true })
          .map(a => a.finished.catch(() => {})),
      )
    })
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true')
    await shot('faq')
    await page.keyboard.press('Space')
    await page.locator('[data-slot="accordion-content"]').first().waitFor({ state: 'hidden' })
    await page.evaluate(() => window.scrollTo(0, 0))
    const action = page.getByRole('link', { name: 'Get Stillcut', exact: true })
    const [display, height, outline] = await action.evaluate(el => {
      const css = getComputedStyle(el)
      return [css.display, parseFloat(css.height), css.borderWidth]
    })
    console.log('Components', display, height, outline)
    assert.ok(['inline-flex', 'flex'].includes(display) && height >= 40)
    await shot('site')
    await audit('home')
    await size(375, 812)
    await click('Menu')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Menu')
    await shot('home-mobile')
    await size(1366, 860)
    await load('/app', '.sc-workspace')
    await scheme(page, 'dark')
    await shot('library')
    await audit('library')
    assert.equal((await page.locator('.dash-nav[aria-current] svg [opacity]').count()) > 0, true)
    const other = await context.newPage()
    try {
      await other.goto(s.origin + '/docs')
      await scheme(other, 'dark')
      await other.locator('.site-appearance').getByRole('button', { name: 'Light' }).click()
      await scheme(page, 'light')
      await other.locator('.site-appearance').getByRole('button', { name: 'Dark' }).click()
      await scheme(page, 'dark')
    } finally {
      await other.close()
    }
    await click('Settings')
    await shot('settings')
    await audit('settings')
    await click('Close')
    await load('/app?demo', 'canvas[aria-label="Project preview"]')
    await waitCanvas()
    await scheme(page, 'dark')
    await shot('motion')
    await audit('motion')
    await size(390, 844)
    await shot('editor-mobile')
    console.log('Verified shadcn components, Phosphor active state and light, dark and device preferences')
  },
  {},
  { serviceWorkers: 'block' },
)
