import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeFilm } from './film.mjs'
import { score, sound } from './music.mjs'
import { T } from './timing.mjs'
import { surface, rect, encode, fill, ink, work, master, fps } from './stage.mjs'

const [mode = 'proof', ...params] = process.argv.slice(2)
const frames = join(work, 'frames')
const reed = join(work, 'reed.wav')
const alternate = process.env.STILLCUT_SCORE === 'reed'
const selected = alternate ? reed : sound
const destination = {
  proof: join(work, 'proof.mp4'),
  preview: join(work, 'preview.mp4'),
  master,
}
const key = [
  0, 32, 67, 113, 144, 191, 221, 248, 298, 343, 374, 394, 435, 458, 479, 497, 522, 549, 573, 611, 634, 674,
  714, 744, 774, 821, 842, 880, 906, 926, 968, 997, 1039, 1089, 1132, 1159, 1171, 1224, 1267, 1329, 1402,
  1457, 1509, 1560,
]
if (!['proof', 'preview', 'master', 'sheet', 'frame', 'poster'].includes(mode))
  throw Error('Use proof, preview, master, sheet, frame or poster.')
mkdirSync(frames, { recursive: true })
const posterAt =
  mode === 'poster' || (mode === 'master' && params.includes('--poster'))
    ? Number(params.find(v => !v.startsWith('--')) ?? 522)
    : null
if (posterAt !== null && (!Number.isInteger(posterAt) || posterAt < 0 || posterAt >= T.end))
  throw Error('Use a poster frame from 0 to ' + (T.end - 1))
const jpeg = params.includes('--jpeg')
const posterFile = master.replace(/\.mp4$/, jpeg ? '.jpg' : '.webp')
const pending = join(work, 'poster-candidate' + (jpeg ? '.jpg' : '.webp'))
function capturePoster(canvas) {
  if (canvas.width !== 1920 || canvas.height !== 1080)
    throw Error('Use the full-resolution canvas for the poster.')
  writeFileSync(pending, canvas.encodeSync(jpeg ? 'jpeg' : 'webp', 96))
}
function releasePoster() {
  mkdirSync(dirname(posterFile), { recursive: true })
  renameSync(pending, posterFile)
  console.log('Poster frame', posterAt, Math.round(statSync(posterFile).size / 1024) + ' KiB')
}
const frameName = n => join(frames, String(n).padStart(4, '0') + '.png')
async function sheets(only) {
  const list = only || key
  if (!list.length || list.some(n => !Number.isInteger(n) || n < 0 || n >= T.end))
    throw Error('Use integer frame numbers from 0 to ' + (T.end - 1))
  const film = await makeFilm({ shutter: true })
  const cols = 4,
    thumb = 352,
    gutter = 10,
    row = 227
  for (let page = 0; page * 16 < list.length; page++) {
    const items = list.slice(page * 16, (page + 1) * 16)
    const [board, g] = surface(
      cols * (thumb + gutter) + gutter,
      Math.ceil(items.length / cols) * row + gutter,
    )
    fill(g, rect(0, 0, board.width, board.height), '#e2e6ee')
    for (const [i, n] of items.entries()) {
      const frame = await film.draw(n)
      const x = gutter + (i % cols) * (thumb + gutter),
        y = gutter + Math.floor(i / cols) * row
      g.drawImage(frame, x, y, thumb, (thumb * 9) / 16)
      ink(String(n).padStart(4, '0'), 13).at(g, x + thumb / 2, y + 211)
      if (
        only ||
        [0, 113, 191, 298, 343, 458, 522, 611, 674, 774, 880, 997, 1132, 1267, 1457, 1560].includes(n)
      )
        writeFileSync(frameName(n), frame.toBuffer('image/png'))
    }
    const filename = (only ? 'select' : 'board') + '-' + (page + 1) + '.jpg'
    writeFileSync(join(work, filename), board.encodeSync('jpeg', 94))
    console.log('Wrote', filename, items[0], '-', items.at(-1))
  }
}

if (mode === 'poster') {
  const film = await makeFilm({ shutter: true })
  capturePoster(await film.draw(posterAt))
  releasePoster()
} else if (mode === 'frame') {
  await sheets(params.map(Number))
} else if (mode === 'sheet') {
  await sheets()
} else {
  const review = mode === 'proof'
  if (review) await sheets()
  const plan = JSON.parse(readFileSync(join(work, 'plates.json')))
  if (plan.viewer?.w !== 1440) throw Error('Missing 1440 × 900 viewer. Capture the release UI first.')
  const start = review ? 330 : 0
  const end = review ? 690 : T.end
  const publish = mode === 'master'
  const check = publish || params.includes('--verify')
  const filename = publish ? join(work, 'candidate.mp4') : destination[mode]
  if (!existsSync(selected)) score({ chamber: alternate, audition: review })
  const film = await makeFilm({ width: publish ? 1920 : 960, shutter: true })
  await encode({
    canvas: film.canvas,
    async draw(f) {
      const picture = await film.draw(f)
      if (f === posterAt) capturePoster(picture)
    },
    start,
    end,
    music: selected,
    filename,
    preset: publish ? 'fast' : 'veryfast',
    crf: publish ? 15 : 16,
  })
  console.log(
    mode,
    (end - start) / fps + ' s',
    (statSync(filename).size / 1e6).toFixed(2) + ' MB',
    alternate ? 'Reed' : 'Carriage',
  )
  if (!publish) {
    const other = alternate ? sound : reed
    if (!existsSync(other)) score({ chamber: !alternate, audition: review })
    execFileSync('ffmpeg', [
      '-hide_banner',
      '-v',
      'error',
      '-y',
      '-threads',
      '1',
      '-i',
      filename,
      '-ss',
      String(start / fps),
      '-t',
      String((end - start) / fps),
      '-i',
      other,
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-b:a',
      '256k',
      '-movflags',
      '+faststart',
      join(work, mode + '-alternate.mp4'),
    ])
  }
  if (check) {
    const args = [fileURLToPath(new URL('review.mjs', import.meta.url)), mode]
    if (publish) args.push('--candidate')
    execFileSync(process.execPath, args, { stdio: 'inherit' })
  }
  if (publish) {
    mkdirSync(dirname(master), { recursive: true })
    renameSync(filename, master)
    if (posterAt !== null) releasePoster()
    console.log('Verified release/Stillcut-launch.mp4')
  }
}
