// The fictional site inside the walkthrough. This is the only imported movie.
// One deterministic eight-second visit, created without a device or network.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { Resvg } from '@resvg/resvg-js'
import {
  arc,
  clip,
  encode,
  fill,
  ink,
  loadImage,
  media,
  middle,
  mix,
  paint,
  Path2D,
  pointer,
  press,
  rect,
  root,
  sourceFile,
  step,
  surface,
  work,
} from './stage.mjs'

export const visit = {
  width: 1920,
  height: 1080,
  button: [960, 660],
  click: 192,
  cut: [120, 360],
  duration: 480,
}
// Reuse the project's own vector geometry. Evaluate only the pure artwork
// construction in an isolated context, without the WebP writer or its imports.
async function summit() {
  const script = readFileSync(join(root, 'scripts/summit.mjs'), 'utf8')
  const a = script.search(/let\s+s\s*=\s*724152/)
  const b = script.search(/const\s+raster\s*=\s*new Resvg/)
  if (a < 0 || b < a) throw Error('Update the Summit layer boundaries to match scripts/summit.mjs')
  const scene = runInNewContext(script.slice(a, b) + '\n;scene', Object.create(null), {
    timeout: 3000,
    codeGeneration: { strings: false, wasm: false },
  })
  const defs = scene.slice(0, scene.indexOf('</defs>') + 7)
  const layers = scene.split(/<use href="#cabin" [^>]+\/>/)
  if (layers.length !== 3) throw Error('Two gondolas expected in the original illustration')
  const toImage = svg => loadImage(new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng())
  const far = await toImage(layers[0] + '</svg>')
  const near = await toImage(defs + layers[2])
  const cabin = await toImage(
    defs.replace(
      /width="1920" height="1344" viewBox="0 0 1600 1120"/,
      'width="720" height="920" viewBox="-20 -225 360 460"',
    ) + '<use href="#cabin"/></svg>',
  )
  return function landscape(g, f) {
    const t = step(f, 124, 564, 1.35)
    const k = 1.2 * (1.015 + 0.092 * t)
    g.save()
    g.translate(960, 540)
    g.scale(k, k)
    g.translate(-800 - 71 * t, -527 - 18 * t)
    paint(g, far, rect(0, 0, 1600, 1120))
    function car(x, y, z, offset) {
      // The bogie's contact point follows the original cable's exact slope.
      g.save()
      g.translate(x + offset + z * 102, y - (offset * 536) / 1746 - z * 183)
      g.rotate(0.008 * Math.sin(f / 31 + z))
      g.scale(z, z)
      paint(g, cabin, rect(-122, -42, 360, 460))
      g.restore()
    }
    // At cruising speed the cars travel in opposite directions.
    car(306, 580, 0.31, -0.34 * (f - 291))
    car(930, 507, 1.05, 1.13 * (f - 291))
    paint(g, near, rect(-26 * t, 0, 1600 + 30 * t, 1120))
    g.restore()
  }
}

export async function makeVisit() {
  const { width: w, height: h, button, click } = visit
  const [canvas, g] = surface(w, h)
  const photo = await loadImage(join(media, 'valley.webp'))
  const terrain = await summit()
  const offtrail = new Path2D('M0 45 L30 0 L36 10 L13 45 Z M19 45 L40 16 L57 45 Z')
  const [site, hud] = surface(w, h)
  const shade = hud.createLinearGradient(0, 0, 0, h)
  shade.addColorStop(0, '#081b3394')
  shade.addColorStop(0.28, '#0e201f38')
  shade.addColorStop(0.57, '#101d2044')
  shade.addColorStop(1, '#0f191942')
  fill(hud, rect(0, 0, w, h), shade)
  hud.save()
  hud.translate(59, 52)
  hud.fillStyle = '#fff'
  hud.fill(offtrail)
  hud.restore()
  ink('Offtrail', 42, 650, -0.035).at(hud, 202, 75, '#fff')
  let x = 0
  const nav = ['Destinations', 'Stays', 'Journal', 'About'].map(label => ink(label, 23, 480, -0.012))
  x = (w - nav.reduce((n, k) => n + k.w, 0) - 52 * 3) / 2
  for (const word of nav) {
    word.at(hud, x + word.w / 2, 76, '#fff')
    x += word.w + 52
  }
  hud.strokeStyle = '#ffffffaa'
  hud.lineWidth = 1.6
  hud.beginPath()
  hud.roundRect(1660, 42, 190, 67, 34)
  hud.stroke()
  ink('Plan a trip', 23, 520, -0.015).at(hud, 1755, 75, '#fff')
  ink('Rocca Pietore    /    Veneto', 22, 500, -0.017).at(hud, 202, 1000, '#fff')
  ink('01    —    02', 23, 520, -0.016).at(hud, 1786, 1000, '#fff')
  ink('Belluno, Italy', 31, 480, -0.018).at(hud, 960, 381, '#fff')
  ink('The Dolomites', 146, 520, -0.062).at(hud, 960, 507, '#fff')
  const action = ink('Explore the valley', 29, 550, -0.025)
  function draw(f) {
    const reveal = step(f, click + 4, click + 44, 2.4)
    if (reveal < 1) {
      const progress = step(f, -110, 300, 1.42)
      const k = Math.max(w / photo.width, h / photo.height) * (1.005 + progress * 0.046)
      paint(g, photo, middle(960, 540 + 18 * (progress - 0.52), photo.width * k, photo.height * k))
      g.drawImage(site, 0, 0)
      const hover = step(f, 159, 171)
      const touch = press(f, click)
      const scale = 1 + hover * 0.035 - touch * 0.07
      g.save()
      g.translate(...button)
      g.scale(scale, scale)
      fill(g, middle(0, 0, 326, 80), '#fff', 41)
      action.at(g, 0, 0)
      g.restore()
      const wandering = step(f, -42, 76)
      const p = arc(
        [mix(1575, 1310, wandering), mix(213, 331, wandering)],
        [1096, 674],
        step(f, 112, 180, 1.95),
        -48,
      )
      pointer(g, ...p, 0.99, touch)
    }
    if (reveal === 1) terrain(g, f)
    else if (reveal > 0) {
      const r = middle(960, mix(button[1], 540, reveal), mix(0, 1970, reveal), mix(0, 1120, reveal))
      clip(g, r, Math.sin(reveal * Math.PI) * 74, () => terrain(g, f))
    }
    return canvas
  }
  return draw
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const draw = await makeVisit(),
    canvas = draw(0)
  const [sheet, g] = surface(1440, 810)
  ;[0, 120, 165, 191, 202, 216, 240, 312, 359].forEach((frame, i) => {
    g.drawImage(draw(frame), (i % 3) * 480, Math.floor(i / 3) * 270, 480, 270)
  })
  writeFileSync(join(work, 'source-sheet.jpg'), sheet.encodeSync('jpeg', 94))
  if (!process.argv.includes('--sheet')) {
    await encode({ canvas, end: visit.duration, filename: sourceFile, crf: 13, draw })
    console.log('Prepared Offtrail.mp4 for capture.')
  }
}
