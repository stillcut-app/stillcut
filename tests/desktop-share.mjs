// Production editor -> hidden local Tauri window -> real Rust HTTP client ->
// temporary Axum instance -> FFmpeg -> real playback and public metadata.
import { server } from './instance.mjs'
import assert from 'node:assert/strict'
import { copyFileSync, cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
const host = await server()
try {
  const { isolated } = await import('../desktop/tests/isolated.mjs')
  const result = await isolated(
    ({ page }) => {
      cpSync('../web/dist', page, { recursive: true })
      const html = readFileSync(join(page, 'index.html'), 'utf8')
      for (const file of ['guard.js', 'publish-check.js']) copyFileSync(join('tests', file), join(page, file))
      writeFileSync(
        join(page, 'index.html'),
        html
          .replace('<head>', '<head><script src="/guard.js"></script>')
          .replace('</body>', '<script type="module" src="/publish-check.js"></script></body>'),
      )
    },
    160000,
    host.origin,
  )
  assert.equal(result.uploads.length, process.platform === 'darwin' ? 3 : 2)
  for (const [index, url] of result.uploads.entries()) {
    const id = new URL(url).pathname.split('/').pop()
    assert.match(id, /^[a-zA-Z0-9_-]+$/)
    assert.equal(url, host.origin + '/s/' + id, 'Link should point to the public site')
    const recording = index === 2
    const video = index === 0 || recording
    const get = path => fetch(host.origin + path, { headers: { 'user-agent': 'Discordbot/2.0' } })
    const item = await (await get('/api/public/' + id)).json()
    assert.equal(item.video, video)
    if (recording) {
      assert(!result.uploads.slice(0, 2).includes(url))
      assert(item.title.trim())
    } else {
      assert.equal(item.title, 'Dolomites walkthrough')
      assert.equal(item.feedback, video)
      assert.equal(item.expires - item.created, 3600)
    }
    const file = video ? 'clip.mp4' : 'shot.png'
    const path = '/m/' + id + '/' + file
    const html = await (await get('/s/' + id)).text()
    assert(html.includes('property="og:' + (video ? 'video' : 'image') + '"'))
    assert(html.includes(host.origin + path))
    const media = await get(path)
    assert.equal(media.status, 200)
    assert.equal(media.headers.get('content-type'), video ? 'video/mp4' : 'image/png')
    const bytes = Buffer.from(await media.arrayBuffer())
    assert.equal(bytes.length, item.bytes)
    if (video) {
      const first = await fetch(host.origin + path, { headers: { Range: 'bytes=0-127' } })
      assert.equal(first.status, 206)
      assert.equal(first.headers.get('content-range'), 'bytes 0-127/' + bytes.length)
      assert.deepEqual(Buffer.from(await first.arrayBuffer()), bytes.subarray(0, 128))
    }
    const dest = join(host.dir, recording ? 'recording.mp4' : file)
    writeFileSync(dest, bytes)
    const [stream] = JSON.parse(
      execFileSync('ffprobe', [
        '-v',
        'error',
        '-select_streams',
        'v',
        '-of',
        'json',
        '-count_frames',
        '-show_entries',
        'stream=codec_name,nb_read_frames,width,height',
        dest,
      ]),
    ).streams
    assert.equal(stream.codec_name, video ? 'h264' : 'png')
    if (recording) {
      assert(+stream.nb_read_frames >= 3)
      assert.equal(stream.width, 720)
      assert.equal(stream.height, 480)
    } else {
      assert.equal(+stream.nb_read_frames, video ? 120 : 1)
      assert.equal(stream.height, 720)
    }
    console.log(
      'Verified ' +
        stream.codec_name +
        ' at ' +
        stream.width +
        '×' +
        stream.height +
        ', ' +
        stream.nb_read_frames +
        ' frames, ' +
        bytes.length +
        ' bytes.',
    )
  }
} finally {
  await host.close()
}
