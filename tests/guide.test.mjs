import test from 'node:test'
import assert from 'node:assert/strict'
const check = process.features.typescript ? test : test.skip

check('only intact audible speech is proposed on the rendered timeline, plaintext only', async () => {
  const { guideSeed, prepareGuide, chapterText } = await import('../web/src/guides/model.ts')
  const clip = { volume: 1, speed: 1, muted: false }
  const doc = {
    clips: [
      { ...clip, start: 6, end: 8, muted: true },
      { ...clip, start: 3, end: 5, speed: 2 },
      { ...clip, start: 5, end: 6, speed: 0.5 },
      { ...clip, start: 0, end: 1 },
      { ...clip, start: 1, end: 3, volume: 0 },
    ],
    captions: [],
  }
  const cues = [
    { start: 0, end: 0.55, text: 'Start', note: 'private info' },
    { start: 0.8, end: 1.75, text: 'Partly muted' },
    { start: 2.5, end: 4, text: 'Only partly audible' },
    { start: 4.5, end: 5.5, text: 'Joined with speed changes' },
    { start: 6.5, end: 7, text: 'Hidden' },
  ]
  const seed = guideSeed(doc, cues, [
    { time: 0, title: 'Old' },
    { time: 5.5, title: 'Now' },
  ])
  assert.equal(seed.duration, 8)
  assert.deepEqual(seed.chapters, [
    { time: 4, title: 'Now' },
    { time: 5, title: 'Old' },
  ])
  assert.deepEqual(seed.cues, [
    { start: 2.75, end: 4, text: cues[3].text },
    { start: 5, end: 5.55, text: 'Start' },
  ])
  assert.deepEqual(prepareGuide(chapterText(seed.chapters), seed.cues, seed.duration).chapters, seed.chapters)
  assert.throws(() => prepareGuide('0:02 Opening\n0:01 Reverse', [], 8), /in order/)
  assert.throws(() => prepareGuide('0:12 Too late', [], 8), /inside the video/)
  doc.captions = [{ start: 1, end: 2, text: 'Reviewed', color: 'red', id: 'local' }]
  assert.deepEqual(guideSeed(doc, cues).cues, [{ start: 1, end: 2, text: 'Reviewed' }])
})
