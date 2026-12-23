// Check the spatial camera path between knots, not only at selected edit times.
// These are mathematical samples. Physical cadence is measured in playhead.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cameraKeys, captionKeys } from '../web/src/engine/live-camera.ts'
import { createProject, duration } from '../web/src/engine/model.ts'
import { geometry } from '../web/src/engine/geometry.ts'

const viewport = { width: 1920, height: 1080 }
const media = { width: 1680, height: 990, duration: 5, video: false }
const project = () => ({
  ...createProject(media),
  frame: 'browser',
  padding: 10,
  tiltY: -7,
  tiltX: 3,
  rotate: 1,
  zooms: [
    { start: 1.04, end: 2.13, ease: 0.45, scale: 1.32, x: 0.53, y: 0.53, tiltY: 8 },
    { start: 3.26, end: 4.34, ease: 0.5, scale: 1.52, x: 0.91, y: 0.15, tiltX: -4 },
  ],
})
const decode = transform => {
  const numbers =
    /translate3d\(([^p]+)px,([^p]+)px,0px\) scale\(([^)]+)\) perspective\(([^p]+)px\) rotateZ\(([^r]+)rad\) rotateY\(([^d]+)deg\) rotateX\(([^d]+)deg\)/.exec(
      transform,
    )
  assert(numbers)
  return numbers.slice(1).map(Number)
}
function projectCorner([left, top, s, d, z, y, x], width, height, u, v) {
  x *= Math.PI / 180
  y *= Math.PI / 180
  const dx = u - width / 2,
    dy = v - height / 2
  const px = dx * Math.cos(y) + dy * Math.sin(y) * Math.sin(x)
  const py = dy * Math.cos(x),
    pz = -dx * Math.sin(y) + dy * Math.cos(y) * Math.sin(x)
  const w = 1 - pz / d
  return {
    x: left + width / 2 + (s * (px * Math.cos(z) - py * Math.sin(z))) / w,
    y: top + height / 2 + (s * (px * Math.sin(z) + py * Math.cos(z))) / w,
  }
}
for (const hz of [60, 90, 120, 144, 165, 240]) {
  test('Framed preview tracks the export projection at ' + hz + ' Hz sample times', () => {
    const p = project(),
      total = duration(p)
    const keys = cameraKeys(media, p, viewport).map(k => ({
      time: k.offset * total,
      params: decode(k.transform),
    }))
    assert(keys.length < 400 && keys.length > 10)
    let idx = 0,
      peak = 0,
      prev
    for (let i = 0; i < total * hz; i++) {
      const time = i / hz
      while (idx < keys.length - 2 && time > keys[idx + 1].time) idx++
      const a = keys[idx],
        b = keys[idx + 1]
      const params = a.params.map((v, k) => v + ((b.params[k] - v) * (time - a.time)) / (b.time - a.time))
      if (time > 1.08 && time < 1.46) assert(params[2] > prev, 'The camera stalled')
      prev = params[2]
      const g = geometry(media, p, viewport, time)
      for (const u of [0, g.width])
        for (const v of [0, g.height]) {
          const expected = g.projectPoint(u, v)
          const actual = projectCorner(params, g.width, g.height, u, v)
          peak = Math.max(peak, Math.hypot(expected.x - actual.x, expected.y - actual.y))
        }
    }
    assert(peak < 0.5, 'Largest corner error was ' + peak + ' pixels')
  })
}
test('An instantaneous cut bypasses interpolation', () => {
  const p = project()
  p.zooms[0].ease = 0
  assert.equal(cameraKeys(media, p, viewport), undefined)
})
test('Fades, pops and rises enter and leave smoothly with exact holds', () => {
  for (const effect of ['fade', 'pop', 'rise']) {
    const keys = captionKeys({ effect, start: 1, end: 3, size: 36 }, viewport)
    assert.equal(keys.at(0).opacity, 0)
    assert.equal(keys.at(-1).opacity, 0)
    assert(keys.some(key => key.opacity === 1 && key.offset > 0 && key.offset < 0.5))
    for (let i = 1; i < keys.length; i++) assert(keys[i].offset > keys[i - 1].offset)
  }
})
