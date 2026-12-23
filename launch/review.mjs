// Decode the actual encoded deliverable, including the tail. One FFmpeg
// process emits phone-scale RGBA, stereo meters and a band-limited mono check.
// Retain crops and small review sheets, never an uncompressed movie.
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, openSync, readSync, closeSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { T, script } from './timing.mjs'
import { surface, rect, fill, ink, work, master, fps } from './stage.mjs'

const tier = process.argv[2] || 'master'
assert(['proof', 'preview', 'master'].includes(tier))
const publish = tier === 'master',
  proof = tier === 'proof'
const file = publish
  ? process.argv.includes('--candidate')
    ? join(work, 'candidate.mp4')
    : master
  : join(work, tier + '.mp4')
const report = join(work, 'review-' + tier)
const first = proof ? 330 : 0
const last = proof ? 690 : T.end
const duration = (last - first) / fps
mkdirSync(report, { recursive: true })
const meta = JSON.parse(
  execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]),
)
const video = meta.streams.find(s => s.codec_type === 'video')
const audio = meta.streams.find(s => s.codec_type === 'audio')
const dims = publish ? [1920, 1080] : [960, 540]
assert.equal(meta.streams.length, 2)
assert.deepEqual([video.width, video.height], dims)
assert.equal(video.codec_name, 'h264')
assert.equal(video.pix_fmt, 'yuv420p')
assert.equal(video.field_order, 'progressive')
for (const key of ['color_space', 'color_transfer', 'color_primaries']) assert.equal(video[key], 'bt709', key)
assert.equal(video.color_range, 'tv')
assert.equal(video.avg_frame_rate, '60/1')
assert.equal(video.r_frame_rate, '60/1')
assert.equal(Number(video.nb_frames), last - first)
assert.equal(audio.codec_name, 'aac')
assert.equal(audio.channels, 2)
assert.equal(audio.sample_rate, '48000')
for (const stream of [audio, video]) assert(Math.abs(Number(stream.duration) - duration) < 0.025)
assert(Math.abs(Number(video.start_time) - Number(audio.start_time)) < 1 / fps)
const packets = JSON.parse(
  execFileSync('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_packets',
    '-show_entries',
    'packet=pts_time,flags',
    '-of',
    'json',
    file,
  ]),
).packets
packets.sort((a, b) => Number(a.pts_time) - Number(b.pts_time))
assert.equal(packets.length, last - first)
let keyframe = -fps
for (const [i, p] of packets.entries()) {
  assert(Math.abs(Number(p.pts_time) - i / fps) < 0.00001, 'Frame timestamp mismatch ' + i)
  if (p.flags.includes('K')) keyframe = i
  assert(i - keyframe < fps, 'Long seek interval')
}
for (const t of [duration * 0.52, duration - 0.1]) {
  const sample = execFileSync('ffmpeg', [
    '-hide_banner',
    '-v',
    'error',
    '-threads',
    '1',
    '-filter_threads',
    '1',
    '-ss',
    String(t),
    '-i',
    file,
    '-an',
    '-vf',
    'scale=8:8',
    '-frames:v',
    '1',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    '-',
  ])
  assert.equal(sample.length, 192, 'Missing decoded seek target')
}
const fd = openSync(file, 'r'),
  head = Buffer.alloc(1024 * 1024)
readSync(fd, head)
closeSync(fd)
assert(
  head.indexOf('moov') > 0 && head.indexOf('moov') < head.indexOf('mdat'),
  'MP4 should start without waiting for the end',
)
const width = 320,
  height = 180,
  count = width * height,
  size = count * 4
const plates = new Map()
const requests = new Map()
function strip(name, list, cols = 4) {
  const frames = list.filter(f => f >= first && f < last)
  if (frames.length === 0) return
  const lines = Math.ceil(frames.length / cols)
  const [canvas, c] = surface((width + 7) * cols + 7, (height + 28) * lines + 7)
  fill(c, rect(0, 0, canvas.width, canvas.height), '#e2e6ee')
  const board = { name, c, canvas }
  plates.set(name, board)
  for (const [i, n] of frames.entries()) {
    if (!requests.has(n)) requests.set(n, [])
    requests
      .get(n)
      .push({ board, x: 7 + (width + 7) * (i % cols), y: 7 + (height + 28) * Math.floor(i / cols) })
  }
}
function seq(start, n, step = 1) {
  return Array.from({ length: n }, (_, i) => start + i * step)
}
for (let i = first; i < last; i += 480) strip('pace-' + i, seq(i, 16, 30))
for (const [name, n] of Object.entries({
  mode: T.mode,
  source: 139,
  editor: 273,
  clips: 352,
  selection: 467,
  discard: 506,
  filmstrip: 562,
  zoom: T.add,
  focus: 754,
  looks: 797,
  finish: 935,
  share: T.share,
  link: T.upload,
  playback: T.playback - 8,
  proof: T.secondVisit,
  viewer: 1434,
  signature: T.signature + 12,
}))
  strip(name, seq(n - 8, 16))
strip('lock', [1534, 1544, 1554, 1564, 1574, 1584, 1594, 1604, 1614, 1619])
const [tile, g] = surface(width, height)
const data = g.createImageData(width, height)
let index = first,
  written = 0,
  now = Buffer.allocUnsafe(size),
  old = Buffer.allocUnsafe(size)
const movement = [],
  cropped = [],
  cuts = [],
  dark = []
const filter =
  '[0:v]scale=320:180:flags=bicubic:in_color_matrix=bt709:out_range=full,format=rgba[out];' +
  '[0:a]loudnorm=I=-14.6:LRA=8:TP=-1.65:print_format=json,anullsink'
const child = spawn(
  'ffmpeg',
  [
    '-hide_banner',
    '-y',
    '-threads',
    '2',
    '-nostats',
    '-filter_complex_threads',
    '1',
    '-filter_threads',
    '1',
    '-i',
    file,
    '-filter_complex',
    filter,
    '-map',
    '[out]',
    '-fps_mode',
    'passthrough',
    '-threads',
    '1',
    '-an',
    '-f',
    'rawvideo',
    'pipe:1',
    '-map',
    '0:a:0',
    '-ac',
    '1',
    '-af',
    'highpass=f=135,lowpass=f=6700',
    '-ar',
    '16000',
    join(report, 'phone.wav'),
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
)
const closed = once(child, 'close')
let log = ''
child.stderr.on('data', x => {
  log = (log + x.toString()).slice(-8000)
})
function frame() {
  let total = 0,
    moved = 0,
    light = 0
  for (let i = 0; i < size; i += 4) {
    light += now[i + 1]
    if (index === first) continue
    const delta =
      Math.abs(now[i] - old[i]) + Math.abs(now[i + 1] - old[i + 1]) + Math.abs(now[i + 2] - old[i + 2])
    if (delta >= 21) moved++
    total += delta
  }
  if (light / count < 9) dark.push(index)
  const diff = total / count / 3
  const m = moved / count
  movement.push([index, Number(diff.toFixed(3)), Number(m.toFixed(5))])
  if (diff > 22) cuts.push(index)
  const cells = requests.get(index)
  if (cells?.length) {
    data.data.set(now)
    g.putImageData(data, 0, 0)
    for (const { board, x, y } of cells) {
      board.c.drawImage(tile, x, y)
      ink(String(index).padStart(4, '0'), 13).at(board.c, x + width / 2, y + 193)
    }
  }
  const reuse = old
  old = now
  now = reuse
  index++
}
for await (const chunk of child.stdout) {
  let start = 0
  while (start < chunk.length) {
    const len = Math.min(chunk.length - start, size - written)
    chunk.copy(now, written, start, start + len)
    start += len
    written += len
    if (written === size) {
      frame()
      written = 0
    }
  }
}
const [code] = await closed
assert.equal(code, 0, log.slice(-900))
assert.equal(index, last)
assert.equal(written, 0)
const details = log.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/)
assert(details, 'Missing audio meter')
const { input_i, input_lra, input_tp } = JSON.parse(details[0])
const sound = { LUFS: Number(input_i), LRA: Number(input_lra), dBTP: Number(input_tp) }
for (const [name, { canvas }] of plates)
  writeFileSync(join(report, name + '.jpg'), canvas.encodeSync('jpeg', 94))
let quiet = -1
for (const [f, d, m] of movement) {
  if (m < 0.0005 && d < 0.1 && f < T.rest) {
    if (quiet < 0) quiet = f
  } else if (quiet >= 0) {
    if (f - quiet >= 15) cropped.push({ from: quiet, to: f - 1, frames: f - quiet })
    quiet = -1
  }
}
const text = script.map(([from, to, line]) => ({
  line,
  from,
  to,
  seconds: Number(((to - from) / fps).toFixed(2)),
}))
const summary = {
  tier,
  dimensions: dims,
  first,
  last: last - 1,
  frames: last - first,
  fps,
  duration,
  MB: Number((statSync(file).size / 1e6).toFixed(2)),
  codec: 'H.264 / Rec. 709 / AAC stereo',
  sound,
  quietWindows: cropped,
  blackFrames: dark,
  sharpChanges: cuts,
}
writeFileSync(join(report, 'stats.json'), JSON.stringify({ ...summary, text, movement }, null, 2))
console.log(JSON.stringify(summary, null, 2))
if (publish) {
  const picks = [0, 113, 191, 298, 343, 458, 522, 611, 674, 774, 880, 997, 1132, 1267, 1457, 1560]
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-threads',
    '2',
    '-filter_threads',
    '1',
    '-y',
    '-i',
    file,
    '-vf',
    "select='" +
      picks.map(n => 'eq(n,' + n + ')').join('+') +
      "',scale=in_color_matrix=bt709:out_range=full,format=rgb24",
    '-fps_mode',
    'passthrough',
    '-threads',
    '1',
    '-an',
    '-start_number',
    '1',
    join(report, 'key-%02d.png'),
  ])
  writeFileSync(join(report, 'keys.json'), JSON.stringify(picks))
}
assert.equal(dark.length, 0, 'Unexpected black frames')
assert(sound.dBTP < -1, 'Master peak above delivery ceiling')
if (!proof) assert(sound.LUFS > -16 && sound.LUFS < -13, 'Check the master loudness')
