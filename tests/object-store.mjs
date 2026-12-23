// End-to-end storage contract with a disposable S3 server. Requires a local
// RustFS binary and curl with --aws-sigv4 support. No cloud account is used.
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { createServer } from 'node:net'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { server, fixture } from './instance.mjs'

const runtime = process.env.RUSTFS_BIN
if (!runtime) throw new Error('Provide RUSTFS_BIN to run the local S3 integration test.')
const root = mkdtempSync(join(tmpdir(), 'stillcut-object-test-'))
const volume = join(root, 'objects')
mkdirSync(volume)
const socket = createServer()
socket.listen(0, '127.0.0.1')
await once(socket, 'listening')
const host = '127.0.0.1:' + socket.address().port
socket.close()
await once(socket, 'close')
const endpoint = 'http://' + host
const access = randomBytes(10).toString('hex')
const secret = randomBytes(22).toString('hex')
const region = 'us-east-1',
  bucket = 'stillcut-fixture'
const storage = spawn(resolve(runtime), ['server', '--address', host, '--region', region, volume], {
  env: {
    PATH: process.env.PATH,
    HOME: root,
    RUSTFS_ACCESS_KEY: access,
    RUSTFS_SECRET_KEY: secret,
    RUSTFS_CONSOLE_ENABLE: 'false',
    RUSTFS_CONSOLE_ADDRESS: '127.0.0.1:0',
    RUSTFS_OBS_LOG_DIRECTORY: root,
    RAYON_NUM_THREADS: '1',
    TOKIO_WORKER_THREADS: '2',
  },
  cwd: root,
  stdio: ['ignore', 'ignore', 'pipe'],
})
let log = '',
  s
storage.stderr.on('data', data => {
  log = (log + data).slice(-1800)
})
const command = (verb, suffix = '') =>
  execFileSync(
    'curl',
    [
      '-q',
      '--noproxy',
      '*',
      '--max-time',
      '7',
      '--fail',
      '-sS',
      '--aws-sigv4',
      'aws:amz:' + region + ':s3',
      '--config',
      '-',
      '--request',
      verb,
      endpoint + '/' + bucket + suffix,
    ],
    { encoding: 'utf8', input: 'user = "' + access + ':' + secret + '"\n' },
  )
const objectCount = () => {
  const listing = command('GET', '?list-type=2')
  assert(listing.includes('<ListBucketResult'), 'Expected an S3 object listing')
  return listing.match(/<Key>/g)?.length ?? 0
}
async function waitForCleanup(expected) {
  // The link must fail immediately. Give the worker a bounded window to
  // finish its remote calls, well before the minute-long recovery sweep.
  const deadline = performance.now() + 10_000
  for (;;) {
    const remaining = objectCount()
    if (remaining === expected) return
    assert(remaining > expected, 'Bucket cleanup removed a live object')
    if (performance.now() >= deadline)
      throw Error('Bucket cleanup timed out with ' + (remaining - expected) + ' extra objects')
    await delay(150)
  }
}
try {
  for (let i = 0; i < 150; i++) {
    const ready = await fetch(endpoint + '/health')
      .then(() => true)
      .catch(() => false)
    if (ready) break
    if (storage.exitCode !== null || i === 149)
      throw Error(
        'Local RustFS startup failed. ' + log.replaceAll(access, '[test]').replaceAll(secret, '[test]'),
      )
    await delay(80)
  }
  command('PUT')
  s = await server(
    {
      STILLCUT_S3_BUCKET: bucket,
      STILLCUT_S3_ENDPOINT: endpoint,
      STILLCUT_S3_ACCESS_KEY_ID: access,
      STILLCUT_S3_SECRET_ACCESS_KEY: secret,
      STILLCUT_S3_REGION: region,
    },
    false,
  )
  let cookie = ''
  const call = async (path, method = 'GET', expected = 200, payload, headers = {}) => {
    const res = await fetch(s.origin + path, {
      method,
      headers: {
        'x-stillcut': '1',
        cookie,
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: payload ? JSON.stringify(payload) : undefined,
    })
    if (res.status !== expected)
      throw Error('Storage test ' + method + ' ' + path.split('?')[0] + ' ' + res.status)
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
    return res
  }
  await call('/api/library', 'POST', 200, { device: 'Object store fixture' })
  const bytes = readFileSync(fixture(s.dir, 'webm'))
  const uploads = []
  let total = 0
  for (const purpose of ['projects', 'media']) {
    const { ticket, url, contentType } = await (
      await call('/api/storage/tickets', 'POST', 200, { bytes: bytes.length, purpose })
    ).json()
    assert.equal(new URL(url).origin, endpoint)
    const result = await fetch(url, { method: 'PUT', body: bytes, headers: { 'content-type': contentType } })
    if (!result.ok)
      throw Error('Direct PUT ' + result.status + ' ' + (await result.text()).match(/<Code>[^<]+/i)?.[0])
    const project = purpose === 'projects'
    const path = '/api/' + (project ? 'projects' : 'uploads')
    const item = await (await call(path + '?kind=video&ticket=' + ticket, 'POST', 201)).json()
    const media = project ? path + '/' + item.id + '/source' : '/m/' + item.id + '/clip.mp4'
    const source = await call(media)
    const file = Buffer.from(await source.arrayBuffer())
    if (project) assert.deepEqual(file, bytes)
    else assert.equal(file.subarray(4, 8).toString(), 'ftyp')
    assert.equal(Number((await call(media, 'HEAD')).headers.get('content-length')), file.length)
    const part = await call(media, 'GET', 206, undefined, { Range: 'bytes=7-39' })
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), file.subarray(7, 40))
    assert.equal(readdirSync(join(s.dir, purpose)).length, 0)
    const count = objectCount()
    assert(count > total, 'Expected new objects in the bucket')
    uploads.push({ path: path + '/' + item.id, media, objects: count - total })
    total = count
  }
  while (uploads.length) {
    const deleted = uploads.shift()
    await call(deleted.path, 'DELETE', 204)
    await call(deleted.media, 'GET', 404)
    total -= deleted.objects
    await waitForCleanup(total)
    for (const retained of uploads) await call(retained.media, 'HEAD')
  }
  const output = s.log()
  assert(
    !/X-Amz-(Signature|Credential)/i.test(output) && !output.includes(access) && !output.includes(secret),
    'Server logs contained object store credentials or a signed URL',
  )
  console.log(
    'S3 service verified private and public uploads, original bytes, MP4 render, HEAD, ranges, and object cleanup.',
  )
} finally {
  try {
    if (s) await s.close()
  } finally {
    if (storage.exitCode === null && storage.signalCode === null) {
      const done = once(storage, 'exit')
      storage.kill('SIGTERM')
      const timer = setTimeout(() => storage.kill('SIGKILL'), 3000)
      await done
      clearTimeout(timer)
    }
    rmSync(root, { force: true, recursive: true })
  }
}
