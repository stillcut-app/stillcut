// Run against our Vite development server. Never include installed artwork
// or operator-supplied browser marks in the public thumbnails.
import { chromium } from 'playwright'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'

const browser = await chromium.launch({
  channel: existsSync('/Applications/Google Chrome.app') ? 'chrome' : undefined,
  headless: true,
})
try {
  const page = await browser.newPage()
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64' }))
  await page.route('**/local-wallpapers/**', route => route.abort())
  await page.route('**/browsers/**', route => route.abort())
  await page.goto('http://127.0.0.1:5135/app', { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => document.querySelector('.sc-workspace'))
  const results = await page.evaluate(async () => {
    const { makeStarter } = await import('/src/dashboard/recipes.ts')
    const { starters } = await import('/src/dashboard/starters.ts')
    const { Renderer } = await import('/src/engine/renderer.ts')
    const { loadMedia } = await import('/src/engine/media.ts')
    const output = []
    await document.fonts.ready
    for (const { id } of starters) {
      const work = await makeStarter({ id })
      const media = await loadMedia(work.source, false)
      const doc = work.doc
      if (doc.background.image && !['/glacier.svg', '/tide.svg'].includes(doc.background.image))
        throw new Error('Unapproved background')
      const canvas = document.createElement('canvas')
      canvas.width = id === 'poster' ? 500 : 768
      canvas.height = id === 'poster' ? 500 : 432
      const renderer = new Renderer(canvas, true)
      await renderer.prepare(doc)
      renderer.draw(media, media.element, doc, work.cursor || 0)
      const url = canvas.toDataURL('image/webp', 0.94)
      if (!url.startsWith('data:image/webp;base64,')) throw new Error('WebP support is required.')
      output.push([id, url.split(',')[1]])
      media.dispose()
      renderer.dispose()
    }
    return output
  })
  mkdirSync('web/public/starters', { recursive: true })
  for (const [id, data] of results) {
    if (!/^[a-z]{3,14}$/.test(id)) throw new Error('Invalid template ID')
    const buffer = Buffer.from(data, 'base64')
    if (buffer.length < 750) throw new Error('Missing drawing for ' + id)
    writeFileSync('web/public/starters/' + id + '.webp', buffer)
    console.log(id, buffer.length)
  }
} finally {
  await browser.close()
}
