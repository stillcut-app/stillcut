import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  cells,
  fitSheet,
  inside,
  loupePixel,
  markerAt,
  measure,
  nudge,
  pixelAt,
  pixelColor,
} from '../web/src/studio/pixels.ts'

test('Pixel centers round-trip on resized and fractional sheets', () => {
  for (const size of [
    { width: 641, height: 359 },
    { width: 1, height: 1 },
    { width: 16384, height: 2 },
    { width: 131, height: 3165 },
  ]) {
    const sheet = fitSheet(size, { width: 311, height: 203 })
    assert(sheet.width <= 311.0001 && sheet.height <= 203.0001)
    for (const p of [
      { x: 0, y: 0 },
      { x: size.width - 1, y: size.height - 1 },
      { x: Math.floor(size.width / 2), y: Math.floor(size.height / 2) },
    ]) {
      const cursor = markerAt(p, size, sheet)
      assert.deepEqual(pixelAt(size, sheet, cursor.x, cursor.y), p)
    }
    assert.deepEqual(pixelAt(size, sheet, -100, -1), { x: 0, y: 0 })
    assert.deepEqual(pixelAt(size, sheet, sheet.width * 2, sheet.height * 2), {
      x: size.width - 1,
      y: size.height - 1,
    })
  }
})

test('Ruler measures pixel centers and rectangles include both endpoints in either direction', () => {
  const a = { x: 22, y: 28 },
    b = { x: 19, y: 32 }
  assert.deepEqual(measure(a, b), {
    dx: -3,
    dy: 4,
    width: 4,
    height: 5,
    left: 19,
    top: 28,
    distance: '5 px',
    dimensions: '4 × 5 px',
  })
  assert.equal(measure(b, a).dimensions, measure(a, b).dimensions)
  assert.equal(measure(a, a).dimensions, '1 × 1 px')
  assert.equal(measure(a, a).distance, '0 px')
  assert.equal(measure({ x: 0, y: 0 }, { x: 1, y: 1 }).distance, '1.41 px')
})

test('Loupe and keyboard nudge actual pixels and stay on the image', () => {
  const size = { width: 21, height: 12 },
    p = { x: 19, y: 0 }
  assert.equal(cells % 2, 1)
  assert.deepEqual(loupePixel(p, size, { x: 7, y: 7 }), p)
  assert.deepEqual(loupePixel(p, size, { x: 0, y: 3 }), { x: 12, y: 0 })
  assert.deepEqual(loupePixel(p, size, { x: 14, y: 14 }), { x: 20, y: 7 })
  assert.deepEqual(nudge(p, size, 'ArrowLeft', true), { x: 9, y: 0 })
  assert.deepEqual(nudge(p, size, 'ArrowDown'), { x: 19, y: 1 })
  assert.deepEqual(nudge(p, size, 'ArrowRight', true), { x: 20, y: 0 })
  assert.deepEqual(nudge(p, size, 'ArrowUp'), p)
  assert.equal(nudge(p, size, 'Enter'), null)
  assert.deepEqual(inside({ x: 1.76, y: 500 }, size), { x: 1, y: 11 })
})

test('HEX and CSS RGB values preserve transparent and partial alpha pixels', () => {
  function sample(...rgba) {
    return pixelColor(Uint8ClampedArray.from(rgba))
  }
  assert.deepEqual(sample(36, 223, 80, 255), {
    hex: '#24DF50',
    rgb: 'rgb(36, 223, 80)',
    values: '36, 223, 80',
    translucent: false,
  })
  assert.equal(sample(0, 0, 0, 0).hex, '#00000000')
  assert.equal(sample(8, 16, 128, 128).rgb, 'rgba(8, 16, 128, 0.502)')
  assert.equal(sample(255, 1, 16, 254).hex, '#FF0110FE')
  for (let alpha = 0; alpha < 255; alpha++) {
    const result = sample(255, 0, 0, alpha)
    assert.equal(Math.round(Number(result.values.split(', ').at(-1)) * 255), alpha)
  }
})
