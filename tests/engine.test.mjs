import test from 'node:test'
import assert from 'node:assert/strict'

// Projects use TypeScript with erasable syntax. Node 22.12 needs --experimental-strip-types.
const suite = process.features.typescript ? test : test.skip

suite(
  'Paused video waits for real drawable pixels without blocking ready players or leaking callbacks',
  async () => {
    const { videoFrameReady } = await import('../web/src/engine/video-ready.ts')
    const original = globalThis.VideoFrame
    const video = new EventTarget()
    video.readyState = 4
    let drawable = true
    let pending
    let closed = 0
    video.requestVideoFrameCallback = callback => {
      pending = callback
      return 0
    }
    video.cancelVideoFrameCallback = id => {
      assert.equal(id, 0)
      pending = undefined
    }
    globalThis.VideoFrame = class {
      constructor(source) {
        assert.equal(source, video)
        if (!drawable) throw new DOMException('No frame yet', 'InvalidStateError')
      }
      close() {
        closed++
      }
    }
    try {
      await videoFrameReady(video)
      assert.equal(closed, 1)
      assert.equal(pending, undefined)
      drawable = false
      const first = videoFrameReady(video)
      assert.equal(typeof pending, 'function')
      drawable = true
      pending()
      await first
      assert.equal(pending, undefined)
      assert.equal(closed, 2)

      drawable = false
      const ctrl = new AbortController()
      const canceled = videoFrameReady(video, ctrl.signal)
      ctrl.abort()
      await assert.rejects(canceled, { name: 'AbortError' })
      assert.equal(pending, undefined)
      const replaced = videoFrameReady(video)
      video.dispatchEvent(new Event('emptied'))
      await assert.rejects(replaced, /readable video frame/)
      assert.equal(pending, undefined)

      // Frozen WebViews may not emit another frame callback while hidden.
      const hidden = videoFrameReady(video)
      drawable = true
      await hidden
      assert.equal(pending, undefined)
      assert.equal(closed, 3)
    } finally {
      if (original) globalThis.VideoFrame = original
      else delete globalThis.VideoFrame
    }
  },
)

suite(
  'Only a wholly unedited recording can use the original file, across JSON key order changes',
  async () => {
    const { createProject } = await import('../web/src/engine/model.ts')
    const { untouchedVideo } = await import('../web/src/engine/encoding.ts')
    const media = { width: 640, height: 360, duration: 6, video: true }
    const reverse = obj => Object.fromEntries(Object.entries(obj).reverse())
    const doc = reverse(createProject(media))
    doc.crop = reverse(doc.crop)
    doc.clips = [reverse({ ...doc.clips[0], id: 'local-copy' })]
    assert(untouchedVideo(media, doc))
    for (const edit of [
      { crop: { ...doc.crop, x: 0.001 } },
      { annotations: [{ type: 'redact' }] },
      { clips: [{ ...doc.clips[0], end: 5.999 }] },
      { clips: [{ ...doc.clips[0], muted: true }] },
      { clips: [{ ...doc.clips[0], volume: 0.8 }] },
      { watermark: 'Test' },
      { futureEdit: true },
    ])
      assert.equal(untouchedVideo(media, { ...doc, ...edit }), false)
  },
)

suite(
  'Compression sets ordered video and audio targets for low, fractional and high frame rates',
  async () => {
    const { encoderRates } = await import('../web/src/engine/encoding.ts')
    for (const [width, height] of [
      [640, 360],
      [1920, 1080],
      [3840, 2160],
    ]) {
      const size = { width, height }
      for (const fps of [1, 30000 / 1001, 60, 120]) {
        const compact = encoderRates(size, fps, 'compact')
        const balanced = encoderRates(size, fps, 'balanced')
        const high = encoderRates(size, fps, 'high')
        assert.deepEqual(encoderRates(size, fps), balanced)
        assert(compact.video < balanced.video && balanced.video < high.video)
        assert(compact.audio < balanced.audio && balanced.audio < high.audio)
      }
      for (const fps of [0, NaN, 121]) assert.throws(() => encoderRates(size, fps), /120 fps/)
    }
  },
)

suite('Filmstrip sampling stays inside visible, reordered clips and cropped source pixels', async () => {
  const { filmCells, tileBounds } = await import('../web/src/engine/filmstrip.ts')
  const long = filmCells(
    [{ start: 0, end: 1800, speed: 1 }],
    { start: 44500, end: 47000, px: 50, viewport: 1000 },
    true,
  )
  assert(long.length > 10 && long.length <= 22)
  assert(long.every(cell => cell.time > 887 && cell.time < 943))
  const cells = filmCells(
    [
      { start: 7, end: 11, speed: 2 },
      { start: 0, end: 1, speed: 0.5 },
    ],
    { start: 0, end: 1200, px: 300, viewport: 1200 },
    false,
  )
  assert(cells.some(c => c.time < 1) && cells.some(c => c.time > 7))
  assert(cells.every(c => c.time > c.start && c.time < c.end))
  assert(cells.every(c => (c.x < 600 ? c.time > 7 && c.x + c.width <= 600.001 : c.time < 1)))
  const size = { width: 640, height: 360 }
  const box = tileBounds(size, { x: 0.251, y: 0.251, width: 0.498, height: 0.498 })
  assert(box.x >= 161 && box.y >= 91 && box.x + box.width <= 479 && box.y + box.height <= 269)
  assert.equal(tileBounds(size, { x: 0, y: 0, width: 0.0001, height: 1 }), undefined)
})

suite('Timeline resolves reordered cuts, speed changes, exact boundaries and endpoints', async () => {
  const { duration, locate, createProject } = await import('../web/src/engine/model.ts')
  const project = createProject({ width: 800, height: 600, duration: 12, video: true })
  const clip = project.clips[0]
  project.clips = [
    { ...clip, start: 5, end: 9, speed: 2 },
    { ...clip, start: 1, end: 3, speed: 0.5 },
  ]
  assert.equal(duration(project), 6)
  assert.equal(locate(project, -1).sourceTime, 5)
  assert.equal(locate(project, 1.5).sourceTime, 8)
  assert.equal(locate(project, 2).sourceTime, 1)
  assert.equal(locate(project, 4).sourceTime, 2)
  assert.equal(locate(project, 60).sourceTime, 3)
})

suite('A trim ending at the playhead cannot display the discarded frame', async () => {
  const { frameTime, locate, createProject } = await import('../web/src/engine/model.ts')
  const project = createProject({ width: 1280, height: 720, duration: 1800, video: true })
  const clip = project.clips[0]
  assert.equal(frameTime(locate(project, 1220)), 1220)
  project.clips = [{ ...clip, end: 1220 }]
  assert.equal(frameTime(locate(project, 1220)), 1219.999)
  project.clips.push({ ...clip, start: 5, end: 10, speed: 2 })
  assert.equal(frameTime(locate(project, 1220)), 5)
  assert.equal(frameTime(locate(project, 1221)), 7)
  assert.equal(frameTime(locate(project, 1222.5)), 9.999)
  project.clips = [{ ...clip, start: 0.0001, end: 0.0005 }]
  assert.equal(frameTime(locate(project, 99)), 0.0001)
})

suite('Crop, preview resolution and animated 3D projection agree with hit testing', async () => {
  const { createProject } = await import('../web/src/engine/model.ts')
  const { geometry, outputSize, zoomWeight } = await import('../web/src/engine/geometry.ts')
  const img = { width: 2560, height: 1440, duration: 0, video: false }
  const doc = createProject(img)
  doc.crop = { x: 0.1, y: 0.1, width: 0.75, height: 0.5 }
  assert.deepEqual(outputSize(img, doc), { width: 1920, height: 720 })
  doc.ratio = 9 / 16
  const size = outputSize(img, doc, { format: 'mp4', resolution: 720 })
  assert.deepEqual(size, { width: 720, height: 1280 })
  const zoom = {
    id: 'item',
    start: 0.2,
    end: 1,
    x: 0.3,
    y: 0.7,
    ease: 0.6,
    scale: 1.75,
    tiltX: 22,
    tiltY: -23,
  }
  doc.zooms = [zoom]
  doc.frame = 'browser'
  doc.padding = 8
  doc.tiltX = -15
  doc.tiltY = 12
  doc.rotate = 8
  assert.equal(zoomWeight(zoom, 0), 0)
  assert(Math.abs(zoomWeight(zoom, 0.6) - 1) < 1e-8)
  assert.equal(zoomWeight(zoom, 1), 0)
  for (const t of [0, 0.21, 0.36, 0.58, 0.8, 1.03]) {
    const transform = geometry(img, doc, size, t)
    for (const x of [0, 0.1, 0.2, 0.5, 0.95, 1])
      for (const y of [0, 0.3, 0.7, 1]) {
        const match = transform.canvasToSource(transform.sourceToCanvas({ x, y }))
        assert(Math.abs(match.x - x) < 1e-8 && Math.abs(match.y - y) < 1e-8)
      }
  }
})

suite('Zoom keeps the chosen source point centered through rotation, tilt and framing', async () => {
  const { createProject } = await import('../web/src/engine/model.ts')
  const { geometry } = await import('../web/src/engine/geometry.ts')
  const media = { width: 1920, height: 1080, duration: 5, video: true }
  const doc = createProject(media)
  const focus = { id: 'target', start: 1, end: 3, x: 0.7, y: 0.5, scale: 2, ease: 0.25 }
  doc.zooms = [focus]
  for (const rotate of [0, 30, 90, -135]) {
    doc.rotate = rotate
    const point = geometry(media, doc, media, 2).sourceToCanvas(focus)
    assert(Math.abs(point.x - 960) < 1e-8 && Math.abs(point.y - 540) < 1e-8)
  }
  doc.crop = { x: 0.15, y: 0.08, width: 0.7, height: 0.84 }
  doc.padding = 8
  doc.frame = 'browser'
  doc.scale = 0.91
  doc.x = 0.06
  doc.y = -0.03
  doc.zooms = [{ ...focus, x: 0.6, y: 0.46, tiltX: 24, tiltY: -33, rotate: 14 }]
  const transform = geometry(media, doc, media, 2)
  const center = { x: media.width * 0.56, y: media.height * 0.47 }
  const hit = transform.canvasToSource(center)
  assert(Math.abs(hit.x - 0.6) < 1e-8 && Math.abs(hit.y - 0.46) < 1e-8)
})

suite('Zoom preserves the original easing and pan limits on a flat capture', async () => {
  const { createProject } = await import('../web/src/engine/model.ts')
  const { geometry } = await import('../web/src/engine/geometry.ts')
  const media = { width: 1920, height: 1080, duration: 5, video: true }
  const doc = createProject(media)
  doc.zooms = [{ id: 'edge', start: 0, end: 3, x: 1, y: 0.5, scale: 2, ease: 1 }]
  for (const t of [0, 0.5, 1, 2.5, 3]) {
    const point = geometry(media, doc, media, t).sourceToCanvas({ x: 1, y: 0.5 })
    assert(Math.abs(point.x - media.width) < 1e-8)
  }
  assert.equal(geometry(media, doc, media, 0.5).scale, 1.5)
})

suite('Indexed output pages preserve header rewrites, gaps and writes across boundaries', async () => {
  const { Spool, PAGE } = await import('../web/src/engine/spool.ts')
  const stream = new Spool()
  const write = (position, data) => stream.write({ type: 'write', position, data: Uint8Array.from(data) })
  write(0, [1, 2, 3, 4])
  write(PAGE - 2, [10, 11, 12, 13, 14, 15])
  write(PAGE - 1, [21, 22])
  write(1, [9, 8])
  write(3 * PAGE + 3, [42])
  const file = stream.finish('video/mp4')
  assert.equal(file.type, 'video/mp4')
  assert.equal(file.size, 3 * PAGE + 4)
  const bytes = async (position, length) =>
    Array.from(new Uint8Array(await file.slice(position, position + length).arrayBuffer()))
  assert.deepEqual(await bytes(0, 5), [1, 9, 8, 4, 0])
  assert.deepEqual(await bytes(PAGE - 2, 6), [10, 21, 22, 13, 14, 15])
  assert.deepEqual(await bytes(2 * PAGE + 81, 2), [0, 0])
  assert.deepEqual(await bytes(3 * PAGE, 4), [0, 0, 0, 42])
})

suite('Stationary stills reuse rendered frames and invalidate every transition', async () => {
  const { createProject } = await import('../web/src/engine/model.ts')
  const { stillChanged } = await import('../web/src/engine/geometry.ts')
  const doc = createProject({ width: 1280, height: 720, duration: 0, video: false })
  doc.captions = [{ id: 'caption', start: 0.1, end: 2, effect: 'rise', text: 'Test' }]
  doc.zooms = [{ id: 'zoom', start: 2, end: 4, ease: 0.5, x: 0.5, y: 0.5, scale: 2 }]
  assert.equal(stillChanged(doc, -1, 0), true)
  assert.equal(stillChanged(doc, 0, 0.01), false)
  assert.equal(stillChanged(doc, 0.15, 0.16), true)
  assert.equal(stillChanged(doc, 0.5, 1.2), false)
  assert.equal(stillChanged(doc, 1.98, 2), true)
  assert.equal(stillChanged(doc, 2, 2.1), true)
  assert.equal(stillChanged(doc, 2.6, 3), false)
  assert.equal(stillChanged(doc, 3.8, 3.99), true)
  assert.equal(stillChanged(doc, 4, 5), false)
})

suite('Wide, tall and 4K motion exports fit pixel bounds and use even dimensions', async () => {
  const { createProject } = await import('../web/src/engine/model.ts')
  const { outputSize } = await import('../web/src/engine/geometry.ts')
  for (const [width, height] of [
    [1921, 1081],
    [2580, 32767],
    [24111, 894],
    [3840, 2160],
    [9200, 8900],
  ]) {
    const source = { width, height, video: true, duration: 1 }
    const size = outputSize(source, createProject(source), { format: 'mp4' })
    assert(Math.max(size.width, size.height) <= 4096)
    assert(size.width % 2 === 0 && size.height % 2 === 0)
    assert(size.width * size.height <= 3840 * 2160)
  }
})

suite('Camera blur validates on sync and older snapshots still copy an untouched recording', async () => {
  const { createProject } = await import('../web/src/engine/model.ts')
  const { untouchedVideo } = await import('../web/src/engine/encoding.ts')
  const { validate } = await import('../web/src/cloud/validate.ts')
  const media = { width: 1920, height: 1080, duration: 10, video: true }
  const doc = createProject(media)
  assert.equal(doc.motionBlur, 0)
  assert(untouchedVideo(media, doc))
  delete doc.motionBlur
  const older = validate({ doc }).doc
  assert(untouchedVideo(media, older))
  for (const motionBlur of [0, 37.5, 100]) {
    const restored = validate({ doc: { ...doc, motionBlur } }).doc
    assert.equal(restored.motionBlur, motionBlur)
    assert.equal(untouchedVideo(media, restored), motionBlur === 0)
  }
  for (const motionBlur of [-1, 101, Infinity, NaN, '40']) {
    assert.throws(() => validate({ doc: { ...doc, motionBlur } }))
  }
})

suite('Motion shutter is deterministic, proportional and idle at cuts and holds', async () => {
  const { createProject } = await import('../web/src/engine/model.ts')
  const { geometry, cameraMotion } = await import('../web/src/engine/geometry.ts')
  const media = { width: 1920, height: 1080, duration: 6, video: true }
  const doc = createProject(media)
  const z = { id: 'moving', x: 0.5, y: 0.5, start: 1, end: 4, scale: 2, ease: 0.5 }
  doc.zooms = [z]
  const at = (t, size = media) => cameraMotion(media, doc, size, t, geometry(media, doc, size, t))
  assert.equal(at(1.25), undefined)
  doc.motionBlur = 100
  for (const t of [0, 1, 1.5, 2, 3.5, 4, 5]) assert.equal(at(t), undefined)
  const full = at(1.25)
  assert(full.span > 0 && full.span <= 48)
  assert.equal(full.sample(0).scale, 1.5)
  assert(full.sample(-1).scale < 1.5 && full.sample(1).scale > 1.5)
  assert.equal(at(3.75).sample(1).scale, full.sample(-1).scale)
  assert.equal(at(1.25, { width: 960, height: 540 }).span, full.span / 2)
  doc.motionBlur = 25
  assert.equal(at(1.25).span, full.span / 4)
  // An adjacent jump cut cannot become part of the shutter during another move.
  doc.zooms.push({ ...z, id: 'jump', start: 1.251, ease: 0, scale: 4 })
  assert.equal(at(1.25).span, full.span / 4)
  assert.equal(at(1.25).to.scale, full.to.scale)
  assert(at(1.251).from.scale > 4)
  doc.zooms = [{ ...z, ease: 0 }]
  assert.equal(at(1.001), undefined)
  doc.zooms = [{ ...z, scale: 1 }]
  assert.equal(at(1.25), undefined)
  doc.zooms = [{ ...z, ease: 0.01, scale: 4.5 }]
  assert(at(1.005).span <= 12)
})

suite(
  'Tilt and roll also drive the shutter, including on a static source and a cropped browser frame',
  async () => {
    const { createProject } = await import('../web/src/engine/model.ts')
    const { geometry, cameraMotion } = await import('../web/src/engine/geometry.ts')
    const media = { width: 1280, height: 720, duration: 0, video: false }
    const doc = createProject(media)
    doc.motionBlur = 80
    doc.frame = 'browser'
    doc.padding = 8
    doc.crop = { x: 0.12, y: 0.1, width: 0.82, height: 0.7 }
    for (const movement of [{ tiltX: 28 }, { tiltY: -28 }, { rotate: 12 }, { scale: 1.5, x: 0.7 }]) {
      doc.zooms = [{ id: 'move', x: 0.5, y: 0.5, start: 0, end: 2, scale: 1, ease: 0.36, ...movement }]
      const t = 0.18
      const center = geometry(media, doc, media, t)
      const shutter = cameraMotion(media, doc, media, t, center)
      assert(shutter.span > 0)
      for (const pose of [center, shutter.from, shutter.to, shutter.sample(-0.5)]) {
        for (const [u, v] of [
          [0, 0],
          [1, 0],
          [0.42, 0.3],
          [0, 1],
          [1, 1],
        ]) {
          const p = pose.projectPoint(u * pose.width, v * pose.height)
          const q = pose.planePoint(p.x, p.y)
          assert(q.w > 0 && Math.abs(q.u / q.w - u) < 1e-8 && Math.abs(q.v / q.w - v) < 1e-8)
        }
      }
    }
  },
)
