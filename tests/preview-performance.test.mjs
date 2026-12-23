import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createProject } from '../web/src/engine/model.ts'
import { newPointer, pointerChanged } from '../web/src/engine/pointer.ts'
import { stillChanged } from '../web/src/engine/geometry.ts'

const project = () => createProject({ width: 1920, height: 1080, duration: 10, video: true })

test('A held source skips stationary and hidden cursor refreshes at 120 Hz', () => {
  const doc = project()
  doc.pointer = newPointer([
    { time: 0, x: 0.1, y: 0.25 },
    { time: 3, x: 0.1, y: 0.25 },
    { time: 4, x: 0.9, y: 0.25 },
    { time: 5 },
    { time: 7, x: 0.5, y: 0.1 },
  ])
  for (let frame = 1; frame <= 360; frame++) {
    assert.equal(stillChanged(doc, (frame - 1) / 120, frame / 120), false)
  }
  assert(stillChanged(doc, 3, 3 + 1 / 120))
  assert(stillChanged(doc, 4.99, 5))
  assert.equal(stillChanged(doc, 5, 6), false)
  assert(stillChanged(doc, 6.99, 7))
  assert.equal(stillChanged(doc, 7, 9.5), false)
  doc.pointer.hidden = true
  assert.equal(stillChanged(doc, 3, 3.1), false)
})

test('A click-only layer repaints on entry, during the pulse and once on exit', () => {
  const doc = project()
  doc.pointer = newPointer(undefined, [{ time: 1, x: 0.4, y: 0.2 }])
  doc.pointer.hidden = true
  assert.equal(stillChanged(doc, 0, 0.99), false)
  assert(stillChanged(doc, 0.99, 1))
  assert(stillChanged(doc, 1, 1.01))
  assert(stillChanged(doc, 1.44, 1.46))
  assert.equal(stillChanged(doc, 1.46, 1.5), false)
  assert.equal(stillChanged(doc, 2, 8), false)
  doc.pointer.pulse = false
  assert.equal(stillChanged(doc, 0.99, 1), false)
})

test('Retimed cuts use source seconds for clicks and document seconds for camera movement', () => {
  const doc = project()
  const [clip] = doc.clips
  doc.clips = [
    { ...clip, start: 5, end: 7, speed: 2 },
    { ...clip, id: 'later', start: 0, end: 1, speed: 0.5 },
  ]
  doc.pointer = newPointer(undefined, [{ time: 6.8, x: 0.2, y: 0.65 }])
  assert.equal(pointerChanged(doc, 0.2, 0.89), false)
  assert(pointerChanged(doc, 0.89, 0.91))
  assert(pointerChanged(doc, 0.99, 1))
  assert.equal(pointerChanged(doc, 1, 1.1), false)
  doc.zooms = [{ id: 'z', start: 1, end: 3, x: 0.5, y: 0.5, scale: 1.5, ease: 0.25 }]
  assert(stillChanged(doc, 1, 1.1))
  assert.equal(stillChanged(doc, 1.5, 2), false)
})
