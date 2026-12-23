import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { request } from 'node:http'
import { server, fixture } from './instance.mjs'

const bot = { 'user-agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)' }
function session(origin) {
  let cookie = ''
  return async (path, method = 'GET', body, headers = {}, status = 200) => {
    const data = body !== undefined && !Buffer.isBuffer(body) ? JSON.stringify(body) : body
    const response = await fetch(origin + path, {
      method,
      headers: {
        'x-stillcut': '1',
        ...(cookie ? { cookie } : {}),
        ...(!Buffer.isBuffer(body) ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: data,
    })
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0]
    const raw = Buffer.from(await response.arrayBuffer())
    assert.equal(
      response.status,
      status,
      method + ' ' + path + ' ' + response.status + ' ' + raw.toString('utf8', 0, 300),
    )
    return { headers: response.headers, raw, json: () => JSON.parse(raw) }
  }
}
test('viewer reactions and timestamped feedback require opt-in and are moderated per capture', async t => {
  const s = await server({}, false)
  t.after(() => s.close())
  const owner = session(s.origin),
    viewer = session(s.origin)
  await owner('/api/library', 'POST', {})
  const video = readFileSync(fixture(s.dir))
  const item = (await owner('/api/uploads?kind=video', 'POST', video, {}, 201)).json()
  assert.equal(item.feedback, false)
  const url = '/api/public/' + item.id + '/feedback',
    settings = '/api/uploads/' + item.id
  const alice = { 'x-stillcut-feedback': crypto.randomUUID() },
    bob = { 'x-stillcut-feedback': crypto.randomUUID() }
  await viewer(url, 'GET', undefined, alice, 404)
  await owner(settings, 'PATCH', { feedback: true })
  const first = (
    await viewer(url, 'POST', { action: 'comment', text: 'Good transition!', time: 1 }, alice)
  ).json()
  assert.equal(first.comments[0].mine, true)
  assert.equal(first.comments[0].time, 1)
  const read = (await viewer(url, 'GET', undefined, bob)).json()
  assert.equal(read.comments[0].mine, false)
  assert.equal(read.comments[0].removable, false)
  assert.equal(JSON.stringify(read).includes(alice['x-stillcut-feedback']), false)
  await viewer(url, 'POST', { action: 'comment', text: 'Too late', time: 55 }, alice, 400)
  await viewer(url, 'POST', { action: 'comment', text: '  ' }, alice, 400)
  await viewer(url, 'POST', { action: 'react', value: 'like' }, bob)
  const votes = (await viewer(url, 'POST', { action: 'react', value: 'love' }, bob)).json()
  assert.deepEqual(votes.reactions, { love: 1 })
  const remove = { action: 'delete', comment: first.comments[0].id }
  await viewer(url, 'POST', remove, bob, 404)
  assert.deepEqual((await owner(url, 'POST', remove, bob)).json().comments, [])
  await viewer(url, 'POST', { action: 'comment', text: 'A second comment' }, alice)
  await owner(settings, 'PATCH', { feedback: false })
  await viewer(url, 'GET', undefined, alice, 404)
  await owner(settings, 'PATCH', { feedback: true, clearFeedback: true })
  assert.deepEqual((await viewer(url)).json(), { comments: [], reactions: {}, current: null })
  await viewer(url, 'POST', { action: 'react', value: 'celebrate' }, bob)
  await owner(settings, 'DELETE', undefined, {}, 204)
  await viewer(url, 'GET', undefined, alice, 404)
})
test('editing rights, upload validation, crawler metadata, range requests, moderation, revocation and cleanup', async t => {
  const s = await server({}, false)
  t.after(() => s.close())
  const a = session(s.origin),
    b = session(s.origin),
    c = session(s.origin)
  const file = readFileSync('web/public/mark.png')
  const init = await a('/api/library', 'POST', {})
  assert.match(init.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/)
  const device = init.json().devices.find(d => d.current).id
  await b('/api/library', 'POST', {})
  await b('/api/uploads?kind=image', 'POST', file, { 'x-stillcut-device': device }, 409)
  await c('/api/uploads?kind=image', 'POST', file, {}, 401)
  await a('/api/uploads?kind=image', 'POST', file, { origin: 'https://other.invalid' }, 403)
  await a('/api/uploads?kind=image', 'POST', Buffer.from('<svg></svg>'), {}, 422)
  await a('/api/uploads?kind=video', 'POST', file, {}, 422)
  await a('/api/uploads?kind=image&ttl=-1', 'POST', file, {}, 400)
  const name = '<script>alert("snow 雪")</script>'
  const share = (
    await a(
      '/api/uploads?kind=image&ttl=86400',
      'POST',
      file,
      { 'x-stillcut-device': device, 'x-stillcut-name': Buffer.from(name).toString('base64url') },
      201,
    )
  ).json()
  assert.equal(share.width, 160)
  assert.equal(share.title, name)
  assert.equal(share.id.length, 22)
  assert.ok(share.expires > share.created)
  const page = (await c('/s/' + share.id, 'GET', undefined, bot)).raw.toString()
  assert.ok(page.includes('&lt;script&gt;alert(&quot;snow 雪&quot;)') && !page.includes(name))
  assert.ok(page.includes('property="og:image" content="' + s.origin + '/m/' + share.id + '/shot.png"'))
  const full = (await c('/m/' + share.id + '/shot.png')).raw
  assert.ok(full.length > 100)
  await b('/api/uploads/' + share.id, 'PATCH', { title: 'changed' }, {}, 404)
  await b('/api/uploads/' + share.id, 'DELETE', undefined, {}, 404)
  await b('/api/uploads/' + share.id, 'GET', undefined, {}, 405)
  await b('/m/' + share.id + '/source', 'GET', undefined, {}, 404)
  const code = (await a('/api/pair', 'POST')).json().code
  const linked = (await b('/api/link', 'POST', { code })).json()
  assert.equal(linked.items[0].id, share.id)
  await c('/api/link', 'POST', { code }, {}, 400)
  assert.equal(
    (await b('/api/uploads/' + share.id, 'PATCH', { title: 'happy', ttl: 0 })).json().expires,
    null,
  )
  await a('/api/devices/' + linked.devices.find(d => d.current).id, 'DELETE')
  await b('/api/uploads/' + share.id, 'DELETE', undefined, {}, 401)
  const receipt = (
    await c('/api/reports', 'POST', { reason: 'privacy', item: share.id, detail: 'sensitive information' })
  ).json().receipt
  assert.ok(s.cli('reports').includes(receipt))
  s.cli('resolve', receipt)
  assert.equal(s.cli('reports'), '')
  const imgStart = performance.now()
  const webp = (
    await a('/api/uploads?kind=image', 'POST', readFileSync('web/public/valley.webp'), {}, 201)
  ).json()
  t.diagnostic(
    '2000px WebP normalized, thumbnail ready in ' + Math.round(performance.now() - imgStart) + 'ms',
  )
  s.cli('remove', webp.id)
  for (const [type, tracks] of [
    ['mp4', 1],
    ['webm', 1],
    ['mp4', 2],
    ['mp4', 0],
  ]) {
    const src = readFileSync(fixture(s.dir, type, tracks))
    const start = performance.now()
    const clip = (await a('/api/uploads?kind=video', 'POST', src, {}, 201)).json()
    t.diagnostic(
      type +
        ' with ' +
        tracks +
        ' audio tracks uploaded and prepared in ' +
        Math.round(performance.now() - start) +
        'ms',
    )
    assert.ok(clip.duration > 1 && clip.width === 480 && clip.height === 270)
    const details = (await c('/s/' + clip.id, 'GET', undefined, bot)).raw.toString()
    const url = '/m/' + clip.id + '/clip.mp4'
    assert.ok(details.includes('property="og:video" content="' + s.origin + url + '"'))
    assert.ok(details.includes('property="og:video:type" content="video/mp4"'))
    assert.ok(
      details.includes('property="og:image" content="' + s.origin + '/m/' + clip.id + '/preview.jpg"'),
    )
    const head = await c(url, 'HEAD', undefined, bot)
    assert.equal(head.headers.get('content-type'), 'video/mp4')
    assert.equal(+head.headers.get('content-length'), clip.bytes)
    const part = await c(url, 'GET', undefined, { ...bot, range: 'bytes=0-63' }, 206)
    assert.equal(part.headers.get('content-range'), 'bytes 0-63/' + clip.bytes)
    assert.equal(part.raw.length, 64)
    const end = await c(url, 'GET', undefined, { range: 'bytes=-128' }, 206)
    assert.equal(end.raw.length, 128)
    const raw = (await c(url)).raw
    assert.ok(raw.indexOf('moov') > 0 && raw.indexOf('moov') < raw.indexOf('mdat'))
    assert.ok(!raw.includes('DO NOT LEAK'))
    const path = join(s.dir, 'out.mp4')
    writeFileSync(path, raw)
    const probe = JSON.parse(
      execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'json', path]),
    )
    assert.deepEqual(
      probe.streams.map(x => x.codec_name),
      tracks ? ['h264', 'aac'] : ['h264'],
    )
    await a('/api/uploads/' + clip.id, 'DELETE', undefined, {}, 204)
    await c(url, 'GET', undefined, {}, 404)
  }
  await a('/api/library', 'DELETE')
  await c('/s/' + share.id, 'GET', undefined, bot, 404)
  await c('/m/' + share.id + '/shot.png', 'GET', undefined, bot, 404)
  assert.deepEqual(readdirSync(join(s.dir, 'media')), [])
  assert.deepEqual(readdirSync(join(s.dir, 'work')), [])
})
test('outside localhost, metadata uses canonical HTTPS and key-gated sessions use secure cookies', async t => {
  const pub = 'https://clips.example.org'
  const s = await server({ STILLCUT_ORIGIN: pub, STILLCUT_UPLOAD_KEY: 'only-for-test' }, false)
  t.after(() => s.close())
  function call(method, path, body, cookie) {
    return new Promise((ok, no) => {
      const req = request(
        s.origin + path,
        {
          method,
          headers: {
            host: 'clips.example.org',
            'x-stillcut': 1,
            'content-type': 'application/json',
            ...(cookie ? { cookie } : {}),
          },
        },
        res => {
          const parts = []
          res.on('data', p => parts.push(p))
          res.on('end', () =>
            ok({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString() }),
          )
        },
      )
      req.on('error', no)
      req.end(body)
    })
  }
  assert.equal((await call('POST', '/api/library', '{}')).status, 401)
  const init = await call('POST', '/api/library', '{"accessKey":"only-for-test"}')
  assert.equal(init.status, 200)
  const cookie = init.headers['set-cookie'][0]
  assert.match(cookie, /^__Host-stillcut=.*Secure$/)
  const upload = await call(
    'POST',
    '/api/uploads?kind=video',
    readFileSync(fixture(s.dir)),
    cookie.split(';')[0],
  )
  assert.equal(upload.status, 201)
  const clip = JSON.parse(upload.text)
  const page = await call('GET', '/s/' + clip.id)
  assert.ok(
    page.text.includes('property="og:video:secure_url" content="' + pub + '/m/' + clip.id + '/clip.mp4"'),
  )
  assert.ok(!page.text.includes('127.0.0.1'))
})

test('public chapters and captions are opt-in, revision-bound and counted in library usage', async t => {
  const s = await server({}, false)
  t.after(() => s.close())
  const owner = session(s.origin),
    viewer = session(s.origin)
  await owner('/api/library', 'POST', {})
  await viewer('/api/library', 'POST', {})
  const video = readFileSync(fixture(s.dir))
  const item = (await owner('/api/uploads?kind=video', 'POST', video, {}, 201)).json()
  const used = async () => (await owner('/api/library', 'POST', {})).json().used
  const baseline = await used()
  const url = '/api/public/' + item.id + '/guide',
    settings = '/api/uploads/' + item.id
  const guide = {
    chapters: [
      { time: 0, title: 'Start' },
      { time: 1, title: 'Second part' },
    ],
    cues: [{ start: 0.25, end: 0.95, text: 'A & B <strong>text</strong>' }],
  }
  await viewer(url, 'GET', undefined, {}, 404)
  await viewer(settings, 'PATCH', { guide }, {}, 404)
  for (const values of [
    { chapters: [{ time: 3, title: 'Outside' }] },
    { chapters: [...guide.chapters].reverse() },
    { chapters: [...guide.chapters, guide.chapters[1]] },
    { cues: [...guide.cues, ...guide.cues] },
    { cues: [{ start: 0, end: 0, text: 'Empty' }] },
    { cues: [{ start: 0, end: 1, text: 't'.repeat(513) }] },
    { cues: [{ start: 0, end: 3, text: 'Beyond' }] },
  ])
    await owner(settings, 'PATCH', { guide: { ...guide, ...values } }, {}, 400)
  const { guideRevision: revision } = (await owner(settings, 'PATCH', { guide, feedback: true })).json()
  assert.match(revision, /^[a-zA-Z0-9_-]{16}$/)
  assert.deepEqual((await viewer(url)).json(), { ...guide, revision })
  assert((await used()) > baseline)
  await owner(settings, 'PATCH', { guide, feedback: false }, {}, 409)
  assert.equal(
    (await viewer('/api/public/' + item.id)).json().feedback,
    true,
    'rolls back other link settings on conflict',
  )
  const changed = (await owner(settings, 'PATCH', { guide: { ...guide, revision, cues: [] } })).json()
  assert.notEqual(changed.guideRevision, revision)
  assert.deepEqual((await viewer(url)).json().cues, [])
  const removed = (
    await owner(settings, 'PATCH', { guide: { revision: changed.guideRevision, cues: [], chapters: [] } })
  ).json()
  assert.equal(removed.guideRevision, undefined)
  await viewer(url, 'GET', undefined, {}, 404)
  assert.equal(await used(), baseline)
  await owner(settings, 'PATCH', { guide })
  await owner(settings, 'DELETE', undefined, {}, 204)
  await viewer(url, 'GET', undefined, {}, 404)
})
