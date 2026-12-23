// Runs in the engine test's existing page. Feed deterministic video colors
// through the same draw adapter used by real decoder frames.
export async function previewLayers() {
  const { Renderer } = await import('/src/engine/renderer.ts')
  const { createProject } = await import('/src/engine/model.ts')
  const check = (ok, message) => {
    if (!ok) throw new Error(message)
  }
  const target = document.createElement('canvas')
  target.width = 1200
  target.height = 675
  const source = document.createElement('video')
  Object.defineProperties(source, { readyState: { value: 2 }, seeking: { value: false } })
  const widths = []
  let color = '#ff0000'
  source.draw = (ctx, _sx, _sy, _sw, _sh, x, y, w, h) => {
    widths.push(ctx.canvas.width)
    ctx.fillStyle = color
    ctx.fillRect(x, y, w, h)
  }
  const media = { width: 320, height: 180, duration: 5, video: true }
  const doc = createProject(media)
  doc.tiltY = 8
  doc.zooms = [{ id: 'one', start: 0, end: 4, ease: 1, scale: 2, x: 0.5, y: 0.5 }]
  const renderer = new Renderer(target, false, true)
  const paint = (time, frame) => {
    renderer.draw(media, source, doc, time, frame)
    return target.getContext('2d').getImageData(600, 337, 1, 1).data
  }
  try {
    check(paint(0.1, 1)[0] > 245, 'Initial preview frame was not red')
    check(widths[0] <= 1920, 'Live playback exceeded the plane budget')
    paint(0.11, 1)
    paint(0.12, 1)
    check(widths.length === 1, 'Zoom uploaded a held frame again')
    color = '#0000ff'
    check(paint(0.13, 2)[2] > 245 && widths.length === 2, 'The next video frame was stale')
    const mask = { type: 'redact', color: '#00ff00', x: 0.4, x2: 0.6, y: 0.4, y2: 0.6, size: 3 }
    doc.annotations.push(mask)
    check(paint(0.14, 2)[1] > 245, 'A newly applied mask was absent')
    mask.color = '#ff0000'
    check(paint(0.15, 2)[0] > 245, 'A changed mask reused stale pixels')
    mask.x = 0.05
    mask.x2 = 0.15
    check(paint(0.16, 2)[2] > 245, 'The old masked area did not refresh')
    doc.tiltY = 0
    const reads = widths.length
    paint(0.17, 2)
    check(widths.length === reads, 'A held masked frame copied the source twice')
    color = '#00ff00'
    check(paint(0.18, 3)[1] > 245 && widths.length === reads + 1, 'Masked video froze')
    doc.tiltY = 8
    doc.annotations.length = 0
    paint(0.19)
    check(widths.at(-1) === 2400, 'The paused render retained the playback texture cap')
  } finally {
    renderer.dispose()
    target.width = target.height = 0
  }
}
