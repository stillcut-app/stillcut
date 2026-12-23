import test from 'node:test'
import assert from 'node:assert/strict'
const check = process.features.typescript ? test : test.skip

async function fixture() {
  const { createProject } = await import('../web/src/engine/model.ts')
  const edit = await import('../web/src/studio/edit.ts')
  const p = createProject({ width: 1920, height: 1080, duration: 5, video: true })
  p.clips = edit.split(p, 2).clips
  p.captions = [
    { id: 'one', start: 0.12, end: 0.2 },
    { id: 'small', start: 1, end: 1.08 },
    { id: 'after', start: 2.05, end: 4.7 },
  ]
  p.zooms = [{ id: 'demo', start: 0.2, end: 1.2 }]
  return { p, ...edit }
}
check('Editing audio preserves effect positions and minimum-length annotations', async () => {
  const { p, changeClip } = await fixture()
  const muted = changeClip(p, p.clips[1].id, { muted: true })
  assert.deepEqual(Object.keys(muted), ['clips'])
  assert.equal(muted.clips[1].muted, true)
  assert.equal(changeClip(p, p.clips[0].id, { volume: 1.5 }).clips[0].volume, 1.5)
  assert.deepEqual(changeClip(p, 'missing'), {})
})
check('Effects follow cuts, speed and trim without leaving the edit', async () => {
  const { p, changeClip, split } = await fixture()
  assert.equal(split(p, 2.01), undefined)
  assert.equal(split(p, 4.92).clips.length, 3)
  const faster = changeClip(p, p.clips[0].id, { speed: 2 })
  assert.equal(faster.zooms[0].end, 0.6)
  assert.equal(faster.captions.length, 1)
  assert(Math.abs(faster.captions[0].start - 1.05) < 1e-6)
  const dropped = changeClip(p, p.clips[0].id)
  assert.deepEqual(dropped.zooms, [])
  assert.equal(dropped.captions[0].id, 'after')
  assert(Math.abs(dropped.captions[0].end - 2.7) < 1e-6)
  assert.deepEqual(changeClip({ ...p, ...dropped }, p.clips[1].id), {})
})
check('Drag handles respect neighbors, playhead and the minimum duration', async () => {
  const { p, spanLimits, moveSpan, emptyTime, autoZoom } = await fixture()
  const range = spanLimits(p.captions, p.captions[1], 5)
  assert.deepEqual(range, { left: 0.2, right: 2.05 })
  assert.equal(moveSpan(p.captions[1], range, -2, 'move').start, 0.2)
  assert.equal(moveSpan(p.captions[1], range, 3, 'out').end, 2.05)
  assert.equal(emptyTime(p.captions, 5, 0.3, 0.2).start, 0.3)
  const points = Array.from({ length: 50 }, (_, i) => ({ time: i * 0.1, x: 0.7, y: 0.6 }))
  const zooms = autoZoom(p, points)
  assert(zooms.length >= 2)
  for (let i = 0; i < zooms.length; i++) {
    const z = zooms[i]
    assert(z.start >= (zooms[i - 1]?.end || 0) && z.end <= 5 && z.auto)
  }
})

check('Trim bounds stay inside the source when a speed edit shortens a clip', async () => {
  const { p, trimLimits, clamp } = await fixture()
  const fast = { ...p.clips[0], start: 0, end: 0.1, speed: 4 }
  const limits = trimLimits(fast, 5)
  assert.equal(clamp(0.01, 0, limits.maxStart), 0)
  assert.equal(clamp(-1, limits.minEnd, 5), fast.end)
  const tail = { ...fast, start: 4.95, end: 5 }
  assert.deepEqual(trimLimits(tail, 5), { maxStart: tail.start, minEnd: tail.end })
  const normal = trimLimits({ ...fast, start: 1, end: 3, speed: 2 }, 5)
  assert(Math.abs(normal.maxStart - 2.84) < 1e-8)
  assert(Math.abs(normal.minEnd - 1.16) < 1e-8)
})

check('Reversing one trim or speed gesture restores effects removed mid-drag', async () => {
  const { p, changeClip } = await fixture()
  const clip = p.clips[0]
  for (const [field, value] of [
    ['start', 1.5],
    ['end', 0.1],
    ['speed', 4],
  ]) {
    const drag = n => changeClip(p, clip.id, { [field]: n })
    const intermediate = { ...p, ...drag(value) }
    assert(intermediate.captions.length < p.captions.length)
    const restored = { ...intermediate, ...drag(clip[field]) }
    assert.deepEqual(restored, p)
  }
  const partial = changeClip(p, clip.id, { start: 0.05 })
  assert.equal(partial.captions.length, p.captions.length)
  assert(Math.abs(partial.zooms[0].start - 0.15) < 1e-8)
})

check('Length changes on a split screenshot keep local timing and shift later clips only', async () => {
  const { p, split, changeStillLength } = await fixture()
  p.clips = [{ ...p.clips[0], end: 5 }]
  p.clips = split(p, 3).clips
  p.clips = split(p, 4.5).clips
  const clip = p.clips[1]
  p.captions = [
    { id: 'before', start: 0.5, end: 2 },
    { id: 'inside', start: 3.2, end: 4.2 },
    { id: 'after', start: 4.6, end: 4.9 },
  ]
  p.zooms = [{ id: 'zoom', start: 3.25, end: 4.25, scale: 2 }]
  const changed = changeStillLength(p, clip.id, 2)
  assert.equal(changed.clips[1].start, 0)
  assert.equal(changed.clips[1].end, 2)
  assert.deepEqual(changed.captions.slice(0, 2), p.captions.slice(0, 2))
  assert(Math.abs(changed.captions[2].start - 5.1) < 1e-8)
  assert.deepEqual(changed.zooms, p.zooms)
  const shortened = changeStillLength(p, clip.id, 0.1)
  assert.equal(shortened.zooms.length, 0)
  assert.deepEqual({ ...p, ...shortened, ...changeStillLength(p, clip.id, 1.5) }, p)
  assert.deepEqual(changeStillLength(p, 'missing', 4), {})
})

check('Motion duration preserves the remaining tail of a split screenshot', async () => {
  const { p, changeClip, changeStillDuration } = await fixture()
  p.zooms = [{ id: 'inside', start: 2.5, end: 3.5 }]
  const tail = { ...p, ...changeClip(p, p.clips[0].id) }
  assert.equal(tail.clips[0].start, 2)
  const next = changeStillDuration(tail, 5)
  assert.deepEqual(next.captions, tail.captions)
  assert.deepEqual(next.zooms, tail.zooms)
  assert.equal(next.clips[0].end - next.clips[0].start, 5)
})

check(
  'The overall preset scales split stills and crossing spans without deleting short effects',
  async () => {
    const { p, changeStillDuration, minStillDuration } = await fixture()
    p.zooms = [{ id: 'bridge', start: 1.5, end: 2.5, scale: 2 }]
    assert(minStillDuration(p) > 4.99)
    assert.deepEqual(changeStillDuration(p, 3), {})
    const next = changeStillDuration(p, 10)
    assert.deepEqual(
      next.clips.map(c => [c.start, c.end]),
      [
        [0, 4],
        [0, 6],
      ],
    )
    assert.deepEqual(next.zooms, [{ id: 'bridge', start: 3, end: 5, scale: 2 }])
    assert.deepEqual(
      next.captions.map(c => [c.start, c.end]),
      [
        [0.24, 0.4],
        [2, 2.16],
        [4.1, 9.4],
      ],
    )
    const restored = changeStillDuration({ ...p, ...next }, 5)
    assert.deepEqual(restored.captions, p.captions)
    assert.deepEqual(restored.zooms, p.zooms)
  },
)

check('Reordering clips moves contained spans but keeps cross-cut effects at composition time', async () => {
  const { p, reorderClip } = await fixture()
  const clip = p.clips[0]
  p.clips = [
    { ...clip, id: 'pre', start: 0, end: 0.5, speed: 0.5 },
    { ...clip, id: 'a', start: 4, end: 8, speed: 2 },
    { ...clip, id: 'b', start: 2, end: 3.25, speed: 0.5, muted: true },
    { ...clip, id: 'post', start: 6, end: 8 },
  ]
  p.captions = [
    { id: 'before', start: 0, end: 1 },
    { id: 'title', start: 1, end: 1.5, text: 'First' },
    { id: 'bridge', start: 2.8, end: 3.2 },
    { id: 'subtitle', start: 3.25, end: 4.5 },
    { id: 'after', start: 5.5, end: 7.5 },
  ]
  p.zooms = [
    { id: 'out', start: 1.5, end: 3, scale: 2.5 },
    { id: 'in', start: 3, end: 4, auto: true },
  ]
  const moved = reorderClip(p, 'a', 1)
  assert.deepEqual(moved, reorderClip(p, 'b', -1))
  assert.deepEqual(moved.clips, [p.clips[0], p.clips[2], p.clips[1], p.clips[3]])
  assert.deepEqual(moved.captions, [
    p.captions[0],
    { ...p.captions[1], start: 3.5, end: 4 },
    p.captions[2],
    { ...p.captions[3], start: 1.25, end: 2.5 },
    p.captions[4],
  ])
  assert.deepEqual(moved.zooms, [
    { ...p.zooms[0], start: 4, end: 5.5 },
    { ...p.zooms[1], start: 1, end: 2 },
  ])
  assert.deepEqual(reorderClip(p, 'missing', 1), {})
  assert.deepEqual(reorderClip(p, 'pre', -1), {})
  assert.deepEqual(reorderClip(p, 'post', 1), {})
})

check('Effects exactly on fractional cuts survive a round trip', async () => {
  const { p, reorderClip } = await fixture()
  p.clips = [0.1, 0.2, 0.3].map((end, i) => ({ ...p.clips[0], id: String(i), end }))
  p.zooms = []
  p.captions = [
    { id: 'a', start: 0.1, end: 0.3 },
    { id: 'b', start: 0.3, end: 0.6 },
  ]
  const moved = reorderClip(p, '2', -1)
  assert.equal(moved.captions[1].start, 0.1)
  assert.equal(moved.captions[0].start, moved.captions[1].end)
  const back = reorderClip({ ...p, ...moved }, '2', 1)
  for (const [i, span] of back.captions.entries()) {
    assert(Math.abs(span.start - p.captions[i].start) < 1e-10)
    assert(Math.abs(span.end - p.captions[i].end) < 1e-10)
  }
})

check('Reorder rejects a new collision with an effect spanning the cut', async () => {
  const { p, reorderClip } = await fixture()
  p.clips[1].end = 4
  p.captions = []
  p.zooms = [
    { id: 'a', start: 0.1, end: 0.4 },
    { id: 'bridge', start: 1.9, end: 2.5 },
  ]
  assert.deepEqual(reorderClip(p, p.clips[0].id, 1), {})
  p.captions = p.zooms
  p.zooms = []
  assert.deepEqual(reorderClip(p, p.clips[1].id, -1), {})
})

check('Zoom to clicks preserves a modified click zoom while untouched ones stay automatic', async () => {
  const { p, autoZoom, changeZoom } = await fixture()
  const z = autoZoom(p, [
    { time: 0.65, x: 0.1, y: 0.3 },
    { time: 3.3, x: 0.2, y: 0.5 },
  ])
  assert.equal(z.length, 2)
  assert.equal(changeZoom(z, z[0].id, { scale: z[0].scale }), z)
  for (const patch of [{ scale: 1.91 }, { x: 0.61, y: 0.43 }, { ...z[0], end: z[0].end - 0.1 }]) {
    const user = changeZoom(z, z[0].id, patch)
    assert.equal(user[0].auto, false)
    assert.equal(user[1].auto, true)
  }
})

check('Automatic zoom stops at a cut and retains a click just inside the next clip', async () => {
  const { p, autoZoom } = await fixture()
  p.clips = [
    { ...p.clips[0], start: 0, end: 1 },
    { ...p.clips[1], start: 4, end: 7, speed: 2 },
  ]
  const clicks = [
    { time: 0.9, x: 0.6, y: 0.6 },
    { time: 4.08, x: 0.3, y: 0.7 },
  ]
  const zooms = autoZoom(p, clicks)
  assert.equal(zooms.length, 2)
  assert(Math.abs(zooms[0].start - 0.66) < 1e-8)
  assert.equal(zooms[0].end, 1)
  assert.equal(zooms[1].start, 1)
  assert.equal(zooms[1].end, 2.5)
  const reordered = autoZoom({ ...p, clips: [...p.clips].reverse() }, clicks)
  assert.equal(reordered[0].x, 0.3)
  assert.equal(reordered[0].end, 1.5)
  assert.equal(reordered[1].x, 0.6)
  assert(reordered[1].start >= 1.5)
})
