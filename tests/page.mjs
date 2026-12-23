import { chromium, firefox, webkit } from 'playwright'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { server } from './instance.mjs'
import assert from 'node:assert/strict'

// Use one browser and an isolated temporary database. No real clipboard or devices.
export async function session(check, options = {}, browserOptions = {}) {
  const s = await server(options)
  let browser, page
  const runtime =
    process.env.STILLCUT_BROWSER || (existsSync('/Applications/Google Chrome.app') ? 'chrome' : 'chromium')
  const out = process.env.STILLCUT_SCREENSHOTS
  if (out) mkdirSync(out, { recursive: true })
  try {
    browser =
      runtime === 'webkit' || runtime === 'firefox'
        ? await (runtime === 'firefox' ? firefox : webkit).launch({ headless: true })
        : await chromium.launch({
            channel: runtime === 'chrome' ? 'chrome' : undefined,
            headless: true,
            args: ['--disable-background-networking'],
          })
    const context = await browser.newContext({
      deviceScaleFactor: 1,
      locale: 'en-US',
      timezoneId: 'UTC',
      viewport: { width: 1440, height: 900 },
      reducedMotion: 'reduce',
      ...browserOptions,
    })
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async text => {
            window.testCopied = text
          },
          write: async data => {
            window.testCopiedImage = await data[0].getType('image/png')
          },
        },
      })
    })
    page = await context.newPage()
    const errors = []
    page.on('pageerror', e => {
      errors.push(e.message)
      console.error(e.message)
    })
    page.on('console', m => {
      if (/Content Security|Refused to/.test(m.text())) {
        errors.push(m.text())
        console.error(m.text())
      }
    })
    page.setDefaultTimeout(12000)
    async function load(path, target) {
      await page.goto(s.origin + path, { waitUntil: 'domcontentloaded' })
      await page.locator(target).first().waitFor()
      await page.evaluate(() => document.fonts.ready)
    }
    const waitCanvas = () =>
      page.waitForFunction(() => {
        const c = document.querySelector('canvas[aria-label="Project preview"]')
        return (
          c?.width > 1 &&
          c?.width !== 300 &&
          c.getContext('2d')?.getImageData(c.width / 2, c.height / 2, 1, 1).data[3]
        )
      })
    async function shot(name, fullPage = false) {
      if (!out) return
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
      await page.screenshot({ path: join(out, name + '.png'), fullPage, animations: 'disabled' })
    }
    const button = (name, root = page) => root.getByRole('button', { name, exact: true })
    const click = async (name, root) => button(name, root).click()
    const size = (width, height) => page.setViewportSize({ width, height })
    await check({ s, page, context, load, waitCanvas, shot, button, click, size, runtime })
    assert.deepEqual(errors, [], 'no script or CSP failures')
    console.log('Passed in ' + runtime)
  } catch (e) {
    if (page) {
      if (out) await page.screenshot({ path: join(out, 'failure.png') }).catch(() => {})
      console.error(
        (
          await page
            .locator('body')
            .innerText()
            .catch(() => '')
        ).slice(-550),
      )
    }
    console.error(s.log().slice(-550))
    throw e
  } finally {
    await browser?.close()
    await s.close()
  }
}
