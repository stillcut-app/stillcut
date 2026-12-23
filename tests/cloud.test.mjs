import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { server, fixture } from './instance.mjs'
import { bucket } from './bucket.mjs'
function client(service, key) {
  let cookie = ''
  return async (path, method = 'GET', value, expected = 200, extra = {}) => {
    const body = !value || Buffer.isBuffer(value) ? value : JSON.stringify(value)
    const r = await fetch(service.origin + '/api' + path, {
      method,
      headers: {
        'x-stillcut': '1',
        ...(cookie ? { cookie } : {}),
        ...(key ? { Authorization: 'Bearer ' + key } : {}),
        ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}),
        ...extra,
      },
      body,
    })
    if (r.headers.has('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0]
    if (r.status !== expected)
      assert.fail(method + ' ' + path + ' ' + r.status + ' ' + (await r.text()).slice(0, 250))
    if (method === 'HEAD' || expected === 204) return r
    return (r.headers.get('content-type') || '').includes('json')
      ? await r.json()
      : Buffer.from(await r.arrayBuffer())
  }
}
test('Cloud originals stay private, keys have one scope, edits use revisions and pairing respects ownership', async t => {
  const s = await server({}, false)
  t.after(s.close)
  const me = client(s),
    other = client(s),
    guest = client(s)
  const { devices } = await me('/library', 'POST', { device: 'Owner' })
  await other('/library', 'POST', { device: 'Other' })
  const bytes = readFileSync(fixture(s.dir))
  const token = await me('/keys', 'POST', { label: 'Clip sync', scope: 'projects', days: 7 }, 201)
  const listing = await me('/keys')
  assert.equal(listing.length, 1)
  assert(!JSON.stringify(listing).includes(token.token))
  const sync = client(s, token.token)
  const h = { 'x-stillcut-name': Buffer.from('Design review').toString('base64url') }
  await me('/projects?kind=video', 'POST', bytes, 409, { 'x-stillcut-device': 'different' })
  const p = await sync('/projects?kind=video', 'POST', bytes, 201, h)
  assert.equal(p.title, 'Design review')
  assert.equal(p.mime, 'video/mp4')
  assert.equal((await me('/projects'))[0].revision, 1)
  assert.deepEqual(await other('/projects'), [])
  const base = '/projects/' + p.id
  await other(base, 'GET', undefined, 404)
  await guest(base + '/source', 'GET', undefined, 401)
  await other(base + '/source', 'GET', undefined, 404)
  await sync('/keys', 'GET', undefined, 401)
  await sync('/uploads?kind=video', 'POST', bytes, 401)
  const privateResponse = await me(base + '/source', 'HEAD', undefined, 200, {
    'x-stillcut-device': devices[0].id,
  })
  assert.equal(privateResponse.headers.get('cache-control'), 'no-store')
  assert.equal(privateResponse.headers.get('content-length'), String(bytes.length))
  assert.deepEqual(
    await sync(base + '/source', 'GET', undefined, 206, { range: 'bytes=5-35' }),
    bytes.subarray(5, 36),
  )
  assert.equal((await fetch(s.origin + '/m/' + p.id + '/clip.mp4')).status, 404)
  const snapshot = { thumb: '', mode: 'motion', tags: ['review'] }
  const update = await me(base, 'PATCH', { revision: 1, title: 'New version', snapshot })
  assert.equal(update.revision, 2)
  await me(base, 'DELETE', { revision: 1 }, 409)
  await me(base, 'DELETE', Buffer.from('{"revision":1}'), 400)
  await me(base, 'DELETE', { revision: 1 }, 400, { 'Content-Type': 'text/plain' })
  assert.equal((await me(base)).revision, 2)
  await me(base + '/transcript', 'POST', {}, 503)
  await sync(base + '/transcript', 'POST', {}, 401)
  await me('/assist/plan', 'POST', { cues: [] }, 503)
  assert.deepEqual((await sync(base)).snapshot, snapshot)
  await sync(base, 'PATCH', { revision: 1, title: 'Stale copy' }, 409)
  await other(base, 'DELETE', undefined, 404)
  const code = (await other('/pair', 'POST', {})).code
  await me('/link', 'POST', { code }, 400)
  const reader = await me('/keys', 'POST', { label: 'Display', scope: 'read', days: 1 }, 201)
  const read = client(s, reader.token)
  assert.deepEqual(await read('/uploads'), [])
  await read(base, 'GET', undefined, 401)
  const writer = await me('/keys', 'POST', { label: 'CI uploads', scope: 'upload', days: 10 }, 201)
  const share = client(s, writer.token)
  const item = await share('/uploads?kind=video', 'POST', bytes, 201, h)
  assert.equal((await read('/uploads'))[0].id, item.id)
  await share('/uploads', 'GET', undefined, 401)
  await share('/library', 'DELETE', undefined, 401)
  await me('/keys/' + token.id, 'DELETE', undefined, 204)
  await sync(base, 'GET', undefined, 401)
  await me('/library', 'DELETE', undefined, 200)
  assert.deepEqual(readdirSync(join(s.dir, 'projects')), [])
  await read('/uploads', 'GET', undefined, 401)
})
test('Signed direct uploads, object-backed private originals, byte ranges, offline errors and link revocation', async t => {
  const store = await bucket()
  t.after(() => store.close())
  const s = await server(store.config, false)
  t.after(s.close)
  const me = client(s),
    other = client(s)
  const conf = await me('/config')
  assert.equal(conf.storage.direct, true)
  assert.equal(conf.storage.endpoint, store.endpoint)
  assert(!JSON.stringify(conf).includes('fixture-placeholder'))
  await me('/library', 'POST', { device: 'Primary' })
  await other('/library', 'POST', { device: 'Second' })
  const bytes = readFileSync(fixture(s.dir, 'webm'))
  async function send(purpose) {
    const t = await me('/storage/tickets', 'POST', { bytes: bytes.length, purpose })
    assert.equal(new URL(t.url).origin, store.endpoint)
    assert.equal(
      (await fetch(t.url, { method: 'PUT', body: bytes, headers: { 'content-type': t.contentType } })).status,
      200,
    )
    return t.ticket
  }
  await me('/storage/tickets', 'POST', { bytes: 0, purpose: 'media' }, 413)
  const token = await send('media')
  const claim = '/uploads?kind=video&ticket=' + token
  await other(claim, 'POST', undefined, 400)
  await me('/projects?kind=video&ticket=' + token, 'POST', undefined, 400)
  const media = await me(claim, 'POST', undefined, 201)
  await me(claim, 'POST', undefined, 400)
  const url = s.origin + '/m/' + media.id + '/clip.mp4'
  const response = await fetch(url, { headers: { Range: 'bytes=10-20' } })
  assert.equal(response.status, 206)
  assert.equal(response.headers.get('content-type'), 'video/mp4')
  assert.equal((await response.arrayBuffer()).byteLength, 11)
  assert.equal((await fetch(url, { method: 'HEAD' })).headers.get('content-length'), String(media.bytes))
  const project = await me('/projects?kind=video&ticket=' + (await send('projects')), 'POST', undefined, 201)
  const p = '/projects/' + project.id
  assert.deepEqual(await me(p + '/source'), bytes)
  assert.equal(store.keys.size, 3)
  assert.deepEqual(readdirSync(join(s.dir, 'projects')), [])
  assert.deepEqual(readdirSync(join(s.dir, 'media')), [])
  store.offline(true)
  await me(p + '/source', 'GET', undefined, 502)
  await me(p, 'DELETE', undefined, 204)
  await me('/uploads/' + media.id, 'DELETE', undefined, 204)
  assert.equal((await fetch(url)).status, 404)
  await me(p + '/source', 'GET', undefined, 404)
  store.offline(false)
  assert.deepEqual(store.unexpected, [])
  assert(store.seen.some(row => row[0] === 'PUT' && row[2].includes('content-length')))
  assert(!s.log().includes('X-Amz-Signature'))
})
