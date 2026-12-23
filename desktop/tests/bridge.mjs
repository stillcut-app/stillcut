// Exercise local storage, media decoding and streamed uploads with synthetic bytes.
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import {
  closeSync,
  copyFileSync,
  cpSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import assert from 'node:assert/strict'
import { verifyRecording } from './fixtures/verify-recording.mjs'
import { isolated } from './isolated.mjs'

const { STILLCUT_RENDER_FIXTURE, STILLCUT_RENDER_VIDEO } = process.env
// A distinct loopback origin exercises the actual presigned request. It
// must never see the API session, title or device, even on localhost.
const device = 'd'.repeat(16)
const projectId = 'p'.repeat(22)
const brokenId = 'b'.repeat(22)
let outstanding
let storageError
const bucket = createServer(async (req, res) => {
  try {
    assert.equal(req.method, 'PUT')
    assert(outstanding && !outstanding.sent, 'Expected exactly one staged object')
    assert.equal(req.url, outstanding.path)
    for (const header of [
      'cookie',
      'authorization',
      'referer',
      'x-stillcut',
      'x-stillcut-device',
      'x-stillcut-name',
    ])
      assert.equal(req.headers[header], undefined, 'Unexpected storage header ' + header)
    assert.equal(req.headers['content-type'], 'application/octet-stream')
    assert.equal(Number(req.headers['content-length']), outstanding.data.length)
    const chunks = []
    for await (const part of req) chunks.push(part)
    assert(Buffer.concat(chunks).equals(outstanding.data), 'Storage bytes changed')
    outstanding.sent = true
    // The following response must not be processed as a Stillcut session.
    res.setHeader('Set-Cookie', 'stillcut=' + 'x'.repeat(43) + '; HttpOnly')
    res.end()
  } catch (error) {
    storageError = error
    res.writeHead(400)
    res.end()
  }
})
bucket.listen(0, '127.0.0.1')
await once(bucket, 'listening')
const endpoint = 'http://127.0.0.1:' + bucket.address().port
await isolated(
  async ({ folder, page, work, cookie }) => {
    const win = process.platform === 'win32'
    cpSync('tests/page', page, { recursive: true })
    copyFileSync('tests/guard.js', join(page, 'guard.js'))
    if (process.platform === 'darwin') {
      // Exercise exactly the editor's frame readiness code in WKWebView.
      // Node 22.12 has no stripTypeScriptTypes yet. It can use the repo's
      // existing Vite dev dependency instead.
      const ts = readFileSync(new URL('../../web/src/engine/video-ready.ts', import.meta.url), 'utf8')
      const { stripTypeScriptTypes } = await import('node:module')
      let js
      if (stripTypeScriptTypes) js = stripTypeScriptTypes(ts)
      else {
        const { transformWithOxc } = await import('vite')
        js = (await transformWithOxc(ts, 'video-ready.ts')).code
      }
      writeFileSync(join(page, 'video-ready.js'), js)
    }
    if (STILLCUT_RENDER_FIXTURE) copyFileSync(STILLCUT_RENDER_FIXTURE, join(page, 'engine.js'))

    function sample(name, video, extras = []) {
      const path = join(folder, name + '.mp4')
      const generated = spawnSync(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-f',
          'lavfi',
          '-i',
          'testsrc2=' + video,
          ...extras,
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '10',
          '-threads',
          '1',
          '-movflags',
          '+faststart',
          path,
        ],
        { stdio: 'inherit' },
      )
      assert.equal(generated.status, 0, 'FFmpeg must include libx264')
      return path
    }
    const fixture = readFileSync(sample('clip', 's=128x64:r=15:d=1'))
    const movie = STILLCUT_RENDER_VIDEO
      ? realpathSync(STILLCUT_RENDER_VIDEO)
      : sample('large', 's=640x360:r=30:d=6', [
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=600:duration=6',
          '-c:a',
          'aac',
        ])
    assert(
      [tmpdir(), ...(!win ? ['/tmp'] : [])].some(d => realpathSync(movie).startsWith(realpathSync(d) + sep)),
      'Use synthetic footage in a temporary directory',
    )
    const size = statSync(movie).size
    assert(size > 2 ** 20 + 256, 'Use a fixture larger than 1 MiB')
    const checkRange = Buffer.alloc(128)
    const fd = openSync(movie, 'r')
    readSync(fd, checkRange, 0, 128, size - 128)
    closeSync(fd)
    let configReads = 0
    let beforeFailure
    return ({ req, res, raw }) => {
      assert.equal(req.headers['x-stillcut'], '1')
      if (req.url === '/api/library') {
        assert.equal(req.method, 'POST')
        assert(!req.headers.cookie)
        res.setHeader('Set-Cookie', cookie + '; HttpOnly; SameSite=Lax')
        res.end('{}')
        return
      }
      assert.equal(req.headers.cookie, cookie)
      if (req.url === '/api/config') {
        assert.equal(req.method, 'GET')
        assert.equal(req.headers['x-stillcut-device'], device)
        const direct = ++configReads > 1
        res.end(JSON.stringify({ storage: { direct, endpoint: direct ? endpoint : null } }))
        return
      }
      if (
        req.url === '/api/projects/' + brokenId + '/source' ||
        req.url === '/api/projects/' + projectId + '/source'
      ) {
        assert.equal(req.method, 'GET')
        assert.equal(req.headers['x-stillcut-device'], device)
        const broken = req.url.includes(brokenId)
        if (broken) beforeFailure = readdirSync(work).sort()
        else assert.deepEqual(readdirSync(work).sort(), beforeFailure, 'Incomplete project file was removed')
        const bytes = broken ? Buffer.alloc(64) : fixture
        res.writeHead(200, {
          'Content-Type': 'video/mp4',
          'Content-Length': bytes.length,
          'Content-Disposition': 'attachment; filename="untrusted.exe"',
        })
        res.end(bytes)
        return
      }
      assert.equal(req.method, 'POST')
      if (process.platform === 'darwin' && req.url === '/api/check-local') {
        res.end(JSON.stringify(verifyRecording(work)))
        return
      }
      if (req.url === '/api/storage/tickets') {
        assert.equal(req.headers['x-stillcut-device'], device)
        assert.equal(req.headers['content-type'], 'application/json')
        assert(!outstanding)
        const purpose = configReads === 2 ? 'media' : 'projects'
        assert.deepEqual(JSON.parse(raw.toString()), { purpose, bytes: fixture.length })
        const ticket = (purpose === 'media' ? 'm' : 'a').repeat(22)
        const path = '/bucket/staging/' + ticket + '/source?test=local%2Fsignature'
        outstanding = { ticket, path, purpose, data: fixture, sent: false }
        res.end(
          JSON.stringify({
            ticket,
            url: endpoint + path,
            expires: Math.floor(Date.now() / 1000) + 60,
            contentType: 'application/octet-stream',
          }),
        )
        return
      }
      if (req.url === '/api/fixture') {
        res.end(fixture.toString('base64'))
        return
      }
      if (req.url === '/api/large') {
        const dest = JSON.parse(raw.toString())
        assert.equal(realpathSync(dirname(dest)), realpathSync(work))
        assert(/^[a-zA-Z0-9_-]{22}\.mp4$/.test(basename(dest)))
        const file = lstatSync(dest)
        assert(file.isFile() && file.size === 0 && file.nlink === 1)
        copyFileSync(movie, dest)
        res.end(
          JSON.stringify({
            size,
            checkRange: checkRange.toString('base64'),
            render: !!STILLCUT_RENDER_FIXTURE,
          }),
        )
        return
      }
      const path = new URL(req.url, 'http://127.0.0.1')
      assert.equal(path.searchParams.get('kind'), 'video')
      assert.equal(req.headers['x-stillcut-name'], Buffer.from('Résumé · 2').toString('base64url'))
      if (configReads > 0) assert.equal(req.headers['x-stillcut-device'], device)
      if (outstanding) {
        assert(outstanding.sent, 'Finalized before storage accepted the bytes')
        const project = outstanding.purpose === 'projects'
        assert.equal(path.pathname, project ? '/api/projects' : '/api/uploads')
        assert.equal(path.searchParams.get('ttl'), project ? null : '3600')
        assert.equal(path.searchParams.get('ticket'), outstanding.ticket)
        assert.equal(raw.length, 0)
        outstanding = undefined
      } else {
        assert(configReads <= 1, 'Expected direct storage')
        assert.equal(path.pathname, '/api/uploads')
        assert.equal(path.searchParams.get('ttl'), '3600')
        assert.equal(Number(req.headers['content-length']), fixture.length)
        assert(raw.equals(fixture), 'Uploaded bytes changed')
      }
      res.writeHead(201)
      res.end('{"ok":true}')
    }
  },
  STILLCUT_RENDER_FIXTURE ? 120000 : process.platform === 'darwin' ? 60000 : 30000,
).finally(() => {
  bucket.close()
  bucket.closeAllConnections()
  if (storageError) throw storageError
})
