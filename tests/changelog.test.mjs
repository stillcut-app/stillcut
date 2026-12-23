import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { server } from './instance.mjs'
import { spawnSync } from 'node:child_process'
import { bin } from './instance.mjs'

test('Operator can update plain-text notes without a restart or an HTTP writer', async () => {
  const s = await server({}, false)
  try {
    const get = async () => await (await fetch(s.origin + '/api/changelog')).json()
    assert.deepEqual(await get(), [])
    const path = join(s.dir, 'announcement.json')
    const entry = {
      title: 'Preview & share',
      date: '2026-12-23',
      version: '1.0.0',
      changes: ['New timeline', '<strong>Plain text</strong>'],
    }
    writeFileSync(path, JSON.stringify([entry]))
    s.cli('changelog', path)
    assert.deepEqual(await get(), [entry])
    assert.deepEqual(JSON.parse(s.cli('changelog')), [entry])
    const invalid = spawnSync(bin, ['changelog', '-'], { input: '[{}]', env: s.env })
    assert.notEqual(invalid.status, 0)
    assert.deepEqual(await get(), [entry])
    const closed = await fetch(s.origin + '/api/changelog', {
      method: 'POST',
      headers: { 'x-stillcut': '1', 'content-type': 'application/json' },
      body: '[]',
    })
    assert(!closed.ok)
    assert.deepEqual(await get(), [entry])
    assert.equal(spawnSync(bin, ['changelog', '-'], { input: '[]', env: s.env }).status, 0)
    assert.deepEqual(await get(), [])
  } finally {
    await s.close()
  }
})
