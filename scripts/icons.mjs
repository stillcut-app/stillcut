import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { Resvg } from '@resvg/resvg-js'
const dir = 'web/public/'
const logo = readFileSync(dir + 'stillcut.svg', 'utf8')
const shape = logo
  .slice(logo.indexOf('<path'), logo.indexOf('</svg>'))
  .replace(/fill="[^"]+"/g, 'fill="white"')
const mark = logo
  .replace('viewBox="0 0 40 40"', 'viewBox="-8 -8 56 56"')
  .replace(
    '<defs>',
    `<defs><linearGradient id="paper" x2=".25" y2="1"><stop stop-color="#fff"/><stop offset="1" stop-color="#eaf1ff"/></linearGradient>`,
  )
  .replace(
    '</defs>',
    '</defs><rect x="-7.7" y="-7.7" width="55.4" height="55.4" rx="12.8" fill="url(#paper)" stroke="#d3d9e3" stroke-opacity=".7" stroke-width=".5"/>',
  )
const icon = (svg, width, path) =>
  writeFileSync(
    path,
    new Resvg(svg, { fitTo: { mode: 'width', value: width }, font: { loadSystemFonts: false } })
      .render()
      .asPng(),
  )
for (const width of [192, 512, 180]) icon(mark, width, dir + 'icon-' + width + '.png')
icon(mark, 1024, dir + 'app.png')
icon(logo, 160, dir + 'mark.png')
const mono = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40">${shape}</svg>`
mkdirSync('desktop/icons', { recursive: true })
icon(mono, 42, 'desktop/icons/TrayTemplate.png')
icon(mark, 32, 'desktop/icons/32x32.png')
icon(mark, 128, 'desktop/icons/128x128.png')
icon(mark, 256, 'desktop/icons/128x128@2x.png')
icon(mark, 512, 'desktop/icons/icon.png')
