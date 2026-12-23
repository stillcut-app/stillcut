import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { destination, ensureArea, pngFits, viewport } from '../extension/bounds.js'

test('extension requires a selected tab with no ongoing origin grants', async () => {
  const manifest = JSON.parse(await readFile(new URL('../extension/manifest.json', import.meta.url)))
  assert.equal(manifest.manifest_version, 3)
  assert.equal(manifest.host_permissions, undefined)
  assert.equal(manifest.content_scripts, undefined)
  assert.equal(manifest.externally_connectable, undefined)
  assert.deepEqual(manifest.permissions.sort(), ['activeTab', 'debugger', 'scripting'])
})

test('handoff accepts only bare HTTPS or localhost origins', () => {
  assert.deepEqual(destination('https://Test.example:8443/'), {
    origin: 'https://test.example:8443',
    permission: 'https://test.example/*',
  })
  assert.deepEqual(destination('http://127.0.0.1:4123'), {
    origin: 'http://127.0.0.1:4123',
    permission: 'http://127.0.0.1/*',
  })
  for (const input of [
    'http://example.org',
    'http://localhost.example.com',
    'file:///tmp',
    'javascript:print()',
    'data:text/plain,x',
    'https://user@site.org',
    'https://*.site.org',
    'https://*',
    'https://site.org/path',
    'https://site.org/?token=foo',
    'https://site.org/#foo',
  ]) {
    assert.throws(() => destination(input), Error, input)
  }
})

test('breakpoint, viewport, and PNG limits reject invalid data', () => {
  assert.deepEqual(viewport('custom', 1430, 810), [1430, 810])
  assert.deepEqual(viewport('phone'), [390, 844])
  assert.equal(viewport('current'), null)
  for (const input of [
    [120, 400],
    [1920, 4999],
    [0, 0],
    [1920.5, 1080],
    [320, '960'],
    [NaN, 600],
  ]) {
    assert.throws(() => viewport('custom', ...input))
  }
  assert.throws(() => viewport('__proto__'))
  ensureArea(1440, 8320)
  assert.throws(() => ensureArea(1440, 18000))
  assert.throws(() => ensureArea(4096, 8200))
  assert.equal(pngFits('<svg/>'), false)
  assert.equal(pngFits('iVBORw0KGgo='), true)
})
