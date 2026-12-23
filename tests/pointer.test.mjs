import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createProject } from '../web/src/engine/model.ts'
import { pointerAt, newPointer, sourceSecond } from '../web/src/engine/pointer.ts'
import { untouchedVideo } from '../web/src/engine/encoding.ts'
import { validate } from '../web/src/cloud/validate.ts'
import { stillChanged } from '../web/src/engine/geometry.ts'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const media = { width: 1920, height: 1080, duration: 6, video: true }

test('A captured pointer is hidden outside a recording area or during a pause', () => {
  const path = [
    { time: 0.2, x: 0.1, y: 0.3 },
    { time: 0.6, x: 0.8, y: 0.9 },
    { time: 1 },
    { time: 3, x: 0.4, y: 0.3 },
    { time: 4 },
  ]
  const pointer = newPointer(path)
  assert.equal(pointerAt(pointer, 0.12), undefined)
  assert.deepEqual(pointerAt(pointer, 0.2), { x: 0.1, y: 0.3 })
  assert(Math.abs(pointerAt(pointer, 0.4).x - 0.45) < 0.001)
  assert.deepEqual(pointerAt(pointer, 0.99), { x: 0.8, y: 0.9 })
  assert.equal(pointerAt(pointer, 1), undefined)
  assert.equal(pointerAt(pointer, 2.5), undefined)
  assert.deepEqual(pointerAt(pointer, 3), { x: 0.4, y: 0.3 })
  assert.equal(pointerAt(pointer, 5), undefined)
  pointer.follow = false
  assert.deepEqual(pointerAt(pointer, 2), { x: pointer.x, y: pointer.y })
  pointer.hidden = true
  assert.equal(pointerAt(pointer, 2), undefined)
})

test('Cursor edits use source time, survive private snapshots and disable untouched video copying', () => {
  const doc = createProject(media)
  assert(untouchedVideo(media, doc))
  doc.pointer = newPointer([
    { time: 0, x: 0, y: 0.5 },
    { time: 6, x: 1, y: 0.5 },
  ])
  assert(!untouchedVideo(media, doc))
  assert(stillChanged(doc, 0, 0.1))
  const clip = doc.clips[0]
  doc.clips = [
    { ...clip, start: 4, end: 6, speed: 2 },
    { ...clip, id: 'b', start: 1, end: 3, speed: 0.5 },
  ]
  assert.equal(sourceSecond(doc, 0.5), 5)
  assert.equal(sourceSecond(doc, 2), 1.5)
  const snapshot = JSON.parse(JSON.stringify({ version: 1, doc }))
  assert.deepEqual(validate(snapshot).doc, snapshot.doc)
  doc.pointer.path.reverse()
  assert.throws(() => validate({ doc }))
  doc.pointer.path = [{ time: 0, x: 0 }]
  assert.throws(() => validate({ doc }))
  doc.pointer.path = [{ time: 0.1, x: -0.1, y: 0.1 }]
  assert.throws(() => validate({ doc }))
})

test('The three Linux wallpapers are byte-identical to KDE Plasma Workspace 6.2.0', () => {
  const files = {
    'altai.png': '43427a48cb43556a65ba583b3ebc98cfc89419c83723635543ff4c973c488eda',
    'icecold.png': '4afa1ad1b249381c02d80602e005063371f2f18bc46b3b4ef3f37e06ee4ede50',
    'honeywave.jpg': 'e75adbd953e9b7dc8946223e7f1f2c4a9378496e7597198f65b095356995c7ad',
  }
  for (const [file, hash] of Object.entries(files)) {
    const doc = createProject(media)
    doc.background.type = 'image'
    doc.background.image = '/wallpapers/' + file
    assert.equal(validate({ doc }).doc.background.image, doc.background.image)
    const bytes = readFileSync(new URL('../web/public/wallpapers/' + file, import.meta.url))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash)
  }
})
