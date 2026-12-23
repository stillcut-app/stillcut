import test from 'node:test'
import assert from 'node:assert/strict'
import { server, fixture } from './instance.mjs'
import { bucket } from './bucket.mjs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

async function api(s) {
  let cookie
  async function send(path, value, status = 200) {
    const res = await fetch(s.origin + '/api/' + path, {
      method: 'POST',
      headers: {
        'x-stillcut': '1',
        ...(cookie ? { cookie } : {}),
        ...(!Buffer.isBuffer(value) ? { 'Content-Type': 'application/json' } : {}),
      },
      body: Buffer.isBuffer(value) ? value : JSON.stringify(value),
    })
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
    const reply = await res.text()
    assert.equal(res.status, status, path + ' ' + reply.slice(0, 240))
    return JSON.parse(reply)
  }
  await send('library', { device: 'Provider test' })
  return send
}
test('Ollama receives only indexed lines and a request. Malformed timings are refused before processing.', async t => {
  const provider = createServer()
  const calls = []
  provider.on('request', async (req, res) => {
    const parts = []
    for await (const v of req) parts.push(v)
    calls.push({ path: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(parts)) })
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify({
        message: {
          content: JSON.stringify({
            highlights: [
              { first: 0, last: 20, title: 'Out of bounds', reason: 'invalid' },
              { first: 0, last: 1, title: 'Introduction', reason: 'Useful context' },
              { first: 1, last: 1, title: 'Overlap', reason: 'invalid' },
              { first: 2, last: 2, title: 'End', reason: 'Follow up' },
            ],
          }),
        },
      }),
    )
  })
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  t.after(() => provider.close())
  const s = await server(
    {
      STILLCUT_EDIT_PROVIDER: 'ollama',
      STILLCUT_OLLAMA_ORIGIN: 'http://127.0.0.1:' + provider.address().port,
      STILLCUT_EDIT_MODEL: 'local-test',
    },
    false,
  )
  t.after(s.close)
  const send = await api(s)
  const cues = [
    { start: 0.32, end: 0.94, text: 'One' },
    { start: 1, end: 3, text: 'Two' },
    { start: 4, end: 5, text: 'Three' },
  ]
  await send('assist/plan', { cues: [cues[0], cues[0]] }, 400)
  await send('assist/plan', { cues, instruction: 'a'.repeat(901) }, 400)
  assert.equal(calls.length, 0)
  const result = await send('assist/plan', { cues, instruction: 'Keep the intro.' })
  assert.deepEqual(result, [
    { start: 0.32, end: 3, title: 'Introduction', reason: 'Useful context' },
    { start: 4, end: 5, title: 'End', reason: 'Follow up' },
  ])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, '/api/chat')
  assert.equal(calls[0].headers.authorization, undefined)
  assert.equal(calls[0].headers.cookie, undefined)
  assert.equal(calls[0].body.model, 'local-test')
  assert.deepEqual(JSON.parse(calls[0].body.messages[1].content), {
    request: 'Keep the intro.',
    lines: [
      [0, 'One'],
      [1, 'Two'],
      [2, 'Three'],
    ],
  })
})
test(
  'Local transcription only exposes a temporary mono WAV to the configured tool, including for bucket-backed projects',
  { skip: process.platform === 'win32' },
  async t => {
    const root = mkdtempSync(join(tmpdir(), 'stillcut-provider-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const cli = join(root, 'local speech tool'),
      model = join(root, 'model')
    writeFileSync(model, 'fake model')
    writeFileSync(
      cli,
      `#!/usr/bin/env node
const fs=require('node:fs')
const args=process.argv.slice(2)
const get=k=>args[args.indexOf(k)+1]
if(process.env.STILLCUT_S3_SECRET_ACCESS_KEY||process.env.STILLCUT_OPENAI_API_KEY)process.exit(2)
const audio=fs.readFileSync(get('-f'))
if(audio.toString('ascii',0,4)!=='RIFF'||audio.readUInt16LE(22)!==1||audio.readUInt32LE(24)!==16000)process.exit(3)
fs.writeFileSync(get('-of')+'.json',JSON.stringify({transcription:[{offsets:{from:20,to:790},text:'  The first line.'},{offsets:{from:790,to:2600},text:'Another line.'}]}))
`,
      { mode: 0o700 },
    )
    const store = await bucket()
    t.after(() => store.close())
    const s = await server(
      {
        ...store.config,
        STILLCUT_TRANSCRIBE: 'whisper',
        STILLCUT_WHISPER_BIN: cli,
        STILLCUT_WHISPER_MODEL: model,
      },
      false,
    )
    t.after(s.close)
    const send = await api(s)
    const other = await api(s)
    const upload = n => send('projects?kind=video', readFileSync(fixture(s.dir, 'mp4', n)), 201)
    const item = await upload(2)
    const path = 'projects/' + item.id + '/transcript'
    await other(path, {}, 404)
    const result = await send(path, {})
    assert.equal(result.length, 2)
    assert.deepEqual(result[0], { start: 0.02, end: 0.79, text: 'The first line.' })
    assert(result[1].end > 1.5 && result[1].end < 1.8)
    await send('projects/' + (await upload(0)).id + '/transcript', {}, 422)
    assert.deepEqual(store.unexpected, [])
  },
)
const real = process.env.STILLCUT_TEST_SPEECH
test('Real whisper.cpp CPU pass through the private recording API', { skip: !real }, async t => {
  const s = await server(
    {
      STILLCUT_TRANSCRIBE: 'whisper',
      STILLCUT_WHISPER_BIN: join(real, 'build/bin/whisper-cli'),
      STILLCUT_WHISPER_MODEL: join(real, 'ggml-tiny.en.bin'),
    },
    false,
  )
  t.after(s.close)
  const file = join(s.dir, 'voice.mp4')
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=blue:size=352x192:rate=25',
    '-i',
    join(real, 'source/samples/jfk.wav'),
    '-c:v',
    'libx264',
    '-threads',
    '2',
    '-c:a',
    'aac',
    '-shortest',
    file,
  ])
  const send = await api(s)
  const m = await send('projects?kind=video', readFileSync(file), 201)
  const lines = await send('projects/' + m.id + '/transcript', {})
  assert.match(lines.map(x => x.text).join(' '), /country/i)
  assert(lines.length > 1 && lines[0].start >= 0 && lines.at(-1).end <= m.duration + 0.01)
})
