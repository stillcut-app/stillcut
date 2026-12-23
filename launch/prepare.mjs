// Complete frame extraction separately if the browser run already finished.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { plates, work, loadImage, surface, rect, middle, paint, fill, ink } from './stage.mjs'
const states = JSON.parse(readFileSync(join(work, 'plates.json')))
const file = name => join(plates, name + '.png')
const playback = join(work, 'playback.mp4')

// Assert the story as well as the codec. A change to the editor’s initial
// zoom span or selected range must not silently put the click off camera.
const range = states.cut.boxes
const interval = states.zoom.boxes
assert(
  Math.abs(range.fill.w * 2 - range.rail.w) < 1,
  'The range should keep four of the original eight seconds',
)
assert(
  Math.abs(range.fill.x - range.rail.x - 0.25 * range.rail.w) < 1,
  'The kept interval should start at two seconds',
)
const zoomIn = (4 * (interval.zoom.x - interval.motion.x)) / interval.motion.w
const zoomOut = zoomIn + (4 * interval.zoom.w) / interval.motion.w
assert(zoomIn + 0.36 < 1.2 && zoomOut - 0.36 > 1.2, 'The zoom should be fully open at the recorded click')
const probe = JSON.parse(
  execFileSync('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'v',
    '-show_entries',
    'stream=duration,width,height,r_frame_rate,nb_frames',
    '-of',
    'json',
    playback,
  ]),
).streams[0]
console.log('Public clip', probe)
assert(
  Math.abs(probe.width / probe.height - states.viewer.boxes.media.w / states.viewer.boxes.media.h) < 0.004,
  'Published aspect ratio differs from the Stillcut player',
)
assert.equal(probe.height, 1080)
assert.equal(probe.r_frame_rate, '60/1')
assert.equal(Number(probe.nb_frames), 240)
assert(Math.abs(Number(probe.duration) - 4) < 0.01)
const frameDir = join(work, 'playback')
mkdirSync(frameDir, { recursive: true })
execFileSync('ffmpeg', [
  '-hide_banner',
  '-loglevel',
  'error',
  '-y',
  '-threads',
  '2',
  '-filter_threads',
  '1',
  '-i',
  playback,
  '-an',
  '-vf',
  'scale=out_range=full:out_color_matrix=bt601',
  '-fps_mode',
  'passthrough',
  '-frames:v',
  '240',
  '-q:v',
  '1',
  '-pix_fmt',
  'yuvj444p',
  '-threads',
  '1',
  '-start_number',
  '0',
  join(frameDir, '%03d.jpg'),
])
assert(existsSync(join(frameDir, '239.jpg')))
const keys = Object.keys(states)
const [board, g] = surface(1280, Math.ceil(keys.length / 4) * 205)
fill(g, rect(0, 0, board.width, board.height), '#e5e9f2')
for (const [i, name] of keys.entries()) {
  const img = await loadImage(file(name))
  const s = Math.min(300 / img.width, 164 / img.height)
  const x = 160 + 320 * (i % 4),
    y = 88 + Math.floor(i / 4) * 205
  paint(g, img, middle(x, y, img.width * s, img.height * s))
  ink(name, 15).at(g, x, y + 95)
}
writeFileSync(join(work, 'plates.jpg'), board.toBuffer('image/jpeg', 90))
console.log('Plate contact sheet in launch/.work/plates.jpg')
