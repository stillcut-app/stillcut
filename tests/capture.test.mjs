import test from 'node:test'
import assert from 'node:assert/strict'

// Node versions without built-in type stripping still run the browser checks.
const suite = process.features.typescript ? test : test.skip

suite('A high-DPI screenshot maps the selection to exact source pixels', async () => {
  const { box, normalizedPoint, pixelBox } = await import('../web/src/capture/region.ts')
  const bounds = { left: 18, top: 95, width: 1440, height: 900 }
  const a = normalizedPoint(1018, 595, bounds),
    b = normalizedPoint(166, 112, bounds)
  assert.deepEqual(pixelBox(box(a, b), 2880, 1800), { x: 296, y: 34, width: 1704, height: 966 })
  const outside = box(normalizedPoint(-32, 0, bounds), normalizedPoint(3000, 2450, bounds))
  assert.deepEqual(pixelBox(outside, 2880, 1800), { x: 0, y: 0, width: 2880, height: 1800 })
})

suite('Moving and reversing resize handles stay inside the source', async () => {
  const { drag, resize, pixelBox } = await import('../web/src/capture/region.ts')
  const r = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }
  assert.deepEqual(drag({ x: 0.5, y: 0.5 }, { x: 0, y: 1 }, r), { x: 0, y: 0.5, width: 0.5, height: 0.5 })
  const crossed = resize({ x: 0.875, y: 0.9375 }, r, 'nw')
  assert.deepEqual(pixelBox(crossed, 1280, 720), { x: 960, y: 540, width: 160, height: 135 })
  for (const grip of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']) {
    for (const x of [0, 0.001, 0.22, 0.5, 0.75, 0.98, 1])
      for (const y of [0, 0.07, 0.5, 0.99, 1]) {
        const rect = pixelBox(resize({ x, y }, r, grip), 3511, 1907)
        assert(rect.x >= 0 && rect.y >= 0 && rect.width >= 1 && rect.height >= 1)
        assert(rect.x + rect.width <= 3511 && rect.y + rect.height <= 1907)
      }
  }
})

suite('Solid redaction snaps both edges outwards, including reverse drags', async () => {
  const { paint } = await import('../web/src/capture/region.ts')
  const regions = []
  const context = {
    save() {},
    beginPath() {},
    restore() {},
    globalAlpha: 1,
    fillRect(...rect) {
      regions.push({ rect, color: this.fillStyle, alpha: this.globalAlpha })
    },
  }
  const points = [
    { x: 0.101, y: 0.216 },
    { x: 0.495, y: 0.795 },
  ]
  for (const order of [points, [...points].reverse()]) {
    paint(context, { tool: 'redact', points: order, color: '#ff0000', thickness: 2 }, 100, 100)
  }
  const expected = { rect: [10, 21, 40, 59], color: '#111318', alpha: 1 }
  assert.deepEqual(regions, [expected, expected])
})
