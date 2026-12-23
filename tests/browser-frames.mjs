// Browser styles, checked with a synthetic local image. No camera, clipboard,
// project upload, remote icons or calls to the pictured website.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { session } from './page.mjs'

const preview = process.env.STILLCUT_FRAME_PREVIEW
const out = process.env.STILLCUT_SCREENSHOTS
const styles = [
  ['Safari', 56],
  ['Google Chrome', 88],
  ['Brave Browser', 86],
  ['Microsoft Edge', 88],
  ['Arc', 46],
  ['Dia', 50],
  ['Helium', 48],
  ['Tor Browser', 90],
]

async function check(page, origin) {
  const unexpected = []
  await page.route(/^https?:/, route => {
    const url = new URL(route.request().url())
    if (url.origin === origin) return route.continue()
    unexpected.push(url.origin)
    return route.abort()
  })
  await page.goto(origin + '/app', { waitUntil: 'domcontentloaded' })
  await page.locator('.quick-launch').waitFor()
  const name = 'Northline'
  const title = 'northline.example/gallery'
  const input = page.locator('input[type=file]').first()
  const rail = page.locator('.ins-rail')
  const pane = page.locator('.ins-scroll')
  const menu = pane.locator('.browser-picker')
  const dialog = page.locator('dialog.export-dialog[open]')
  const button = (label, root = page) => root.getByRole('button', { name: label, exact: true })
  const click = (label, root) => button(label, root).click()
  const radio = label => menu.getByRole('radio', { name: label, exact: true })
  const field = pane.getByLabel('Frame title')
  const framePanel = () => click('Frame and shadow', rail)
  const image = await page.evaluate(async () => {
    const c = document.createElement('canvas')
    c.width = 1280
    c.height = 720
    const g = c.getContext('2d')
    g.fillStyle = '#16466b'
    g.fillRect(0, 0, c.width, c.height)
    g.fillStyle = '#0b2a46'
    g.fillRect(0, 0, c.width, 72)
    g.fillStyle = '#75e3dd'
    g.beginPath()
    g.moveTo(36, 44)
    g.lineTo(47, 21)
    g.lineTo(59, 44)
    g.fill()
    g.fillStyle = '#faffff'
    g.font = '600 19px system-ui'
    g.fillText('Northline', 70, 42)
    g.font = '500 15px system-ui'
    g.fillStyle = '#c9e2f8'
    g.fillText('Gallery', 1050, 41)
    g.fillText('Studio', 1140, 41)
    g.fillText('Info', 1220, 41)
    return c.toDataURL('image/png').split(',')[1]
  })
  await input.setInputFiles({
    name: name + '.png',
    mimeType: 'image/png',
    buffer: Buffer.from(image, 'base64'),
  })
  await page.locator('canvas[aria-label="Project preview"]').waitFor()
  await framePanel()
  await click('Browser', pane)
  await field.fill(title)
  assert.equal(await menu.getByRole('radio').count(), styles.length)
  const local = await page.evaluate(async () => {
    const response = await fetch('/browsers/catalog.json')
    const ids = await response.json()
    return new Set([...ids, 'helium']).size
  })
  await page.waitForFunction(count => {
    const icons = document.querySelectorAll('.browser-choices img')
    return icons.length === count && [...icons].every(icon => icon.complete && icon.naturalWidth)
  }, local)
  console.log('Decoded local browser icons:', local)

  if (out) {
    await mkdir(out, { recursive: true })
    await page.evaluate(n => {
      const sheet = document.createElement('canvas')
      sheet.width = 2668
      sheet.height = 42 + n * 218
      const ctx = sheet.getContext('2d')
      ctx.fillStyle = '#dee2ea'
      ctx.fillRect(0, 0, sheet.width, sheet.height)
      window.frameReview = sheet
    }, styles.length)
  }

  // Read actual downloaded bytes. A preview-only implementation must fail.
  async function exported(brand, height, dark, row = -1, width = 1280) {
    await click('Export')
    const [item] = await Promise.all([page.waitForEvent('download'), click('Export PNG', dialog)])
    await dialog.waitFor({ state: 'hidden' })
    const chunks = []
    for await (const chunk of await item.createReadStream()) chunks.push(chunk)
    const png = Buffer.concat(chunks)
    await item.delete()
    assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a')
    const stats = await page.evaluate(
      async ({ base64, brand, dark, row }) => {
        const data = Uint8Array.from(atob(base64), s => s.charCodeAt(0))
        const bitmap = await createImageBitmap(new Blob([data], { type: 'image/png' }))
        const c = document.createElement('canvas')
        c.width = bitmap.width
        c.height = bitmap.height
        const ctx = c.getContext('2d', { willReadFrequently: true })
        ctx.drawImage(bitmap, 0, 0)
        bitmap.close()
        const h = c.height - 720
        if (h <= 0) throw new Error(brand + ' saved an unframed picture')
        const pixels = ctx.getImageData(0, 0, c.width, h).data
        const lamps = [0, 0, 0]
        let light = 0,
          visible = 0,
          signature = 0
        for (let i = 0; i < pixels.length; i += 4) {
          const r = pixels[i],
            g = pixels[i + 1],
            b = pixels[i + 2]
          if (pixels[i + 3] < 250) continue
          visible++
          light += (r + g + b) / 3
          signature = (Math.imul(signature, 31) + (r << 16) + (g << 8) + b) | 0
          if ((i / 4) % c.width > c.width * 0.26) continue
          if (r > 238 && g < 125 && b < 120) lamps[0]++
          if (r > 238 && g > 155 && g < 214 && b < 95) lamps[1]++
          if (r < 90 && g > 167 && b < 105) lamps[2]++
        }
        if (row >= 0 && window.frameReview) {
          const dst = window.frameReview.getContext('2d')
          const x = dark ? 1352 : 36
          const y = 55 + row * 218
          dst.fillStyle = '#202b3c'
          dst.font = '600 20px system-ui'
          dst.fillText(brand + '  /  ' + (dark ? 'Dark' : 'Light'), x + 3, y - 13)
          dst.save()
          dst.beginPath()
          dst.roundRect(x, y, c.width, h + 71, 13)
          dst.clip()
          dst.drawImage(c, x, y)
          dst.restore()
        }
        const rgb = y => [...ctx.getImageData(c.width / 2, y, 1, 1).data]
        return {
          w: c.width,
          h,
          light: light / visible,
          signature,
          lamps,
          page: rgb(h + 3),
          body: rgb(h + 360),
        }
      },
      { base64: png.toString('base64'), brand, dark, row },
    )
    const id = brand + (dark ? ' dark' : ' light')
    assert.equal(stats.w, width, id)
    assert.equal(stats.h, Math.round((height * width) / 1280), id)
    assert.deepEqual(stats.page, [11, 42, 70, 255], id + ' header covered the page')
    assert.deepEqual(stats.body, [22, 70, 107, 255], id + ' body pixels changed')
    assert(dark ? stats.light < 130 : stats.light > 160, id + ' theme brightness ' + stats.light)
    assert(
      stats.lamps.every(value => value > (width === 1280 ? 75 : 12)),
      id + ' clipped lights ' + stats.lamps,
    )
    return stats.signature
  }

  const signatures = new Set()
  let last
  for (const [i, [brand, height]] of styles.entries()) {
    await radio(brand).check()
    assert(await radio(brand).isChecked())
    for (const dark of [false, true]) {
      const mode = dark ? 'Dark' : 'Light'
      await click(mode, menu)
      assert.equal(await button(mode, menu).getAttribute('aria-pressed'), 'true')
      await page.waitForFunction(
        ({ dark, height }) => {
          const c = document.querySelector('canvas[aria-label="Project preview"]')
          if (Math.abs(c.height - (c.width * (720 + height)) / 1280) > 2) return false
          const rgba = c.getContext('2d').getImageData(c.width * 0.55, c.height * 0.014, 1, 1).data
          return rgba[3] && (dark ? rgba[1] < 135 : rgba[1] > 160)
        },
        { dark, height },
      )
      // The preview canvas is fitted to the viewport. Its controls must
      // scale with the source, not turn into a different miniature layout.
      const layout = await page.locator('canvas[aria-label="Project preview"]').evaluate(c => {
        const w = Math.ceil(c.width * 0.1)
        const p = c.getContext('2d').getImageData(0, 0, w, Math.ceil(c.height * 0.08)).data
        let red = 0,
          green = 0,
          rx = 0,
          gx = 0,
          ry = 0
        for (let i = 0; i < p.length; i += 4) {
          const x = (i / 4) % w
          if (p[i] > 238 && p[i + 1] < 125 && p[i + 2] < 120) {
            red++
            rx += x
            ry += Math.floor(i / 4 / w) + 0.5
          }
          if (p[i] < 90 && p[i + 1] > 167 && p[i + 2] < 105) {
            green++
            gx += x
          }
        }
        return { span: ((gx / green - rx / red) * 1280) / c.width, y: ((ry / red) * 1280) / c.width }
      })
      assert(Math.abs(layout.span - 40) < 2, brand + ' preview spacing ' + layout.span)
      const expectedY = height * (height > 60 ? 0.235 : 0.5)
      assert(Math.abs(layout.y - expectedY) < 2, brand + ' preview alignment ' + layout.y)
      last = await exported(brand, height, dark, i)
      assert(!signatures.has(last), brand + ' reused another browser header')
      signatures.add(last)
    }
    console.log(brand, 'light and dark PNGs')
  }
  if (out) {
    const png = await page.evaluate(() => window.frameReview.toDataURL().split(',')[1])
    await writeFile(join(out, 'browser-frames.png'), Buffer.from(png, 'base64'))
    await page.screenshot({ path: join(out, 'browser-frame-picker.png') })
  }

  await click('Done')
  await button('Open ' + name).waitFor()
  await page.reload({ waitUntil: 'domcontentloaded' })
  await click('Open ' + name)
  await framePanel()
  assert(await radio('Tor Browser').isChecked())
  assert.equal(await button('Dark', menu).getAttribute('aria-pressed'), 'true')
  assert.equal(await field.inputValue(), title)
  assert.equal(await exported('Tor Browser', 90, true), last, 'restored header changed')
  await pane.getByLabel('Radius value').fill('140')
  await pane.getByLabel('Radius value').press('Enter')
  assert.equal(await pane.getByLabel('Radius value').inputValue(), '140')
  await exported('Tor Browser', 90, true)
  await click('Corner radius 0', pane)
  await radio('Google Chrome').check()
  await field.fill('https://northline.example/gallery/alpine-collections-autumn-2026')
  for (const width of [800, 520]) {
    await click('Crop')
    const size = page.getByLabel('Crop width', { exact: true })
    await size.fill(String(width))
    await size.press('Enter')
    await click('Apply crop')
    await exported('Google Chrome', 88, true, -1, width)
  }
  assert.deepEqual(unexpected, [], 'frame labels and brand marks must remain local')
  console.log('Persistence, large radius and 800px / compact crops passed')
}

if (preview) {
  const url = new URL(preview)
  assert(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
  assert(['http:', 'https:'].includes(url.protocol))
  const browser = await chromium.launch({
    headless: true,
    channel: existsSync('/Applications/Google Chrome.app') ? 'chrome' : undefined,
    args: ['--disable-background-networking'],
  })
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      locale: 'en-US',
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.setDefaultTimeout(12000)
    try {
      await check(page, url.origin)
      assert.deepEqual(errors, [])
    } catch (error) {
      if (out) {
        await mkdir(out, { recursive: true })
        await page.screenshot({ path: join(out, 'browser-frame-failure.png') }).catch(() => {})
      }
      if (errors.length) console.error(errors)
      throw error
    }
  } finally {
    await browser.close()
  }
} else await session(({ page, s }) => check(page, s.origin))
