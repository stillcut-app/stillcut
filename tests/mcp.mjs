// Real child process, disposable private library and synthetic media only.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { validate } from '../web/src/cloud/validate.ts'
import { createProject, duration } from '../web/src/engine/model.ts'
import { makeCut } from '../web/src/studio/clip-ops.ts'
import { changeClip, split } from '../web/src/studio/edit.ts'
import { fixture, server } from './instance.mjs'

const script = fileURLToPath(new URL('../tools/mcp/server.mjs', import.meta.url))
const modern = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
}
const fake = {
  STILLCUT_MCP_KEY: 'sc_' + '1'.repeat(43),
  STILLCUT_MCP_PROJECTS: 'A'.repeat(22),
  STILLCUT_MCP_ORIGIN: 'http://127.0.0.1:8080',
  STILLCUT_MCP_WRITE: '0',
}
const secret = 'PRIVATE_FIXTURE_ONLY'
const near = (a, b) => assert(Math.abs(a - b) < 1e-6, 'The edit must match Studio timing.')

function open(env) {
  const child = spawn(process.execPath, [script], { env: { ...process.env, ...env }, stdio: 'pipe' })
  const exit = once(child, 'exit')
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let errors = '',
    output = '',
    counter = 0
  child.stderr.on('data', value => {
    errors += value
  })
  async function read() {
    const timer = setTimeout(() => child.kill('SIGKILL'), 15000)
    try {
      const { value, done } = await lines.next()
      assert(!done, 'Expected one MCP reply.')
      output += value
      return JSON.parse(value)
    } finally {
      clearTimeout(timer)
    }
  }
  function write(message) {
    child.stdin.write(
      (typeof message === 'string' ? message : JSON.stringify({ jsonrpc: '2.0', ...message })) + '\n',
    )
  }
  async function rpc(method, params = {}) {
    const id = ++counter
    write({ id, method, params })
    const reply = await read()
    assert.equal(reply.jsonrpc, '2.0')
    assert.equal(reply.id, id)
    return reply
  }
  async function initialize() {
    const { result } = await rpc('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'stillcut-test', version: '1' },
    })
    assert.equal(result.protocolVersion, '2025-11-25')
    assert.deepEqual(result.serverInfo, {
      name: 'stillcut',
      version: JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version,
    })
    assert.deepEqual(result.capabilities, { tools: {} })
    write({ method: 'notifications/initialized' })
    return (await rpc('tools/list')).result.tools
  }
  async function call(name, args, fails = false, meta) {
    const { result } = await rpc('tools/call', { name: 'stillcut_' + name, arguments: args, _meta: meta })
    assert(result, 'Expected a tool result.')
    assert.equal(result.isError, fails, 'Unexpected tool success or failure for ' + name)
    if (meta) assert.equal(result.resultType, 'complete')
    if (fails) return result.content[0].text
    assert.deepEqual(result.structuredContent, JSON.parse(result.content[0].text))
    return result.structuredContent
  }
  async function close() {
    child.stdin.end()
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
    try {
      const [code] = await exit
      assert.equal(code, 0)
      assert.equal(errors, '')
      assert(!output.includes(env.STILLCUT_MCP_KEY))
      assert(!output.includes(secret))
      assert(!output.includes('data:image/'))
    } finally {
      clearTimeout(timer)
    }
  }
  return { write, read, rpc, initialize, call, close, output: () => output }
}

test('operator profile is explicit and fail-closed', () => {
  for (const invalid of [
    { STILLCUT_MCP_PROJECTS: '*' },
    { STILLCUT_MCP_PROJECTS: '' },
    { STILLCUT_MCP_WRITE: 'yes' },
    { STILLCUT_MCP_KEY: '' },
    { STILLCUT_MCP_ORIGIN: 'http://remote.invalid' },
    { STILLCUT_MCP_ORIGIN: 'https://user:pass@remote.invalid' },
    { STILLCUT_MCP_ORIGIN: 'https://remote.invalid/project' },
  ]) {
    const p = spawnSync(process.execPath, [script], {
      env: { ...process.env, ...fake, ...invalid },
      encoding: 'utf8',
      timeout: 5000,
    })
    assert.equal(p.status, 1)
    assert.equal(p.stdout, '')
    assert(!p.stderr.includes(fake.STILLCUT_MCP_KEY) && !p.stderr.includes('user:pass'))
  }
})

test('stdio framing, 2026 discovery, cancellation, no redirects and sanitized failures', async () => {
  const paths = []
  const http = createServer((req, res) => {
    paths.push(req.url)
    res.writeHead(307, { location: '/trap' })
    res.end(secret)
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  const client = open({ ...fake, STILLCUT_MCP_ORIGIN: 'http://127.0.0.1:' + http.address().port })
  try {
    client.write('malformed')
    assert.equal((await client.read()).error.code, -32700)
    client.write('x'.repeat(65537))
    assert.equal((await client.read()).error.code, -32600)
    assert.equal((await client.rpc('server/discover')).error.code, -32602)
    const wrong = await client.rpc('server/discover', {
      _meta: { ...modern, 'io.modelcontextprotocol/protocolVersion': '2099-01-01' },
    })
    assert.equal(wrong.error.code, -32022)
    const discover = (await client.rpc('server/discover', { _meta: modern })).result
    assert.equal(discover.resultType, 'complete')
    assert(discover.supportedVersions.includes('2026-07-28'))
    assert.equal((await client.rpc('tools/list', { _meta: modern })).result.tools.length, 3)
    await client.call('list_projects', {}, true, modern)
    assert.deepEqual(paths, ['/api/projects/' + fake.STILLCUT_MCP_PROJECTS])
    client.write({
      id: 'cancel-me',
      method: 'tools/call',
      params: { _meta: modern, name: 'stillcut_list_projects' },
    })
    client.write({ method: 'notifications/cancelled', params: { requestId: 'cancel-me' } })
    assert.equal((await client.rpc('ping', { _meta: modern })).result.resultType, 'complete')
    assert(!client.output().includes('cancel-me'))
  } finally {
    try {
      await client.close()
    } finally {
      http.close()
      http.closeAllConnections()
    }
  }
})

function library(service) {
  let cookie
  return async (path, method = 'GET', payload, expected = 200) => {
    const body = payload && !Buffer.isBuffer(payload) ? JSON.stringify(payload) : payload
    const res = await fetch(service.origin + '/api' + path, {
      method,
      body,
      headers: {
        'x-stillcut': '1',
        ...(cookie && { cookie }),
        ...(typeof body === 'string' && { 'content-type': 'application/json' }),
      },
    })
    assert.equal(res.status, expected)
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
    if (res.status === 204) return
    if (path.endsWith('/source')) return Buffer.from(await res.arrayBuffer())
    return res.json()
  }
}

test('MCP edits a real private revision, preserves source, redactions and audio, and can undo once', async t => {
  const s = await server({}, false)
  t.after(s.close)
  const owner = library(s)
  await owner('/library', 'POST', { device: 'Disposable MCP test' })
  const apiKey = await owner('/keys', 'POST', { scope: 'projects', label: 'MCP test', days: 1 }, 201)
  const source = readFileSync(fixture(s.dir, 'mp4', 2, 3.2))
  const video = await owner('/projects?kind=video', 'POST', source, 201)
  const image = readFileSync('web/public/summit.webp')
  const still = await owner('/projects?kind=image', 'POST', image, 201)
  const other = await owner('/projects?kind=image', 'POST', image, 201)
  const target = '/projects/' + video.id
  const doc = createProject(video)
  const base = doc.clips[0]
  doc.clips = [
    { ...base, id: secret, start: 1.2, end: 2.2, speed: 2, volume: 0.6 },
    { ...base, id: 'early', start: 0.1, end: 1.1, speed: 0.5, volume: 1.4 },
  ]
  doc.crop = { x: 0.05, y: 0.05, width: 0.9, height: 0.9 }
  doc.annotations.push({
    id: secret,
    type: 'redact',
    color: '#000000',
    size: 2,
    x: 0.21,
    y: 0.3,
    x2: 0.48,
    y2: 0.75,
  })
  doc.zooms.push({ id: secret, scale: 2, start: 0.55, end: 0.75, ease: 0.05, x: 0.41, y: 0.7 })
  doc.captions.push({
    id: secret,
    size: 32,
    text: secret,
    start: 0.2,
    end: 1.75,
    x: 0.5,
    y: 0.9,
    color: '#fff',
    background: 'transparent',
  })
  doc.pointer = {
    enabled: true,
    x: 0.1,
    y: 0.1,
    style: 'light',
    color: '#fff',
    size: 95,
    halo: false,
    follow: false,
    pulse: true,
    smooth: 50,
    path: [{ time: 0.2 }, { time: 0.9, x: 0.1, y: 0.1 }],
  }
  doc.frameTitle = secret
  const snapshot = {
    version: 1,
    mode: 'motion',
    cursor: 1.4,
    doc,
    star: true,
    thumb: 'data:image/jpeg;base64,QUJD',
    points: [{ x: 0.5, y: 0.2, time: 0.3 }],
    transcript: [{ start: 0.1, end: 1.5, text: secret }],
    tags: [secret],
    importDetails: { provider: 'cap', fileName: secret, description: secret },
  }
  validate(snapshot)
  const initial = await owner(target, 'PATCH', { revision: video.revision, title: secret, snapshot })
  const projectId = video.id
  const env = {
    STILLCUT_MCP_ORIGIN: s.origin,
    STILLCUT_MCP_KEY: apiKey.token,
    STILLCUT_MCP_PROJECTS: [video.id, still.id].join(','),
  }
  const args = { projectId, expectedRevision: initial.revision }
  const changes = [
    { op: 'look', name: 'summit' },
    { op: 'canvas', aspect: '16:9', padding: 12 },
    { op: 'trim', start: 0.15, end: 2.2 },
    { op: 'split', at: 1.05 },
    { op: 'speed', clip: 2, rate: 1 },
    { op: 'mute', clip: 3 },
    { op: 'motionBlur', percent: 28 },
    { op: 'captionStyle', effect: 'rise', size: 42 },
    { op: 'zoom', start: 1, end: 1.5, x: 0.4, y: 0.5, scale: 1.9 },
    { op: 'redact', x: 0.22, y: 0.18, width: 0.12, height: 0.2 },
    { op: 'crop', x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
  ]
  const preview = { ...args, edits: changes }
  const reader = open({ ...env, STILLCUT_MCP_WRITE: undefined })
  try {
    assert.equal((await reader.initialize()).length, 3)
    const listing = await reader.call('list_projects', {})
    assert.deepEqual(
      listing.projects.map(p => p.projectId),
      [video.id, still.id],
    )
    assert(!listing.writeEnabled)
    const info = await reader.call('inspect_project', { projectId })
    assert.equal(info.solidMasks, 1)
    near(info.seconds, duration(doc))
    assert.equal(info.revision, initial.revision)
    await reader.call('inspect_project', { projectId: other.id }, true)
    assert(!reader.output().includes(other.id))
    const plan = await reader.call('preview_edit', preview)
    assert.equal(plan.previewToken, undefined)
    near(plan.after.seconds, 1.7)
    assert.equal(plan.after.solidMasks, 2)
    for (const name of ['apply_edit', 'undo_edit', 'share', 'delete', 'upload', 'read_source']) {
      assert.equal(
        (await reader.rpc('tools/call', { name: 'stillcut_' + name, arguments: args })).error.code,
        -32602,
      )
    }
    assert.deepEqual(await owner(target), initial)
  } finally {
    await reader.close()
  }

  const writer = open({ ...env, STILLCUT_MCP_WRITE: '1' })
  try {
    const tools = await writer.initialize()
    assert.equal(tools.length, 5)
    assert(tools.slice(3).every(t => !t.annotations.readOnlyHint && t.annotations.destructiveHint))
    for (const edit of [
      { op: 'look', name: 'mist' }, // Never reveal hidden frame text.
      { op: 'browser', brand: 'chrome' },
      { op: 'browser', brand: 'https://example.test/invalid' },
      { op: 'look', name: 'paper', image: '/tmp/' + secret },
      { op: 'crop', x: 0, y: 0, width: 1, height: 1 },
      { op: 'zoom', start: 0.65, end: 1.1, x: 0.4, y: 0.5, scale: 2 },
      { op: 'trim', start: 2, end: 4 },
      { op: 'speed', clip: 5, rate: 0.5 },
      { op: 'split', at: 0.45 },
      { op: 'set', path: 'doc.annotations', value: [] },
    ])
      await writer.call('preview_edit', { ...args, edits: [edit] }, true)
    await writer.call('preview_edit', { ...preview, projectId: '../' + secret }, true)
    await writer.call('preview_edit', { ...preview, expectedRevision: 1 }, true)
    await writer.call('preview_edit', { ...preview, key: fake.STILLCUT_MCP_KEY }, true)
    const { previewToken } = await writer.call('preview_edit', preview)
    const commit = { ...args, previewToken, confirm: true }
    await writer.call('apply_edit', { ...commit, confirm: false }, true)
    await writer.call('apply_edit', { ...commit, expectedRevision: 1, projectId: still.id }, true)
    assert.deepEqual(await owner(target), initial)
    const saved = await writer.call('apply_edit', commit)
    assert.equal(saved.revision, initial.revision + 1)
    assert.equal(saved.solidMasks, 2)
    assert(saved.undoToken)
    await writer.call('apply_edit', commit, true)
    const updated = await owner(target)
    assert.equal(updated.title, secret)
    const result = validate(updated.snapshot)
    assert.equal(result.thumb, '')
    for (const field of ['transcript', 'tags', 'points', 'importDetails', 'star'])
      assert.deepEqual(result[field], snapshot[field])
    const d = result.doc
    assert.deepEqual(d.annotations[0], doc.annotations[0])
    assert.equal(d.annotations[1].type, 'redact')
    assert.deepEqual(d.pointer, doc.pointer)
    assert.equal(d.background.image, '/summit.webp')
    assert.equal(d.padding, 12)
    assert.equal(d.motionBlur, 28)
    assert.equal(d.captions[0].text, secret)
    assert.equal(d.captions[0].effect, 'rise')
    assert.equal(d.zooms.length, 2)
    assert.equal(d.clips.length, 3)
    assert(d.clips[2].muted && !d.clips[1].muted)
    const expected = makeCut(doc, [{ start: 0.15, end: 2.2 }])
    expected.clips = split(expected, 1.05).clips
    Object.assign(expected, changeClip(expected, expected.clips[1].id, { speed: 1 }))
    near(duration(d), duration(expected))
    for (const track of ['captions', 'zooms', 'clips']) {
      for (const [i, s] of expected[track].entries()) {
        near(d[track][i].start, s.start)
        near(d[track][i].end, s.end)
        if (track === 'clips') near(d[track][i].volume, s.volume)
      }
    }
    near(result.cursor, 0.9)
    assert.deepEqual(await owner(target + '/source'), source)
    const undo = { projectId, expectedRevision: saved.revision, undoToken: saved.undoToken, confirm: true }
    const undone = await writer.call('undo_edit', undo)
    assert.equal(undone.revision, saved.revision + 1)
    assert.deepEqual((await owner(target)).snapshot, initial.snapshot)
    await writer.call('undo_edit', undo, true)
    const pending = await writer.call('preview_edit', { ...preview, expectedRevision: undone.revision })
    const changed = await owner(target, 'PATCH', { title: 'Saved by Studio', revision: undone.revision })
    await writer.call(
      'apply_edit',
      { ...commit, expectedRevision: undone.revision, previewToken: pending.previewToken },
      true,
    )
    assert.deepEqual(await owner(target), changed)

    const imageArgs = { projectId: still.id, expectedRevision: still.revision }
    await writer.call('preview_edit', { ...imageArgs, edits: [{ op: 'split', at: 2 }] }, true)
    const imagePlan = await writer.call('preview_edit', {
      ...imageArgs,
      edits: [{ op: 'look', name: 'paper' }],
    })
    await writer.call('apply_edit', { ...imageArgs, confirm: true, previewToken: imagePlan.previewToken })
    const editedStill = validate((await owner('/projects/' + still.id)).snapshot)
    assert.equal(editedStill.doc.background.color, '#f3f2ee')
    assert.equal(editedStill.doc.clips[0].end, 5)
    await writer.call(
      'preview_edit',
      { projectId: still.id, expectedRevision: still.revision + 1, edits: [{ op: 'look', name: 'paper' }] },
      true,
    )
    assert.deepEqual(await owner('/projects/' + still.id + '/source'), image)
    assert.deepEqual(await owner('/uploads'), [])
    const privateText = structuredClone(snapshot)
    privateText.doc.watermark = fake.STILLCUT_MCP_KEY
    const blocked = await owner(target, 'PATCH', { revision: changed.revision, snapshot: privateText })
    await writer.call('preview_edit', { ...preview, expectedRevision: blocked.revision }, true)
    assert(!writer.output().includes(fake.STILLCUT_MCP_KEY))
    const malformed = structuredClone(snapshot)
    delete malformed.doc.annotations[0].x2
    await owner(target, 'PATCH', { revision: blocked.revision, snapshot: malformed })
    await writer.call('inspect_project', { projectId }, true)
    await owner('/keys/' + apiKey.id, 'DELETE', undefined, 204)
    await writer.call('list_projects', {}, true)
  } finally {
    await writer.close()
  }
})
