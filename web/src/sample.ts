import { createProject } from './engine/model'
import { createWork, makeThumb } from './projects'
import { exampleWallpaper } from './studio/stock'

/** Self-contained example source. Like an imported screenshot it remains editable offline. */
export async function sample() {
  const wallpaper = exampleWallpaper()
  const photo = new Image()
  photo.src = '/valley.webp'
  await Promise.all([photo.decode(), document.fonts.ready])
  const canvas = document.createElement('canvas')
  canvas.width = 1680
  canvas.height = 990
  const g = canvas.getContext('2d')!
  g.drawImage(photo, 0, 0, 1680, 1050)
  const shade = g.createLinearGradient(0, 0, 0, 990)
  shade.addColorStop(0, '#000f223b')
  shade.addColorStop(0.42, '#0e201f20')
  shade.addColorStop(1, '#0a1a0e40')
  g.fillStyle = shade
  g.fillRect(0, 0, 1680, 990)
  g.fillStyle = '#fff'
  g.font = '640 37px "Geist Variable",sans-serif'
  g.fillText('Offtrail', 113, 81)
  g.beginPath()
  g.moveTo(52, 85)
  g.lineTo(82, 40)
  g.lineTo(88, 50)
  g.lineTo(65, 85)
  g.closePath()
  g.fill()
  g.beginPath()
  g.moveTo(71, 85)
  g.lineTo(92, 56)
  g.lineTo(109, 85)
  g.closePath()
  g.fill()
  g.font = '500 21px "Geist Variable",sans-serif'
  g.textAlign = 'center'
  g.fillText('Destinations          Stays          Journal          About', 840, 73)
  g.lineWidth = 2
  g.strokeStyle = '#ffffffaa'
  g.beginPath()
  g.roundRect(1460, 39, 160, 52, 30)
  g.stroke()
  g.fillText('Plan a trip', 1540, 73)
  g.font = '500 20px "Geist Variable",sans-serif'
  g.fillText('B E L L U N O ,   I T A L Y', 840, 380)
  g.font = 'italic 136px Georgia,serif'
  g.fillText('The Dolomites', 840, 526)
  g.beginPath()
  g.roundRect(717, 582, 246, 64, 34)
  g.fill()
  g.fillStyle = '#232822'
  g.font = '550 22px "Geist Variable",sans-serif'
  g.fillText('Explore the valley', 840, 622)
  g.fillStyle = '#fff'
  g.font = '500 20px "Geist Variable",sans-serif'
  g.textAlign = 'left'
  g.fillText('Rocca Pietore    /    Veneto', 57, 934)
  g.font = '440 26px "Geist Variable",sans-serif'
  g.fillText('01    —    04', 1465, 934)
  const source = await new Promise<Blob>((ok, no) =>
    canvas.toBlob(b => (b ? ok(b) : no(new Error('Couldn’t load the example.'))), 'image/jpeg', 0.95),
  )
  const work = await createWork(source, 'Dolomites walkthrough', false, 5)
  work.thumb = makeThumb(canvas)
  work.width = canvas.width
  work.height = canvas.height
  work.mode = 'motion'
  const p = (work.doc = createProject({
    video: false,
    width: canvas.width,
    height: canvas.height,
    duration: 5,
  }))
  p.padding = 10
  p.radius = 20
  p.ratio = 16 / 9
  p.shadow = 50
  p.frame = 'browser'
  p.browserBrand = 'safari'
  p.frameTitle = 'offtrail.example'
  p.tiltY = -7
  p.tiltX = 3
  p.rotate = 1
  p.background = { ...p.background, type: 'image', image: await wallpaper, noise: 4 }
  p.clips = [
    { ...p.clips[0], end: 2.5 },
    { ...p.clips[0], id: 'take-2', start: 2.5, end: 5 },
  ]
  p.zooms = [
    { id: 'one', start: 1.04, end: 2.13, x: 0.53, y: 0.53, scale: 1.32, ease: 0.45, tiltY: 8 },
    { id: 'two', start: 3.26, end: 4.34, x: 0.91, y: 0.15, scale: 1.52, ease: 0.5, tiltX: -4 },
  ]
  p.captions = [
    {
      id: 'note',
      start: 1.45,
      end: 2.8,
      x: 0.5,
      y: 0.91,
      text: 'Explore the valley',
      effect: 'rise',
      color: '#ffffff',
      background: '#111621',
      size: 36,
    },
  ]
  work.cursor = 0.48
  return work
}
