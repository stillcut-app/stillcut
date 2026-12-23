// Film a short real interaction with the production web app. Only the test
// page is recorded. No desktop, microphone, system clipboard or accounts.
import { chromium } from 'playwright'
import { existsSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { server } from './instance.mjs'
import assert from 'node:assert/strict'
const dir = resolve(process.env.STILLCUT_SCREENSHOTS || join(tmpdir(), 'stillcut-tour'))
mkdirSync(dir, { recursive: true })
const service = await server()
let browser
try {
  browser = await chromium.launch({
    channel: existsSync('/Applications/Google Chrome.app') ? 'chrome' : undefined,
    headless: true,
    args: ['--disable-background-networking'],
  })
  const size = { width: 1440, height: 900 }
  const context = await browser.newContext({
    viewport: size,
    deviceScaleFactor: 1,
    locale: 'en-US',
    timezoneId: 'UTC',
    reducedMotion: 'no-preference',
    colorScheme: 'light',
    recordVideo: { dir: service.dir, size },
  })
  // Chromium videos omit the OS cursor. Show a pointer at the real mouse coordinates.
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async text => {
          window.copiedUrl = text
        },
      },
    })
    addEventListener('DOMContentLoaded', () => {
      const point = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      point.setAttribute('viewBox', '0 0 24 28')
      point.style.cssText =
        'position:fixed;left:-3px;top:-3px;width:24px;height:28px;display:none;pointer-events:none;filter:drop-shadow(0 1px 2px #10101a4a);z-index:2147483647'
      const body = document.createElementNS(point.namespaceURI, 'path')
      body.setAttribute('d', 'M3 2L5 23 10 18 14 26 18 24 14 16 22 16Z')
      body.setAttribute('fill', '#191a21')
      body.setAttribute('stroke', '#fff')
      body.setAttribute('stroke-width', '1.8')
      body.setAttribute('stroke-linejoin', 'round')
      point.append(body)
      const place = () => (document.querySelector('dialog[open]') || document.body).append(point)
      place()
      addEventListener(
        'pointermove',
        e => {
          if (point.parentElement !== (document.querySelector('dialog[open]') || document.body)) place()
          const box = point.closest('dialog')?.getBoundingClientRect()
          const fixed = box && getComputedStyle(point.parentElement).transform !== 'none'
          point.style.display = 'block'
          point.style.transform =
            'translate3d(' +
            (e.clientX - (fixed ? box.left : 0)) +
            'px,' +
            (e.clientY - (fixed ? box.top : 0)) +
            'px,0)'
        },
        true,
      )
      addEventListener(
        'pointerdown',
        () =>
          body.animate([{ transform: 'scale(1)' }, { transform: 'scale(.78)' }, { transform: 'scale(1)' }], {
            duration: 225,
            easing: 'ease-out',
          }),
        true,
      )
    })
  })
  const page = await context.newPage()
  const film = page.video()
  page.on('pageerror', e => console.error(e.message))
  page.setDefaultTimeout(15000)
  const wait = ms => page.waitForTimeout(ms)
  const btn = (name, root = page) => root.getByRole('button', { name, exact: true })
  const move = async (target, fx = 0.5, fy = 0.5, duration = 410) => {
    let x, y
    if (Array.isArray(target)) {
      ;[x, y] = target
    } else {
      await target.waitFor()
      await target.scrollIntoViewIfNeeded()
      const box = await target.boundingBox()
      x = box.x + fx * box.width
      y = box.y + fy * box.height
    }
    const a = pos
    const t0 = performance.now()
    for (;;) {
      const t = Math.min(1, (performance.now() - t0) / duration)
      const f = 1 - Math.pow(1 - t, 3)
      await page.mouse.move(a.x + f * (x - a.x), a.y + f * (y - a.y))
      if (t >= 1) break
      await wait(14)
    }
    pos = { x, y }
  }
  let pos = { x: 780, y: 560 }
  const tap = async (target, dwell = 420) => {
    if (typeof target === 'string') target = btn(target)
    console.log('Activating', String(target).slice(-100))
    await move(target)
    await wait(90)
    await page.mouse.down()
    await wait(75)
    await page.mouse.up()
    await wait(dwell)
  }
  await page.goto(service.origin + '/app?new=image')
  await page.locator('.cr-launch').waitFor()
  await page.evaluate(() => document.fonts.ready)
  await wait(550)
  await tap(btn('Record', page.locator('.cr-segment')), 740)
  await tap(btn('Area', page.locator('.cr-launch')), 600)
  await page.keyboard.press('Escape')
  await page.locator('.cr-launch').waitFor({ state: 'hidden' })
  await wait(450)
  await tap('Try the sample project', 960)
  await page.locator('.st-art canvas').waitFor()
  await tap('Ember wallpaper', 640)
  await tap('Iris wallpaper', 490)
  await tap('Glacier wallpaper', 450)
  const pad = page.locator('input[type=range][aria-label=Padding]')
  await move(pad, 0.24)
  await page.mouse.down()
  await move(pad, 0.42, 0.5, 480)
  await move(pad, 0.24, 0.5, 510)
  await page.mouse.up()
  await wait(270)
  await tap('Static', 710)
  await tap('Motion', 640)
  const zoom = page.locator('.tl-zooms').first()
  await move(zoom)
  await page.mouse.down()
  const at = pos
  await move([at.x + 92, at.y], 0.5, 0.5, 540)
  await page.mouse.up()
  await wait(450)
  await tap(btn('Background', page.locator('.ins-rail')), 320)
  await page.keyboard.press('Escape')
  await page.locator('.tl-head').focus()
  await page.keyboard.press('Home')
  await tap('Play (Space)', 260)
  await move([1092, 672])
  await btn('Play (Space)').waitFor()
  await wait(440)
  await tap('Export options', 410)
  await tap('Create share link', 630)
  await tap('Continue', 250)
  await btn('Upload and copy link').waitFor({ timeout: 60000 })
  await wait(430)
  await tap('Upload and copy link', 260)
  const link = page.getByLabel('Copy link value')
  await link.waitFor({ timeout: 30000 })
  assert((await link.inputValue()).startsWith(service.origin + '/s/'))
  await wait(1300)
  await tap(btn('Done', page.locator('dialog[open]')), 500)
  await tap('Done', 660)
  await page.locator('.file-image img').waitFor()
  await wait(300)
  await context.close()
  const src = await film.path()
  const video = join(dir, 'Stillcut-tour.mp4')
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-v',
    'error',
    '-y',
    '-threads',
    '2',
    '-filter_threads',
    '1',
    '-ss',
    '0.37',
    '-i',
    src,
    '-an',
    '-vf',
    'fps=25,format=yuv420p',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-threads',
    '2',
    '-crf',
    '16',
    '-movflags',
    '+faststart',
    video,
  ])
  const meta = JSON.parse(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'stream=duration,width,height,codec_name',
      '-of',
      'json',
      video,
    ]),
  ).streams[0]
  assert.equal(meta.width, 1440)
  assert.equal(meta.codec_name, 'h264')
  console.log(video, meta)
} finally {
  await browser?.close()
  await service.close()
}
