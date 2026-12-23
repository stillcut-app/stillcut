import { createProject, type Project } from '../engine/model'
import { loadImage } from '../engine/media'
import { createWork, makeThumb } from '../projects'
import { sample } from '../sample'
import { starters, type Blank, type Starter, type StarterRequest } from './starters'

function solid(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
  r = 0,
) {
  c.beginPath()
  c.roundRect(x, y, w, h, r)
  c.fillStyle = color
  c.fill()
}
function text(
  c: CanvasRenderingContext2D,
  s: string,
  x: number,
  y: number,
  size: number,
  color = '#ffffff',
  weight = 500,
) {
  c.font = weight + ' ' + size + 'px "Geist Variable",sans-serif'
  c.fillStyle = color
  c.fillText(s, x, y)
}

function graph(c: CanvasRenderingContext2D) {
  solid(c, 0, 0, 1440, 840, '#141422')
  const muted = '#a5a4be'
  for (let i = 0; i < 3; i++) solid(c, 66 + i * 13, 91 - i * 10, 8, 18 + i * 10, '#b3a5ff', 4)
  text(c, 'Pulse', 116, 105, 42, '#faf9ff', 650)
  text(c, 'Overview', 512, 101, 28)
  text(c, 'Activity', 720, 101, 28, muted)
  text(c, 'Audience', 903, 101, 28, muted)
  solid(c, 1210, 54, 164, 68, '#303044', 16)
  text(c, 'Export', 1248, 99, 26)
  solid(c, 0, 161, 1440, 2, '#303047')
  text(c, 'Weekly visits', 68, 249, 30, muted)
  text(c, '24,802', 64, 351, 90, '#fff', 570)
  solid(c, 394, 296, 151, 51, '#1b3c39', 26)
  text(c, '↗ 18.4%', 413, 331, 25, '#68e0ae')
  for (let i = 0; i < 5; i++) solid(c, 70, 428 + i * 73, 1300, 2, '#333348')
  for (const [i, name] of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].entries())
    text(c, name, 70 + i * 206, 789, 26, muted)
  const values = [
    638, 602, 624, 548, 493, 524, 575, 571, 514, 535, 470, 432, 507, 513, 476, 389, 412, 474, 434, 451, 374,
  ]
  c.beginPath()
  c.moveTo(70, values[0])
  for (let i = 1; i < values.length; i++)
    c.bezierCurveTo(
      70 + 65 * (i - 0.5),
      values[i - 1],
      70 + 65 * (i - 0.5),
      values[i],
      70 + 65 * i,
      values[i],
    )
  c.lineWidth = 7
  c.strokeStyle = '#bba4ff'
  c.stroke()
  c.lineTo(1370, 721)
  c.lineTo(70, 721)
  const grad = c.createLinearGradient(0, 356, 0, 724)
  grad.addColorStop(0, '#a880ffb0')
  grad.addColorStop(1, '#755cf500')
  c.fillStyle = grad
  c.fill()
  solid(c, 1360, 364, 20, 20, '#ffffff', 10)
}
function scheduler(c: CanvasRenderingContext2D) {
  solid(c, 0, 0, 1440, 840, '#ffffff')
  solid(c, 0, 0, 395, 840, '#f3f5f8')
  text(c, 'Daybook', 58, 108, 44, '#1a202b', 665)
  ;['Inbox', 'Today', 'Upcoming', 'Personal'].forEach((label, i) => {
    if (i === 1) solid(c, 30, 150 + i * 94, 330, 76, '#e1e9ff', 16)
    solid(c, 62, 178 + i * 94, 20, 20, ['#78869f', '#4975fa', '#eaa344', '#23b593'][i], 6)
    text(c, label, 110, 200 + i * 94, 32, i === 1 ? '#2451c9' : '#4a5770')
  })
  text(c, 'Today', 490, 153, 69, '#1f2636', 640)
  text(c, 'Monday, 9 Jun', 491, 217, 31, '#646b7a')
  solid(c, 1090, 104, 248, 86, '#3b65ed', 18)
  text(c, '+  Add task', 1123, 159, 34)
  ;['Review launch copy', 'Record the walkthrough', 'Share with the team'].forEach((label, i) => {
    const y = 324 + i * 135
    solid(c, 486, y + 81, 850, 2, '#e6e9ef')
    solid(c, 491, y - 10, 46, 46, i === 0 ? '#3775ef' : '#b4bccf', 23)
    if (i === 0) text(c, '✓', 500, y + 24, 31)
    else solid(c, 495, y - 6, 38, 38, '#ffffff', 19)
    text(c, label, 570, y + 25, 36, i === 0 ? '#788096' : '#232736')
  })
}
async function art(id: Starter | 'blank', blank?: Blank) {
  const canvas = document.createElement('canvas')
  canvas.width = blank?.width ?? (id === 'poster' ? 1200 : 1440)
  canvas.height = blank?.height ?? (id === 'poster' ? 1200 : 840)
  const { width: w, height: h } = canvas
  const c = canvas.getContext('2d')
  if (!c) throw new Error('Can’t create this canvas. Try a smaller size.')
  await document.fonts.ready
  if (blank) solid(c, 0, 0, w, h, blank.color)
  else if (id === 'pulse') graph(c)
  else if (id === 'focus') scheduler(c)
  else {
    const source = await loadImage(
      id === 'summit' ? '/summit.webp' : id === 'poster' ? '/valley.webp' : '/iris.svg',
    )
    const scale = Math.max(w / source.naturalWidth, h / source.naturalHeight)
    const dw = scale * source.naturalWidth,
      dh = scale * source.naturalHeight
    c.drawImage(source, (w - dw) * 0.5, (h - dh) * 0.5, dw, dh)
    if (id === 'poster') {
      const grad = c.createLinearGradient(0, 460, 0, 1200)
      grad.addColorStop(0, '#05141103')
      grad.addColorStop(1, '#091915b0')
      c.fillStyle = grad
      c.fillRect(0, 0, w, h)
    }
  }
  return canvas
}

// A user's own image inherits only the design and timing. Teaching callouts
// or a mock pointer from example content would point to the wrong places.
function style(p: Project, id: Starter, custom: boolean) {
  const gradient = (color: string, end: string, angle: number) => {
    p.background = { ...p.background, type: 'gradient', color, end, angle }
  }
  p.ratio = id === 'poster' ? 1 : 16 / 9
  if (id === 'pulse') {
    gradient('#edddfe', '#9184fa', 120)
    Object.assign(p, {
      padding: 9,
      shadow: 58,
      radius: 20,
      frame: 'browser',
      browserBrand: 'helium',
      browserDark: true,
      frameTitle: custom ? '' : 'pulse.example',
      tiltY: 6,
      tiltX: -3,
      rotate: -3,
    })
  }
  if (id === 'summit') {
    gradient('#fcedce', '#f7a166', 138)
    Object.assign(p, { padding: 8, shadow: 42, radius: 26, border: 3 })
    if (!custom)
      p.annotations = [
        { type: 'pin', id: 'base', x: 0.19, y: 0.27, color: '#ed4e29', size: 48, text: '1' },
        { type: 'arrow', id: 'route', x: 0.25, y: 0.3, x2: 0.43, y2: 0.42, color: '#ed4e29', size: 11 },
        { type: 'pin', id: 'end', x: 0.76, y: 0.68, color: '#ed4e29', size: 48, text: '2' },
      ]
  }
  if (id === 'focus' || id === 'valley') {
    p.background = { ...p.background, type: 'image', image: id === 'focus' ? '/tide.svg' : '/glacier.svg' }
    Object.assign(p, {
      padding: 9,
      radius: 20,
      shadow: 48,
      frame: id === 'focus' ? 'mac' : 'browser',
      browserBrand: id === 'valley' ? 'safari' : undefined,
      frameTitle: custom ? '' : 'Daybook',
    })
    p.zooms = [
      { id: 'one', start: 0.6, end: 2.55, x: 0.82, y: 0.24, scale: 1.55, ease: 0.55 },
      { id: 'two', start: 2.6, end: 4.7, x: 0.43, y: 0.55, scale: 1.45, ease: 0.53 },
    ]
    if (id === 'focus' && !custom)
      p.pointer = {
        x: 0.53,
        y: 0.73,
        enabled: true,
        color: '#2165f5',
        style: 'classic',
        size: 48,
        halo: true,
        smooth: 30,
        follow: true,
        pulse: true,
        path: [
          { time: 0, x: 0.53, y: 0.74 },
          { time: 0.94, x: 0.84, y: 0.18 },
          { time: 2.14, x: 0.84, y: 0.18 },
          { time: 3.2, x: 0.358, y: 0.56 },
          { time: 5, x: 0.358, y: 0.56 },
        ],
        clicks: [
          { time: 1.1, x: 0.84, y: 0.18 },
          { time: 3.4, x: 0.358, y: 0.56 },
        ],
      }
  }
  if (id === 'poster') {
    p.annotations = [
      {
        type: 'text',
        id: 'title',
        x: 0.068,
        y: 0.745,
        size: 92,
        color: '#ffffff',
        text: custom ? 'Your story' : 'Into the Alps',
      },
      {
        type: 'text',
        id: 'tagline',
        x: 0.074,
        y: 0.872,
        size: 26,
        color: '#ffffff',
        text: custom ? 'EDIT THIS TEXT' : 'FIELD NOTES     /     01',
      },
    ]
  }
  if (id === 'intro') {
    p.zooms = [{ id: 'pan', start: 0.1, end: 4.9, ease: 2.3, x: 0.41, y: 0.25, scale: 1.32 }]
    p.captions = [
      {
        id: 'title',
        text: 'Coming soon.',
        start: 0.14,
        end: 4.8,
        x: 0.5,
        y: 0.48,
        effect: 'rise',
        size: 120,
        color: '#ffffff',
        background: 'transparent',
      },
      {
        id: 'sub',
        text: 'A FIRST LOOK',
        start: 0.54,
        end: 4.7,
        x: 0.5,
        y: 0.65,
        effect: 'fade',
        size: 29,
        color: '#ffffff',
        background: 'transparent',
      },
    ]
  }
}

export async function makeStarter(request: StarterRequest) {
  const { id } = request
  if (id === 'valley' && !request.source) return sample()
  const file = request.id === 'blank' ? undefined : request.source
  const template = starters.find(s => s.id === id)
  const canvas = file ? undefined : await art(id, request.id === 'blank' ? request.options : undefined)
  const url = file ? URL.createObjectURL(file) : ''
  try {
    const image = canvas ?? (await loadImage(url))
    const width = 'naturalWidth' in image ? image.naturalWidth : image.width
    const height = 'naturalHeight' in image ? image.naturalHeight : image.height
    const source =
      file ??
      (await new Promise<Blob>((ok, no) =>
        canvas!.toBlob(b => (b ? ok(b) : no(new Error('Couldn’t create the canvas.'))), 'image/png'),
      ))
    const work = await createWork(
      source,
      (file?.name.replace(/\.[^.]+$/, '') || template?.name || 'Blank canvas').slice(0, 100),
      false,
      template?.motion ? 5 : 0,
    )
    work.width = width
    work.height = height
    work.thumb = makeThumb(image)
    work.mode = template?.motion ? 'motion' : 'static'
    const doc = (work.doc = createProject({ width, height, duration: 5, video: false }))
    if (id !== 'blank') style(doc, id, !!file)
    work.cursor = id === 'intro' ? 1.2 : id === 'focus' ? 0.12 : 0
    return work
  } finally {
    if (url) URL.revokeObjectURL(url)
  }
}
