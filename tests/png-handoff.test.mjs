import assert from 'node:assert/strict'
import test from 'node:test'

const suite = process.features.typescript ? test : test.skip
suite('Desktop stores cropped PNGs once and keeps large and imported files on bounded staging', async t => {
  const { pinBlob } = await import('../web/src/platform.ts')
  const original = globalThis.window
  t.after(() => {
    if (original === undefined) delete globalThis.window
    else globalThis.window = original
  })

  const calls = []
  let direct = true
  const crop = new Blob([Uint8Array.of(137, 80, 78, 71)], { type: 'image/png' })
  globalThis.window = {
    __TAURI_INTERNALS__: {
      async invoke(name, data, options) {
        calls.push(name)
        if (name === 'persist_png') {
          assert.deepEqual(data, await crop.arrayBuffer())
          return direct ? '/projects/image.png' : null
        }
        if (name === 'work_new') return '/work/image.png'
        if (name === 'work_append') {
          assert.equal(options.headers['x-file'], 'image.png')
          assert(data instanceof ArrayBuffer && data.byteLength <= 2 ** 21)
          return
        }
        if (name === 'persist_work') return '/projects/import.png'
        assert.fail('Unexpected IPC operation ' + name)
      },
    },
  }
  assert.equal(await pinBlob(crop), '/projects/image.png')
  assert.deepEqual(calls.splice(0), ['persist_png'])
  const imported = new File([crop], 'import.png', { type: 'image/png' })
  assert.equal(await pinBlob(imported), '/projects/import.png')
  assert.deepEqual(calls.splice(0), ['work_new', 'work_append', 'persist_work'])
  direct = false
  assert.equal(await pinBlob(crop), '/projects/import.png')
  assert.deepEqual(calls.splice(0), ['persist_png', 'work_new', 'work_append', 'persist_work'])
  // Model a large capture without allocating one. No whole-file read is allowed.
  const large = {
    type: 'image/png',
    size: (8 << 20) + 1,
    slice: () => crop,
    arrayBuffer: () => assert.fail('Whole-file read for a large image'),
  }
  assert.equal(await pinBlob(large), '/projects/import.png')
  assert.deepEqual(calls, ['work_new', ...Array(5).fill('work_append'), 'persist_work'])
})
