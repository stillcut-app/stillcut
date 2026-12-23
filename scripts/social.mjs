// Capture the real editor and its bundled example on a fresh local origin.
// Run after compiling the web app and debug server. No user media is opened.
import { session } from '../tests/page.mjs'
await session(async ({ page, load, size, waitCanvas }) => {
  await size(1200, 630)
  await load('/#editor', 'canvas[aria-label="Project preview"]')
  await waitCanvas()
  await page.addStyleTag({
    content: `
    .sc-site{background:linear-gradient(180deg,#f9fbff,#d6eaff);height:630px;overflow:hidden}
    .sc-site>.skip,.cover,.capture-story,.privacy-story,.paper-footer,.questions,.share-story,.story-heading,.site-top nav,.site-access,.site-demo>p{display:none}
    .editor-story:not(.solo){margin:0;padding:0;background:transparent}
    .site-top{display:flex;flex:0 0 104px;justify-content:center;height:104px;gap:24px}
    .site-top .brand{font-size:41px;letter-spacing:-.055em;gap:10px}
    .site-top .brand img{width:45px;height:45px}
    .site-top::after{content:"Screenshots and screen recordings";font-size:30px;font-weight:510;letter-spacing:-.04em;border-left:2px solid #d6dbe2;padding-left:23px;color:#4e586b}
    .site-demo{width:1250px;max-width:none;transform-origin:top center;transform:scale(.728);position:relative;left:50%;margin:0 0 0 -625px}
    .demo-window{height:675px;box-shadow:0 0 0 1px #232b381f,0 6px 12px -4px #151c2d0b,0 24px 70px -18px #2047714a}
  `,
  })
  await page.evaluate(() => {
    window.scrollTo(0, 0)
    return document.fonts.ready
  })
  await page.waitForFunction(
    () => document.querySelector('.st-art canvas').getBoundingClientRect().width > 420,
  )
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
  await page.screenshot({ path: 'web/public/social.png', animations: 'disabled' })
})
