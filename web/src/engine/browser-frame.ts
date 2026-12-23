import type { BrowserBrand } from './model'

// Logical dimensions at a 1280px image width. Geometry uses the same ratio
// for cropping, hit testing, perspective and export. Keep this import DOM-free.
const heights: Record<BrowserBrand, number> = {
  brave: 86,
  tor: 90,
  helium: 48,
  chrome: 88,
  safari: 56,
  edge: 88,
  arc: 46,
  dia: 50,
}

export function browserHeight(brand: BrowserBrand): number {
  return heights[brand] / 1280
}

// Tab strip, toolbar surface and address field, respectively.
const tabColors = {
  chrome: {
    light: ['#dfe7f4', '#fff', '#edf2fa'],
    dark: ['#1f2021', '#343538', '#222427'],
  },
  brave: {
    light: ['#e7e7ee', '#fff', '#f0f1f5'],
    dark: ['#24242e', '#393946', '#262631'],
  },
  tor: {
    light: ['#eff0f4', '#f8f8fb', '#fff'],
    dark: ['#23232c', '#30303b', '#1e1e27'],
  },
  edge: {
    light: ['#d9e5f1', '#f2f6fb', '#fff'],
    dark: ['#252a30', '#343538', '#222427'],
  },
} as const

// Toolbar symbols are drawn in a 20×20 grid. Materialize the immutable paths
// lazily so loading project geometry never needs a canvas or a browser.
const strokes = {
  back: 'M16.8 10H3.2M9.3 3.9 3.2 10l6.1 6.1',
  forward: 'M3.2 10h13.6m-6.1-6.1 6.1 6.1-6.1 6.1',
  left: 'M12.7 3.4 6.1 10l6.6 6.6',
  right: 'M7.3 3.4l6.6 6.6-6.6 6.6',
  down: 'M4.6 7.5 10 13l5.4-5.5',
  reload: 'M16.3 7A7 7 0 1 0 16.5 13M16.6 2.7v4.7H12',
  plus: 'M3.8 10h12.4M10 3.8v12.4',
  close: 'M5.2 5.2l9.6 9.6m0-9.6-9.6 9.6',
  globe:
    'M2.2 10a7.8 7.8 0 1 0 15.6 0 7.8 7.8 0 1 0-15.6 0M2.2 10h15.6M10 2.2C5.5 6 5.5 14 10 17.8 14.5 14 14.5 6 10 2.2Z',
  tune: 'M3 6.5h2.3m4.2 0H17M3 13.5h7.6m4.2 0H17M5.3 6.5a2.1 2.1 0 1 0 4.2 0 2.1 2.1 0 1 0-4.2 0M10.6 13.5a2.1 2.1 0 1 0 4.2 0 2.1 2.1 0 1 0-4.2 0',
  star: 'M10 2.2 12.4 7.3 18 8.1 14 12 14.9 17.5 10 14.9 5.1 17.5 6 12 2 8.1 7.6 7.3Z',
  favorites:
    'M7 3.3 9 7.3 13.4 8 10.1 11.2l.8 4.5-3.9-2-3.9 2 .8-4.5L.6 8 5 7.3ZM13.6 4.4H19M15.9 10H19M14.4 15.5H19',
  bookmark: 'M4.8 4a1.6 1.6 0 0 1 1.6-1.6h7.2A1.6 1.6 0 0 1 15.2 4v13.6L10 14l-5.2 3.6Z',
  sidebar:
    'M4.5 3.4h11a2.3 2.3 0 0 1 2.3 2.3v8.6a2.3 2.3 0 0 1-2.3 2.3h-11a2.3 2.3 0 0 1-2.3-2.3V5.7a2.3 2.3 0 0 1 2.3-2.3ZM7.4 3.4v13.2',
  split: 'M8.2 3.5H3.5Q2 3.5 2 5v10q0 1.5 1.5 1.5h4.7ZM11.8 3.5h4.7Q18 3.5 18 5v10q0 1.5-1.5 1.5h-4.7Z',
  tabs: 'M12.6 6.8V4.4a2 2 0 0 0-2-2H4.4a2 2 0 0 0-2 2v6.2a2 2 0 0 0 2 2h2.4M9 6.8h6.6a2 2 0 0 1 2 2v6.8a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V8.8a2 2 0 0 1 2-2Z',
  list: 'M4.4 3h11.2q2 0 2 2v10q0 2-2 2H4.4q-2 0-2-2V5q0-2 2-2ZM6.5 8.5 10 12l3.5-3.5',
  puzzle:
    'M3.2 4.6h4V3a2 2 0 0 1 4 0v1.6h4.2v4h1.3a2 2 0 0 1 0 4h-1.3v4.6h-4.3v-1.1a2.1 2.1 0 0 0-4.2 0v1.1H3V13h1.1a2.2 2.2 0 1 0 0-4.4H3V4.6Z',
  menu: 'M3 4.6h14M3 10h14M3 15.4h14',
  shield: 'M10 1.9Q14 4 17 4v5c0 3.9-3.1 7-7 9.1C6.1 16 3 12.9 3 9V4q3 0 7-2.1Z',
  broom:
    'M16.9 1.7 11 8.4M6.7 7.1l5.8 4.7m-6.1-4.2C6 10.3 4.3 12.7 1.7 14c2.5 2.8 6.6 4.2 10.4 4.2-.5-2.4-.2-4.1.4-6.4M6.6 14.8l-1.5 1.5M9 16.2l-.4 1.1',
  wallet:
    'M16.3 6V3.4c0-.9-.7-1.2-1.4-1L4 5.1a1.8 1.8 0 0 0-1.4 1.8v8.3c0 1.1.8 2 1.8 2h11.7q1.6 0 1.6-1.6V7.5q0-1.5-1.6-1.5H3.4M17.7 10h-3a1.7 1.7 0 0 0 0 3.4h3',
  page: 'M3 4.2h14V11H3ZM3 14.3h14M3 17.5h9',
  share:
    'M6.5 8H5q-1.7 0-1.7 1.7v6.9q0 1.5 1.7 1.5h10q1.7 0 1.7-1.5V9.7Q16.7 8 15 8h-1.5M10 12.3V1.6M6.4 5.2 10 1.6l3.6 3.6',
  link: 'M8.2 6.7l2.8-2.8a3.7 3.7 0 0 1 5.2 5.2l-2.8 2.8M6.6 8.1l-2.8 2.8A3.7 3.7 0 0 0 9 16.1l2.8-2.8M7.2 12.8l5.6-5.6',
  chat: 'M10 2.7c4.7 0 8.1 3.1 8.1 7.1s-3.4 7.1-8.1 7.1q-1.6 0-3-.5l-4.4 1.4L4 14.7A6.5 6.5 0 0 1 1.9 9.8c0-4 3.4-7.1 8.1-7.1Z',
}
type SymbolName = keyof typeof strokes
const paths = new Map<SymbolName, Path2D>()
const font = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
type Color = string | CanvasGradient
type Context = CanvasRenderingContext2D

// Ellipsize instead of squeezing long labels. Never treat the text as a
// navigable URL or load a favicon from the domain shown in the picture.
function fit(ctx: Context, text: string, limit: number) {
  const width = ctx.measureText(text).width
  if (width <= limit) return { text, width }
  const letters = Array.from(text)
  let low = 0
  let high = letters.length
  while (low < high) {
    const n = Math.ceil((low + high) / 2)
    if (ctx.measureText(letters.slice(0, n).join('') + '…').width <= limit) low = n
    else high = n - 1
  }
  const clipped = letters.slice(0, low).join('') + '…'
  return { text: clipped, width: ctx.measureText(clipped).width }
}

class Header {
  ctx: Context
  inset = 0
  w: number
  h: number
  brand: BrowserBrand
  title: string
  dark: boolean
  icon?: HTMLImageElement
  ink: string
  button: string
  dim: string
  rule: string
  constructor(
    ctx: Context,
    width: number,
    height: number,
    brand: BrowserBrand,
    title: string,
    dark: boolean,
    icon?: HTMLImageElement,
  ) {
    this.ctx = ctx
    this.w = width
    this.h = height
    this.brand = brand
    this.title = title.trim().replace(/[\r\n\t]/g, ' ')
    this.dark = dark
    this.icon = icon
    this.ink = dark ? '#f3f4f7' : '#212329'
    this.button = dark ? '#e2e4e9' : '#444850'
    this.dim = dark ? '#92959c' : '#9da2aa'
    this.rule = dark ? '#ffffff28' : '#20222f27'
  }
  rect(x: number, y: number, width: number, height: number, color: Color, r = 0, stroke?: string) {
    const c = this.ctx
    c.fillStyle = color
    if (!r) {
      c.fillRect(x, y, width, height)
      return
    }
    c.beginPath()
    c.roundRect(x, y, width, height, r)
    c.fill()
    if (stroke) {
      c.lineWidth = 1
      c.strokeStyle = stroke
      c.stroke()
    }
  }
  // Toolbar buttons move inside the outer curve. The material underneath
  // them must continue to the clipped edge on both sides.
  band(top: number, height: number, color: Color) {
    this.rect(-this.inset, top, this.w + 2 * this.inset, height, color)
  }
  dot(x: number, y: number, radius: number, color: string) {
    const c = this.ctx
    c.beginPath()
    c.arc(x, y, radius, 0, Math.PI * 2)
    c.fillStyle = color
    c.fill()
  }
  glyph(name: SymbolName, x: number, y: number, size = 20, color = this.button, weight = 1.7) {
    const c = this.ctx
    let path = paths.get(name)
    if (!path) {
      path = new Path2D(strokes[name])
      paths.set(name, path)
    }
    c.save()
    c.translate(x - size / 2, y - size / 2)
    c.scale(size / 20, size / 20)
    c.strokeStyle = color
    c.lineWidth = weight
    c.stroke(path)
    c.restore()
  }
  label(
    text: string,
    x: number,
    y: number,
    max: number,
    size: number,
    align: 'left' | 'center' = 'left',
    weight = 400,
  ) {
    if (!text || max < size) return 0
    const c = this.ctx
    c.font = weight + ' ' + size + 'px ' + font
    c.textAlign = align
    c.fillStyle = this.ink
    const visible = fit(c, text, max)
    c.fillText(visible.text, x, y + 0.4)
    return visible.width
  }
  lights(y: number) {
    for (const [i, color] of ['#ff5f57', '#ffbd2e', '#28c840'].entries()) {
      const x = 20 + i * 20
      this.dot(x, y, 6.65, this.dark ? '#0003' : '#0002')
      this.dot(x, y, 6.05, color)
    }
  }
  dots(x: number, y: number, vertical = false) {
    for (const d of [-5.7, 0, 5.7])
      this.dot(x + (vertical ? 0 : d), y + (vertical ? d : 0), 1.55, this.button)
  }
  profile(x: number, y: number) {
    const c = this.ctx
    const edge = this.brand === 'edge'
    const tone = edge ? '#627d9e' : '#456bba'
    this.dot(x, y, 11.6, edge ? '#d5e0ed' : '#d3e2ff')
    this.dot(x, y - 3.3, 3.75, tone)
    c.beginPath()
    c.moveTo(x - 7.3, y + 6.4)
    c.bezierCurveTo(x - 6, y, x + 6, y, x + 7.3, y + 6.4)
    c.quadraticCurveTo(x, y + 13.2, x - 7.3, y + 6.4)
    c.fill()
  }
  logo(x: number, y: number, size: number) {
    const image = this.icon
    if (!image?.complete || !image.naturalWidth || !image.naturalHeight) return false
    this.ctx.drawImage(image, x - size / 2, y - size / 2, size, size)
    return true
  }
  // The colored circuit control belongs to the address field. Its three
  // linked nodes are separate from the Tor Browser mark on a new tab.
  circuit(x: number, y: number) {
    const c = this.ctx
    const color = this.dark ? '#c298ff' : '#8042b7'
    c.beginPath()
    c.moveTo(x - 6, y + 6)
    c.lineTo(x, y - 6)
    c.lineTo(x + 6, y + 6)
    c.strokeStyle = color
    c.lineWidth = 2
    c.stroke()
    this.dot(x - 6, y + 6, 2.8, color)
    this.dot(x, y - 6, 2.8, color)
    this.dot(x + 6, y + 6, 2.8, color)
  }
  brave(x: number, y: number) {
    if (!this.logo(x, y, 21)) {
      this.glyph('shield', x, y, 21, '#fa5222', 2.6)
      this.glyph('shield', x, y, 11, '#fa5222', 3.1)
    }
    const c = this.ctx
    const a = x + 33
    // The triangular Rewards control sits beside Shields inside the field.
    const gradient = c.createLinearGradient(a - 5, y - 5, a + 6, y + 9)
    gradient.addColorStop(0, '#ff6038')
    gradient.addColorStop(0.55, '#f83c71')
    gradient.addColorStop(1, '#8227da')
    c.beginPath()
    c.moveTo(a, y - 8)
    c.lineTo(a + 9, y + 7)
    c.lineTo(a - 9, y + 7)
    c.closePath()
    c.strokeStyle = gradient
    c.lineWidth = 3.4
    c.stroke()
  }
  nav(x: number, y: number, step = 36) {
    this.glyph('back', x, y)
    this.glyph('forward', x + step, y, 20, this.dim)
    this.glyph('reload', x + step * 2, y)
  }
  tab(top: number, surface: string) {
    const { ctx: c, w, dark, brand } = this
    const tor = brand === 'tor'
    const edge = brand === 'edge'
    const left = edge ? 128 : 84
    const right = left + Math.min(tor ? 232 : 248, w * 0.33)
    const y = top / 2 + (tor ? 0 : 2.3)
    this.lights(top / 2)
    if (edge) this.glyph('list', 102, top / 2, 19, this.button, 1.5)
    if (tor) {
      this.rect(left, 4.8, right - left, top - 8, dark ? '#51515e' : '#fff', 7, this.rule)
    } else {
      // The selected Chromium tab joins the toolbar along a concave foot.
      const r = edge ? 7 : 10
      const t = 5.5
      c.beginPath()
      c.moveTo(left - 9, top + 0.6)
      c.quadraticCurveTo(left, top, left, top - 8)
      c.lineTo(left, t + r)
      c.quadraticCurveTo(left, t, left + r, t)
      c.lineTo(right - r, t)
      c.quadraticCurveTo(right, t, right, t + r)
      c.lineTo(right, top - 8)
      c.quadraticCurveTo(right, top, right + 9, top + 0.6)
      c.closePath()
      c.fillStyle = surface
      c.fill()
    }
    const label = this.title.match(/^https?:\/\/([^/?#\s]+)/i)?.[1] || this.title || 'New Tab'
    if (this.title || !this.logo(left + 20, y, 17)) {
      this.glyph('globe', left + 20, y, 17, this.button, 1.45)
    }
    this.label(label, left + 36, y, right - left - 74, 13.5, 'left', 500)
    this.glyph('close', right - 18, y, 15, this.button, 2)
    this.glyph('plus', right + 23, top / 2 + 1.5, 19)
    if (brand === 'chrome') {
      this.rect(w - 36, top / 2 - 14, 28, 28, dark ? '#ffffff14' : '#ffffff95', 9)
      this.glyph('down', w - 22, top / 2, 16, this.button, 2.4)
    } else if (tor || brand === 'brave') this.glyph('down', w - 22, top / 2, 18)
  }
  tabbed(compact: boolean, [strip, surface, field]: readonly [string, string, string]) {
    const { w, h, dark, brand } = this
    const tor = brand === 'tor'
    const brave = brand === 'brave'
    const edge = brand === 'edge'
    const chrome = brand === 'chrome'
    const top = compact ? 0 : h * 0.47
    const y = (top + h) / 2
    this.band(0, h, surface)
    if (!compact) {
      this.band(0, top, strip)
      this.tab(top, surface)
      this.nav(23, y)
      if (brave) this.glyph('bookmark', 133, y, 19)
    } else {
      this.lights(y)
      this.glyph('back', 97, y)
      this.glyph('reload', 129, y)
    }
    const l = compact ? 152 : brave ? Math.max(158, w * 0.147) : 118
    const r = w - (compact ? 51 : brave ? Math.max(156, w * 0.147) : tor ? 168 : edge ? 208 : 127)
    const fieldHeight = Math.min(34, h - top - 8)
    this.rect(
      l,
      y - fieldHeight / 2,
      r - l,
      fieldHeight,
      field,
      tor ? 6 : brave ? 9 : 19,
      tor || edge ? this.rule : undefined,
    )
    let textLeft = l + 38
    if (tor) {
      this.circuit(l + 18, y)
      this.rect(l + 34, y - 9, 1, 18, this.rule)
      this.glyph('globe', l + 51, y, 17)
      textLeft = l + 68
    } else if (edge) {
      this.glyph('globe', l + 19, y, 18, this.button, 1.45)
    } else {
      if (chrome) this.dot(l + 18, y, Math.min(12.5, fieldHeight / 2 - 2), dark ? '#3d4045' : '#fff')
      this.glyph('tune', l + 18, y, 17, this.button, 1.85)
    }
    this.label(this.title, textLeft, y, r - textLeft - (brave ? 74 : 40), 14.8)
    if (brave) this.brave(r - 53, y)
    else this.glyph('star', r - 19, y, 19)
    if (!compact) {
      if (tor) {
        this.glyph('broom', w - 141, y, 20)
        this.glyph('shield', w - 100, y)
        this.glyph('puzzle', w - 60, y)
      } else if (brave) {
        this.glyph('puzzle', w - 135, y)
        this.glyph('wallet', w - 97, y)
        this.glyph('sidebar', w - 59, y)
      } else if (edge) {
        this.glyph('puzzle', w - 184, y)
        this.glyph('split', w - 144, y)
        this.glyph('favorites', w - 104, y)
        this.profile(w - 62, y)
      } else {
        this.glyph('puzzle', w - 102, y)
        this.rect(w - 80, y - 10, 1, 20, this.rule)
        this.profile(w - 55, y)
      }
    }
    if (chrome || edge) this.dots(w - 21, y, chrome)
    else this.glyph('menu', w - 21, y)
  }
  safari(compact: boolean) {
    const { ctx: c, w, h, dark } = this
    const y = h / 2
    const background = c.createLinearGradient(0, 0, 0, h)
    background.addColorStop(0, dark ? '#393a3b' : '#f7f7f8')
    background.addColorStop(1, dark ? '#303032' : '#efeff0')
    this.band(0, h, background)
    const size = Math.min(36, h - 9)
    const capsule = (left: number, width: number, field = false) => {
      this.rect(left, y - size / 2 + 1.25, width, size, dark ? '#0003' : '#0000000d', 19)
      const fill = dark ? (field ? '#202124' : '#454648') : '#fffffffa'
      this.rect(left, y - size / 2, width, size, fill, 19, dark ? '#ffffff17' : '#0000000c')
    }
    this.lights(y)
    if (compact) {
      capsule(81, 69)
      this.glyph('sidebar', 100, y)
      this.glyph('left', 132, y, 18)
    } else {
      capsule(84, 55)
      this.glyph('sidebar', 103, y, 21, this.ink, 1.45)
      this.glyph('down', 125, y, 12, this.button, 2.4)
      capsule(149, 77)
      this.glyph('left', 169, y, 19, this.ink, 1.85)
      this.glyph('right', 206, y, 19, this.dim, 1.85)
    }
    const left = compact ? 162 : Math.max(241, w * 0.227)
    capsule(left, w - left * 2, true)
    this.glyph('page', left + 20, y, 17, this.button, 1.6)
    this.label(this.title, w / 2, y, w - left * 2 - 82, 14.5, 'center')
    this.glyph('reload', w - left - 19, y, 17, this.button, 1.7)
    capsule(w - 130, 116)
    this.glyph('share', w - 108, y - 0.8, 20, this.ink, 1.45)
    this.glyph('plus', w - 72, y, 21, this.ink, 1.55)
    this.glyph('tabs', w - 36, y, 19, this.ink, 1.55)
  }
  helium(compact: boolean) {
    // Dynamic layout with one open page and no redundant tab strip.
    const { w, h, dark } = this
    const y = h / 2
    this.band(0, h, dark ? '#222225' : '#fafafa')
    this.lights(y)
    this.nav(93, y, 32)
    const left = compact ? 181 : Math.max(198, w * 0.207)
    const size = Math.min(31, h - 9)
    this.rect(left, y - size / 2, w - left * 2, size, dark ? '#353539' : '#efeff1', 9)
    this.glyph('tune', left + 18, y, 17)
    this.label(this.title, w / 2, y, w - left * 2 - 74, 14.5, 'center')
    this.glyph('star', w - left - 18, y, 17)
    this.glyph('plus', w - 122, y)
    this.rect(w - 103, y - 9, 1, 18, this.rule)
    this.glyph('puzzle', w - 84, y, 18)
    this.glyph('split', w - 52, y, 18)
    this.glyph('menu', w - 19, y, 18)
  }
  arc(compact: boolean) {
    // Arc's optional toolbar stays visible when its tab sidebar is tucked away.
    const { ctx: c, w, h, dark } = this
    const y = h / 2
    const space = c.createLinearGradient(0, 0, w, h)
    space.addColorStop(0, dark ? '#283b51' : '#ccdeee')
    space.addColorStop(0.61, dark ? '#384260' : '#d4d8f4')
    space.addColorStop(1, dark ? '#463c57' : '#e5d7ee')
    this.band(0, h, space)
    this.lights(y)
    this.glyph('sidebar', 96, y, 20)
    this.rect(117, y - 10, 1, 20, this.rule)
    this.nav(138, y, 31)
    const width = this.label(this.title || 'New Tab', w / 2, y, w - 506, 14.5, 'center', 500)
    this.glyph('tune', (w - width) / 2 - 19, y, 16)
    this.glyph('link', (w + width) / 2 + 19, y, 17)
    if (!compact) {
      this.glyph('puzzle', w - 103, y, 18)
      this.rect(w - 81, y - 10, 1, 20, this.rule)
    }
    this.glyph('split', w - 57, y, 19)
    this.dots(w - 23, y)
  }
  dia(compact: boolean) {
    const { w, h, dark } = this
    const y = h / 2
    this.band(0, h, dark ? '#212122' : '#fafaf9')
    this.lights(y)
    this.glyph('sidebar', 96, y)
    this.glyph('left', 132, y, 17, this.button, 2)
    this.glyph('right', 162, y, 17, this.dim, 2)
    this.glyph('reload', 194, y, 18)
    const width = this.label(this.title || 'New Tab', w / 2, y, w - 500, 14.5, 'center', 500)
    this.glyph('globe', (w - width) / 2 - 17, y, 16, this.button, 1.45)
    this.glyph('down', (w + width) / 2 + 14, y, 13)
    if (!compact) this.glyph('split', w - 141, y, 18)
    this.glyph('link', w - 108, y, 19)
    const size = Math.min(30, h - 8)
    this.rect(w - 84, y - size / 2, 72, size, dark ? '#ffffff15' : '#ececeb', 17)
    this.glyph('chat', w - 66, y, 16, this.ink)
    this.label('Chat', w - 53, y, 39, 13.5, 'left', 550)
  }
}

/**
 * Draw at the current image-plane origin. Only the provided header strip is
 * touched, including under perspective transforms and during video export.
 * The optional brand icon must be a decoded local asset from the caller.
 */
export function drawBrowserHeader(
  ctx: CanvasRenderingContext2D,
  width: number,
  bar: number,
  brand: BrowserBrand,
  title: string,
  dark: boolean,
  icon?: HTMLImageElement,
  cornerRadius = 0,
  cropWidth = width,
): void {
  if (!(width > 0 && bar > 0) || !Number.isFinite(width + bar)) return
  // The actual crop selects a layout once. Resizing the preview or choosing
  // a different export resolution must not reflow the tab strip or the URL.
  const sourceBar = (bar * cropWidth) / width
  const compact = cropWidth < 640 || (heights[brand] > 60 && sourceBar < 40 - 1e-6)
  const boost = Math.min(1.26, Math.max(1, 1280 / cropWidth))
  const nominal = compact
    ? Math.min(width / 670, bar / 35)
    : Math.min(width / 860, (bar / heights[brand]) * boost)
  // Use the rounded rectangle's horizontal intersection at the top of
  // the outer controls. All distances here are in image-plane units.
  const top = bar * (compact || heights[brand] <= 60 ? 0.5 : 0.235) - 13 * nominal
  const radius = Math.min(width / 2, cornerRadius)
  const edge = radius > top ? radius - Math.sqrt(top * (2 * radius - top)) : 0
  const inset = Math.max(0, edge - 6 * nominal)
  const available = width - inset * 2
  const scale = Math.min(nominal, available / (compact ? 640 : 860))
  const w = available / scale
  const h = bar / scale
  ctx.save()
  try {
    ctx.beginPath()
    ctx.rect(0, 0, width, bar)
    ctx.clip()
    ctx.translate(inset, 0)
    ctx.scale(scale, scale)
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.textBaseline = 'middle'
    ctx.direction = 'ltr'
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px'
    if ('wordSpacing' in ctx) ctx.wordSpacing = '0px'
    if ('fontKerning' in ctx) ctx.fontKerning = 'normal'
    const frame = new Header(ctx, w, h, brand, title, dark, icon)
    frame.inset = inset / scale
    switch (brand) {
      case 'safari':
        frame.safari(compact)
        break
      case 'helium':
        frame.helium(compact)
        break
      case 'arc':
        frame.arc(compact)
        break
      case 'dia':
        frame.dia(compact)
        break
      default:
        frame.tabbed(compact, tabColors[brand][dark ? 'dark' : 'light'])
    }
    frame.band(h - 1, 1, frame.rule)
  } finally {
    ctx.restore()
  }
}
