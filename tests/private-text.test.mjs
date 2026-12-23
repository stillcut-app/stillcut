import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createProject } from '../web/src/engine/model.ts'
import { geometry, outputSize } from '../web/src/engine/geometry.ts'
import { masksFor, opaque, privateSuggestions } from '../web/src/studio/private-text.ts'

const media = { width: 1920, height: 1080, duration: 0, video: false }
function rows(...lines) {
  return lines.flatMap((line, index) => {
    let x = 0.05
    return line.split(' ').map(text => {
      const width = text.length * 0.012
      const word = { text, line: index, x, y: 0.08 + 0.08 * index, width, height: 0.035 }
      x += width + 0.013
      return word
    })
  })
}

test('Review keeps only coarse categories and word geometry, never recognized values', () => {
  const words = rows(
    'Contact: alex+demo@example.org',
    'Call +1 (415) 555-0182',
    'Payment 1234 5678 9012 3456',
    '555 0198',
    '1234567890@example.org',
    'a @ demo . test',
  )
  const { entries, limited } = privateSuggestions(words, media)
  assert.equal(limited, false)
  assert.deepEqual(
    entries.map(row => row.kind),
    ['Email', 'Phone', 'Payment number', 'Phone', 'Email', 'Email'],
  )
  assert.equal(entries[0].bounds.x, words[1].x)
  assert(entries[1].bounds.width > words[3].width)
  assert(!JSON.stringify(entries).includes('@'))
  assert(!JSON.stringify(entries).includes('555-0182'))
  assert(!JSON.stringify(entries).includes('9012'))
  for (const entry of entries) assert.deepEqual(Object.keys(entry).sort(), ['bounds', 'kind'])
})

test('Common dates, IP addresses, short codes and numbers in adjacent columns stay unmatched', () => {
  const words = rows(
    '2026-03-08',
    '23.12.2026',
    '192.168.10.5',
    '275519',
    'one@example',
    'AB1234567890X',
    '012345678901234567890',
    '17:32:20',
  )
  words.push(
    { text: '555', line: 9, x: 0.05, y: 0.85, width: 0.09, height: 0.03 },
    { text: '0100', line: 9, x: 0.85, y: 0.85, width: 0.08, height: 0.03 },
  )
  assert.deepEqual(privateSuggestions(words, media), { entries: [], limited: false })
  const bad = { ...words[0], text: 'abc@example.org', x: -2 }
  assert.deepEqual(privateSuggestions([bad], media), { entries: [], limited: true })
})

test('Suggestions merge duplicate word boxes and stop at 100 review rows', () => {
  const words = Array.from({ length: 110 }, (_, line) => ({
    line,
    text: 'example@example.org',
    x: 0.1,
    y: 0.004 * line,
    width: 0.2,
    height: 0.003,
  }))
  assert.equal(privateSuggestions([...words.slice(0, 1), ...words.slice(0, 1)], media).entries.length, 1)
  const { entries, limited } = privateSuggestions(words, media)
  assert.equal(entries.length, 100)
  assert(limited)
})

test('The inverse projection contains all four corners after crop, zoom, framing, roll and tilt', () => {
  const doc = {
    ...createProject(media),
    frame: 'browser',
    crop: { x: 0.16, y: 0.11, width: 0.7, height: 0.77 },
    padding: 11,
    scale: 0.94,
    x: 0.012,
    y: -0.04,
    rotate: 12,
    tiltX: 14,
    tiltY: -18,
    zooms: [{ id: 'z', start: 0, end: 3, x: 0.48, y: 0.52, scale: 1.35, ease: 0.2 }],
  }
  const original = JSON.stringify(doc)
  const size = outputSize(media, doc)
  const g = geometry(media, doc, size, 1)
  const center = g.sourceToCanvas({ x: 0.5, y: 0.48 })
  const entry = {
    kind: 'Email',
    bounds: { x: center.x / size.width - 0.095, y: center.y / size.height - 0.02, width: 0.19, height: 0.04 },
  }
  const [mask] = masksFor(media, doc, 1, [entry], 'normal')
  const [wide] = masksFor(media, doc, 1, [entry], 'wide')
  assert.equal(mask.type, 'redact')
  assert.equal(mask.color, '#121318')
  assert(wide.x < mask.x && wide.y < mask.y && wide.x2 > mask.x2 && wide.y2 > mask.y2)
  for (let ix = 0; ix <= 6; ix++) {
    for (let iy = 0; iy <= 6; iy++) {
      const p = g.canvasToSource({
        x: (entry.bounds.x + (ix * entry.bounds.width) / 6) * size.width,
        y: (entry.bounds.y + (iy * entry.bounds.height) / 6) * size.height,
      })
      assert(p.x > mask.x && p.x < mask.x2 && p.y > mask.y && p.y < mask.y2)
    }
  }
  assert.equal(JSON.stringify(doc), original, 'Scanning should not modify a project')
})

test('Text painted outside the image cannot become a misleading source mask', () => {
  const doc = { ...createProject(media), frame: 'browser', padding: 14 }
  const size = outputSize(media, doc)
  const g = geometry(media, doc, size, 0)
  const bar = g.projectPoint(g.width / 2, g.bar / 2)
  const entries = [
    {
      kind: 'Email',
      bounds: { x: bar.x / size.width - 0.04, y: bar.y / size.height, width: 0.08, height: 0.002 },
    },
    { kind: 'Phone', bounds: { x: 0, y: 0, width: 0.06, height: 0.015 } },
  ]
  assert.deepEqual(masksFor(media, doc, 0, entries, 'wide'), [null, null])
})

test('Coverage rejects a single exposed pixel or alpha change at full export resolution', () => {
  let leak = 0
  const ctx = {
    canvas: { width: 1200, height: 600 },
    getImageData(x, y, w, h) {
      assert(w * h <= 262144)
      const data = new Uint8ClampedArray(w * h * 4)
      for (let i = 0; i < data.length; i += 4) {
        data[i] = 18
        data[i + 1] = 19
        data[i + 2] = 24
        data[i + 3] = 255
      }
      if (leak && y + h === 600) data[data.length - leak] = 0
      return { data }
    },
  }
  const bounds = { x: 0, y: 0, width: 1, height: 1 }
  assert(opaque(ctx, bounds))
  leak = 1
  assert(!opaque(ctx, bounds))
  leak = 2
  assert(!opaque(ctx, bounds))
})
