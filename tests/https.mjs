// An isolated HTTPS reverse-proxy test. No public DNS, trust-store changes
// or network access outside loopback. Supply CADDY_BIN or put caddy on PATH.
import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { request } from 'node:https'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { server, fixture } from './instance.mjs'
import assert from 'node:assert/strict'
const dir = mkdtempSync(join(tmpdir(), 'stillcut-proxy-'))
const cert = join(dir, 'server.crt'),
  key = join(dir, 'server.key')
try {
  writeFileSync(
    join(dir, 'tls.conf'),
    [
      '[req]',
      'distinguished_name=subject',
      'prompt=no',
      'x509_extensions=ext',
      '[subject]',
      'CN=127.0.0.1',
      '[ext]',
      'subjectAltName=IP:127.0.0.1,DNS:stillcut.test,DNS:web.stillcut.test',
      'basicConstraints=CA:FALSE',
    ].join('\n') + '\n',
  )
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-keyout',
      key,
      '-out',
      cert,
      '-config',
      join(dir, 'tls.conf'),
    ],
    { stdio: 'pipe' },
  )
  const clip = fixture(dir)
  await check(false, clip)
  await check(true, clip)
} finally {
  rmSync(dir, { force: true, recursive: true })
}

async function check(split, clip) {
  const ca = readFileSync(cert)
  const socket = createServer()
  let s,
    proxy,
    log = ''
  try {
    socket.listen(0, '127.0.0.1')
    await once(socket, 'listening')
    const port = socket.address().port
    const host = (split ? 'stillcut.test:' : '127.0.0.1:') + port
    const origin = 'https://' + host
    const webOrigin = split ? 'https://web.' + host : origin
    const web = split ? webOrigin : ''
    s = await server({
      STILLCUT_ORIGIN: origin,
      STILLCUT_WEB_ORIGIN: web,
      STILLCUT_TRUST_PROXY: '1',
      STILLCUT_UPLOAD_KEY: 'temporary-test-only-key',
    })
    socket.close()
    await once(socket, 'close')
    const conf =
      '{\n\tadmin off\n\tauto_https disable_redirects\n}\n' +
      readFileSync('Caddyfile', 'utf8')
        .replace('app:4123', new URL(s.origin).host)
        .replace('encode zstd gzip', `bind 127.0.0.1\n\ttls "${cert}" "${key}"\n\tencode zstd gzip`)
    const file = join(dir, 'Caddyfile')
    writeFileSync(file, conf)
    proxy = spawn(process.env.CADDY_BIN || 'caddy', ['run', '--config', file, '--adapter', 'caddyfile'], {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        XDG_DATA_HOME: dir,
        XDG_CONFIG_HOME: dir,
        HOME: dir,
        STILLCUT_DOMAIN: host,
        STILLCUT_WEB_ORIGIN: web,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    proxy.stdout.on('data', d => (log += d))
    proxy.stderr.on('data', d => (log += d))
    proxy.on('error', err => (log += err.message))
    // Keep the socket on loopback while testing the two real Host/SNI pairs.
    const at =
      base =>
      (path, headers = {}, data, method = data ? 'POST' : 'GET') =>
        new Promise((resolve, reject) => {
          const { host, hostname } = new URL(base)
          const options = {
            hostname: '127.0.0.1',
            port,
            path,
            method,
            headers: { host, ...(data ? { 'content-length': Buffer.byteLength(data) } : {}), ...headers },
            ...(split ? { servername: hostname } : {}),
            ca,
            timeout: 15000,
            agent: false,
          }
          const req = request(options, response => {
            const parts = []
            response.on('error', reject)
            response.on('data', buf => parts.push(buf))
            response.on('end', () =>
              resolve({ body: Buffer.concat(parts), headers: response.headers, status: response.statusCode }),
            )
          })
          req.on('error', reject)
          req.on('timeout', () => req.destroy(new Error('Proxy took too long')))
          req.end(data)
        })
    const go = at(origin)
    const app = at(webOrigin)
    let up = false,
      failure = ''
    for (let i = 0; i < 80; i++) {
      const result = await go('/healthz').catch(error => {
        failure = error.message
      })
      if (result?.status === 200) {
        up = true
        break
      }
      if (result) failure = 'HTTP ' + result.status
      if (!proxy.pid || proxy.exitCode != null || proxy.signalCode != null) break
      await delay(65)
    }
    assert(up, origin + '/healthz ' + failure + '\n' + log.slice(-790))
    assert.equal((await go('/')).status, 200)
    assert.equal((await app('/app')).status, 200)
    assert.equal((await app('/app/settings')).status, 200)
    const config = JSON.parse((await app('/api/config')).body)
    assert.equal(config.origin, origin)
    assert.equal(config.webOrigin, webOrigin)
    const json = { 'x-stillcut': '1', origin: webOrigin, 'content-type': 'application/json' }
    if (split) {
      const query = '?import=library&from=one%2Ftwo+three&flag=&from=four'
      for (const [site, path, location] of [
        [go, '/app', webOrigin + '/app'],
        [go, '/app' + query, webOrigin + '/app' + query],
        [go, '/app/settings' + query, webOrigin + '/app/settings' + query],
        [go, '/app/import' + query, webOrigin + '/app/import' + query],
        [app, '/' + query, webOrigin + '/app' + query],
        [app, '/terms' + query, origin + '/terms' + query],
      ]) {
        const res = await site(path)
        assert.equal(res.status, 307, path)
        assert.equal(new URL(res.headers.location, site === app ? webOrigin : origin).href, location)
      }
      assert.equal((await app('/api/library', { ...json, origin }, '{}')).status, 403)
      assert.equal((await go('/api/library', json, '{}')).status, 403)
    }
    const session = await app('/api/library', json, JSON.stringify({ accessKey: 'temporary-test-only-key' }))
    assert.equal(session.status, 200)
    const secure = session.headers['set-cookie'][0]
    assert(secure.includes('Secure') && secure.includes('__Host-stillcut=') && secure.includes('HttpOnly'))
    assert(secure.includes('Path=/') && !/;\s*domain=/i.test(secure))
    const cookie = secure.split(';')[0]
    const { code } = JSON.parse((await app('/api/pair', { ...json, cookie }, '{}')).body)
    const pair = await app('/api/link', json, JSON.stringify({ code, device: 'Second device' }))
    assert.equal(pair.status, 200)
    const paired = pair.headers['set-cookie'][0].split(';')[0]
    assert.notEqual(paired, cookie)
    const bot = { 'user-agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)' }
    for (const [type, src, name, mime] of [
      ['image', 'web/public/mark.png', 'shot.png', 'image/png'],
      ['video', clip, 'clip.mp4', 'video/mp4'],
    ]) {
      const bytes = readFileSync(src)
      const upload = {
        'x-stillcut': '1',
        origin: webOrigin,
        cookie,
        'content-type': 'application/octet-stream',
      }
      const project = await app('/api/projects?kind=' + type, upload, bytes)
      assert.equal(project.status, 201, project.body.toString().slice(-240))
      const { id: privateId, revision } = JSON.parse(project.body)
      const projectPath = '/api/projects/' + privateId
      assert.equal((await app(projectPath + '/source')).status, 401)
      assert.equal((await go('/s/' + privateId, bot)).status, 404)
      assert.equal((await go('/m/' + privateId + '/' + name, bot)).status, 404)
      const original = await app(projectPath + '/source', { cookie: paired, range: 'bytes=0-31' })
      assert.equal(original.status, 206)
      assert.equal(original.headers['cache-control'], 'no-store')
      assert.deepEqual(original.body, bytes.subarray(0, 32))
      assert.equal((await app(projectPath + '/thumbnail', { cookie: paired })).status, 200)
      const result = await app('/api/uploads?kind=' + type, upload, bytes)
      assert.equal(result.status, 201, result.body.toString().slice(-240))
      const { id } = JSON.parse(result.body)
      const link = '/s/' + id,
        media = '/m/' + id + '/' + name
      const base = await go(link, bot)
      assert.equal(base.status, 200)
      if (split) {
        assert.equal((await app(link, bot)).status, 200)
        assert.equal((await app(media, bot, undefined, 'HEAD')).status, 200)
      }
      const meta = base.body.toString()
      assert(meta.includes('property="og:url" content="' + origin + link + '"'))
      assert(
        meta.includes(
          (type === 'image' ? 'property="og:image:secure_url"' : 'property="og:video:secure_url"') +
            ' content="' +
            origin +
            media +
            '"',
        ),
      )
      const head = await go(media, bot, undefined, 'HEAD')
      assert.equal(head.status, 200)
      assert.equal(head.headers['content-type'], mime)
      assert.equal(head.headers['accept-ranges'], 'bytes')
      const range = await go(media, { ...bot, range: 'bytes=0-31' })
      assert.equal(range.status, 206)
      assert.equal(range.body.length, 32)
      assert.equal((await go('/m/' + id + '/preview.jpg', bot)).headers['content-type'], 'image/jpeg')
      assert.equal(
        (
          await app(
            '/api/uploads/' + id,
            { 'x-stillcut': '1', origin: webOrigin, cookie: paired },
            undefined,
            'DELETE',
          )
        ).status,
        204,
      )
      assert.equal((await go(media, bot)).status, 404)
      const remove = rev => app(projectPath, { ...json, cookie }, JSON.stringify({ revision: rev }), 'DELETE')
      assert.equal((await remove(revision + 1)).status, 409)
      assert.equal((await remove(revision)).status, 204)
      assert.equal((await app(projectPath + '/source', { cookie: paired })).status, 404)
      console.log(
        'Verified ' +
          (split ? 'split' : 'single') +
          '-origin HTTPS ' +
          mime +
          ' metadata, poster, public and private byte ranges, secure cookies, pairing and deletion through Caddy',
      )
    }
  } finally {
    if (socket.listening) socket.close()
    if (proxy?.pid && proxy.exitCode === null && proxy.signalCode === null) {
      const ended = once(proxy, 'exit')
      const cutoff = setTimeout(() => proxy.kill('SIGKILL'), 4000)
      proxy.kill('SIGTERM')
      await ended.finally(() => clearTimeout(cutoff))
    }
    await s?.close()
  }
}
