// Exercise a copy of the built application, including its real JS, chunks,
// fonts, graphics and styles. Keep the web/dist directory unchanged.
import { copyFileSync, cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { isolated } from './isolated.mjs'

const source = '../web/dist'
const original = readFileSync(join(source, 'index.html'), 'utf8')
assert(
  original.includes('<!--stillcut-head-->') && original.includes('/stillcut.svg'),
  'Build the current Stillcut frontend with npm run build:web first.',
)
let configCount = 0,
  libraryCount = 0,
  localSource
await isolated(({ page, cookie, projectFiles, work }) => {
  cpSync(source, page, { recursive: true })
  const html = readFileSync(join(page, 'index.html'), 'utf8')
  assert.equal(html, original, 'The production build changed. Retry once it has finished.')
  for (const name of ['guard.js', 'app-check.js']) copyFileSync(join('tests', name), join(page, name))
  writeFileSync(
    join(page, 'index.html'),
    html
      .replace('<head>', '<head><script src="/guard.js"></script>')
      .replace('</body>', '<script type="module" src="/app-check.js"></script></body>'),
  )
  return ({ req, res, raw, origin }) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/api/changelog' && req.method === 'GET') {
      res.end(
        JSON.stringify([
          { title: 'Sample host news', date: '2026-12-23', version: '1.0.0', changes: ['Local test only'] },
        ]),
      )
      return
    }
    if (req.url === '/api/config' && req.method === 'GET') {
      configCount++
      res.end(
        JSON.stringify({
          version: '1.0.0',
          origin,
          operator: 'Stillcut test host',
          location: '',
          contact: '',
          uploadKey: false,
          limit: 512 * 2 ** 20,
          seconds: 1800,
          libraryLimit: 2 ** 31,
          maxItems: 500,
          downloads: [],
        }),
      )
      return
    }
    assert.equal(req.method, 'POST')
    if (req.url === '/api/check-local') {
      const files = readdirSync(projectFiles)
      assert.equal(files.length, 1, 'Edits should use one pinned source')
      assert.match(files[0], /^[A-Za-z0-9_-]{22}\.jpe?g$/)
      assert.equal(readdirSync(work).length, 0, 'No temporary source should remain')
      if (localSource) assert.equal(localSource, files[0], 'The pinned source should be reused')
      else assert.equal(libraryCount, 0, 'Editing locally should not create a remote session')
      localSource = files[0]
      res.end('{}')
      return
    }
    assert.equal(req.url, '/api/library', 'The local editor should never upload the sample')
    const { device, accessKey } = JSON.parse(raw.toString())
    assert.match(device, /^Stillcut on /)
    assert.equal(accessKey, '')
    if (libraryCount++) assert.equal(req.headers.cookie, cookie)
    else assert(!req.headers.cookie)
    res.setHeader('Set-Cookie', cookie + '; HttpOnly; SameSite=Lax')
    res.end(
      JSON.stringify({
        items: [],
        used: 0,
        devices: [{ id: 'local', name: device, current: true, created: Math.floor(Date.now() / 1000) }],
      }),
    )
  }
}, 120000)
assert(configCount >= 2, 'The production app should initialize again after reload')
assert(libraryCount >= 2, 'Shared and Settings should each load the connected library')
