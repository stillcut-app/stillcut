import assert from 'node:assert/strict'
import test from 'node:test'

const suite = process.features.typescript ? test : test.skip
suite('Capture restore and project navigation share a queue that recovers after failure', async t => {
  const { applyNativeLayout } = await import('../web/src/platform.ts')
  const { resetWindow } = await import('../web/src/capture/native.ts')
  const original = globalThis.window
  t.after(() => {
    if (original === undefined) delete globalThis.window
    else globalThis.window = original
  })
  const calls = []
  let release
  globalThis.window = {
    __TAURI_INTERNALS__: {
      async invoke(command, { mode }) {
        assert.equal(command, 'layout')
        calls.push(mode)
        if (mode === 'workspace') {
          await new Promise(resolve => {
            release = resolve
          })
          throw Error('Display changed')
        }
      },
    },
  }
  const library = applyNativeLayout('workspace')
  const launcher = resetWindow()
  const editor = applyNativeLayout('editor')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, ['workspace'])
  release()
  await assert.rejects(library, /Display changed/)
  await Promise.all([launcher, editor])
  assert.deepEqual(calls, ['workspace', 'launcher', 'editor'])
})
