import test from 'node:test'
import assert from 'node:assert/strict'
const check = process.features.typescript ? test : test.skip
check(
  'visual search ranks the same layout ahead of a rearranged palette and different previews',
  async () => {
    const { describe, difference } = await import('../web/src/search/compare.ts')
    const picture = (color, r = 1.6) => {
      const data = new Uint8ClampedArray(12 * 12 * 4)
      for (let i = 0; i < 144; i++) data.set([...color(i % 12, Math.floor(i / 12)), 255], i * 4)
      return describe(data, r)
    }
    const ref = picture(x => (x > 5 ? [234, 54, 54] : [180, 220, 234]))
    const similar = picture((x, y) => (x > 5 && y !== 2 ? [229, 54, 52] : [182, 221, 234]))
    const shift = picture((_, y) => (y > 5 ? [234, 54, 54] : [180, 220, 234]))
    const unrelated = picture(() => [2, 2, 2])
    assert.equal(difference(ref, ref), 0)
    assert(difference(ref, similar) < difference(ref, shift))
    assert(difference(ref, shift) < difference(ref, unrelated))
  },
)
