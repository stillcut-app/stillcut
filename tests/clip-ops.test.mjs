import assert from 'node:assert/strict'
import test from 'node:test'

const check = process.features.typescript ? test : test.skip
async function fixture() {
  const { createProject, duration } = await import('../web/src/engine/model.ts')
  const logic = await import('../web/src/studio/clip-ops.ts')
  const doc = createProject({ width: 1280, height: 720, duration: 12, video: true })
  const base = doc.clips[0]
  doc.clips = [
    { ...base, id: 'later', start: 8, end: 12, speed: 2, muted: true },
    { ...base, id: 'first', start: 0, end: 3, speed: 0.5, volume: 1.5 },
    { ...base, id: 'middle', start: 5, end: 7 },
  ]
  doc.annotations = [
    { type: 'redact', id: 'mask', x: 0.1, y: 0, x2: 0.45, y2: 0.9, color: '#000000', size: 2 },
    { type: 'pixelate', id: 'blur', x: 0.7, y: 0.7, x2: 0.9, y2: 0.9, color: '#ffffff', size: 5 },
  ]
  doc.crop = { x: 0.15, y: 0.03, width: 0.8, height: 0.64 }
  doc.captions = [
    {
      id: 'title',
      text: 'Intro',
      start: 0.5,
      end: 7.5,
      x: 0.35,
      y: 0.27,
      effect: 'pop',
      size: 42,
      color: '#ffee34',
      background: 'transparent',
    },
    { id: 'outro', text: 'Outro', start: 9, end: 9.5 },
  ]
  doc.zooms = [{ id: 'z', start: 1.25, end: 2.75, x: 0.8, y: 0.5, scale: 2.5, tiltX: 25, ease: 0.6 }]
  return { doc, duration, ...logic }
}

check(
  'Clip ranges intersect reordered and retimed sources while keeping styles, masks and audio',
  async () => {
    const { doc, makeCut, duration } = await fixture()
    const original = structuredClone(doc)
    const result = makeCut(doc, [
      { start: 6.5, end: 9 },
      { start: 1, end: 3 },
      { start: 6, end: 7 },
    ])
    assert.deepEqual(doc, original)
    assert.equal(duration(result), 5)
    assert.deepEqual(
      result.clips.map(c => [c.start, c.end, c.speed, c.volume, c.muted]),
      [
        [10, 12, 2, 1, true],
        [0, 0.5, 0.5, 1.5, false],
        [2, 3, 0.5, 1.5, false],
        [5, 6, 1, 1, false],
      ],
    )
    assert.deepEqual(
      result.captions.map(c => [c.start, c.end, c.text, c.effect]),
      [
        [0, 2, 'Intro', 'pop'],
        [2, 3.5, 'Intro', 'pop'],
      ],
    )
    assert.deepEqual(
      result.zooms.map(z => [z.start, z.end, z.scale, z.tiltX]),
      [[0.25, 1.75, 2.5, 25]],
    )
    assert.deepEqual(result.crop, doc.crop)
    assert.deepEqual(result.annotations, doc.annotations)
    const ids = [...result.captions, ...result.clips, ...result.zooms].map(c => c.id)
    assert.equal(new Set(ids).size, ids.length)
  },
)

check(
  'A contiguous split keeps one caption. Reused footage repeats it and discarded footage is excluded',
  async () => {
    const { doc, sourceTranscript } = await fixture()
    const clip = doc.clips[2]
    doc.clips = [
      { ...clip, start: 0, end: 2 },
      { ...clip, start: 2, end: 4, speed: 2 },
      { ...clip, start: 7, end: 9, speed: 0.5 },
      { ...clip, start: 0, end: 1 },
    ]
    const input = [
      { text: 'kept twice', start: 0, end: 0.5 },
      { text: 'through a split', start: 1, end: 3 },
      { text: 'trimmed', start: 5, end: 6 },
      { text: 'near cut', start: 8, end: 10 },
    ]
    const { cues, clipped } = sourceTranscript(doc, input)
    assert.equal(clipped, true)
    assert.deepEqual(cues, [
      { text: 'kept twice', start: 0, end: 0.5 },
      { text: 'through a split', start: 1, end: 2.5 },
      { text: 'near cut', start: 5, end: 7 },
      { text: 'kept twice', start: 7, end: 7.5 },
    ])
    assert.equal(input[3].end, 10)
  },
)

check(
  'Timed-text editor preserves style and exposes only reviewed timing and text to the provider',
  async () => {
    const { doc, withCaptions, timedLines } = await fixture()
    const line = { ...doc.captions[0], text: '  A new title  ', start: 1, extra: 'private' }
    const extra = { text: 'Second', id: 'manual', start: 7.5, end: 9 }
    const result = withCaptions(doc, [line, extra])
    assert.equal(result.captions[0].x, 0.35)
    assert.equal(result.captions[0].color, '#ffee34')
    assert.equal(result.captions[0].effect, 'pop')
    assert.equal(result.captions[1].size, 40)
    assert.deepEqual(timedLines([line, extra], 10), [
      { start: 1, end: 7.5, text: 'A new title' },
      { start: 7.5, end: 9, text: 'Second' },
    ])
    assert.equal(doc.captions[0].text, 'Intro')
    assert.throws(() => timedLines([line, { ...extra, start: 3 }], 10), /overlaps/)
    assert.throws(() => timedLines([{ ...line, text: ' ' }], 10), /needs text/)
    assert.throws(() => timedLines([{ ...line, text: 'x'.repeat(513) }], 10), /512/)
    assert.throws(() => timedLines([{ ...line, end: NaN }], 10), /valid times/)
  },
)

check('SRT and WebVTT round-trip millisecond timestamps, UTF-8 lines and clipped endpoints', async () => {
  const { importSubtitles, toSrt, seconds, stamp } = await fixture()
  const file =
    '\uFEFFWEBVTT\r\n\r\n00:00.150 --> 00:01.400 align:start\r\n<b>Héllo</b> &amp; 世界\r\nSecond line' +
    '\r\n\r\n00:02.500 --> 00:07.000\r\nOutro\r\n\r\n00:09.000 --> 00:10.000\r\nOutside'
  const { cues, skipped, shortened } = importSubtitles(file, 4)
  assert.deepEqual(cues, [
    { start: 0.15, end: 1.4, text: 'Héllo & 世界\nSecond line' },
    { start: 2.5, end: 4, text: 'Outro' },
  ])
  assert.equal(skipped, 1)
  assert.equal(shortened, true)
  const exported = toSrt(cues, 4)
  assert.match(exported, /00:00:00,150 --> 00:00:01,400/)
  assert.deepEqual(importSubtitles(exported, 4).cues, cues)
  assert.equal(stamp(59.9998), '01:00.000')
  assert.equal(seconds('1:02:03,450'), 3723.45)
  assert.equal(stamp(3723.45, true), '01:02:03,450')
  assert.equal(seconds('.5'), 0.5)
  for (const invalid of ['1:61', '0:70:10', '-1', 'Infinity', '']) assert(Number.isNaN(seconds(invalid)))
  assert.throws(() => importSubtitles('empty file', 4), /SRT or VTT/)
})

check('Highlight review rejects invalid suggested cuts without substituting content', async () => {
  const { reviewHighlights, makeCut, doc } = await fixture()
  const valid = { start: 1, end: 2, title: 'Topic', reason: 'In the transcript' }
  const invalid = [
    { ...valid, start: -1 },
    { ...valid, end: 12 },
    { ...valid, end: 1.05 },
    { ...valid, start: NaN },
    { ...valid, title: '' },
  ]
  assert.deepEqual(reviewHighlights([...invalid, valid], 10), [valid])
  assert.throws(() => reviewHighlights(invalid, 10), /No usable ranges/)
  assert.throws(() => makeCut(doc, []), /Choose/)
  assert.throws(() => makeCut(doc, [invalid[1]]), /Choose times/)
})
