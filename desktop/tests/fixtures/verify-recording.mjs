import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// Inspect the sole movie in this run's fresh work directory, before the
// ordinary file round trips. No path or media is accepted from the webview.
export function verifyRecording(work) {
  const files = readdirSync(work).filter(name => /^[a-zA-Z0-9_-]{22}\.mp4$/.test(name))
  assert.equal(files.length, 1, 'Expected exactly one completed native movie')
  const file = join(work, files[0])
  const stat = lstatSync(file)
  assert(stat.isFile() && stat.nlink === 1 && stat.size > 1024 && stat.size <= 16 * 1024 * 1024)
  const limits = { timeout: 10000, maxBuffer: 4 << 20 }
  const probe = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration:stream=index,codec_name,codec_type,width,height,time_base:packet=stream_index,dts,pts',
      '-of',
      'json',
      file,
    ],
    limits,
  )
  const { streams, format, packets } = JSON.parse(probe.toString())
  const video = streams.filter(stream => stream.codec_type === 'video')
  assert.equal(video.length, 1, 'Expected one native video track')
  assert.equal(video[0].codec_name, 'h264')
  assert(!streams.some(stream => stream.codec_type === 'audio'), 'Unexpected audio track')
  const { width, height } = video[0]
  assert.deepEqual([width, height], [720, 480], 'Native panel scaled to 480p')
  const duration = Number(format.duration)
  assert(duration >= 1.5 && duration <= 10, 'Unexpected recording duration ' + duration)
  const samples = packets.filter(packet => packet.stream_index === video[0].index)
  let lastDts = -Infinity
  for (const { dts } of samples) {
    assert(Number.isSafeInteger(dts) && dts > lastDts, 'Non-increasing source DTS ' + lastDts + ' → ' + dts)
    lastDts = dts
  }
  const times = samples.map(sample => sample.pts)
  assert(times.every(Number.isSafeInteger) && new Set(times).size === samples.length, 'Invalid source PTS')
  const timeBase = video[0].time_base
  assert.match(timeBase, /^[1-9]\d*\/[1-9]\d*$/)

  // Decode the entire take, preserving native variable-rate frames. Duplicated
  // stills, an empty MP4 and a frozen or missing final section must all fail.
  const pixels = execFileSync(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-xerror',
      '-threads',
      '1',
      '-filter_threads',
      '1',
      '-i',
      file,
      '-an',
      '-vf',
      'scale=48:32:flags=area',
      '-fps_mode',
      'passthrough',
      // The rawvideo encoder defaults to 1/average fps. That rounds two
      // nearby but distinct variable-rate timestamps to the same tick.
      '-enc_time_base',
      timeBase,
      '-pix_fmt',
      'rgb24',
      '-threads',
      '1',
      '-f',
      'rawvideo',
      '-',
    ],
    limits,
  )
  const stride = 48 * 32 * 3
  const frames = pixels.length / stride
  assert(Number.isInteger(frames) && frames >= 10, 'Too few decoded frames: ' + frames)
  assert.equal(frames, samples.length, 'Decode every recorded video sample exactly once')
  const fields = []
  const positions = new Set()
  for (let offset = 0; offset < pixels.length; offset += stride) {
    const row = offset + 16 * 48 * 3
    const [r, g, b] = pixels.subarray(row + 24 * 3, row + 25 * 3)
    if (r > 175 && g < 150 && b < 100) fields.push('orange')
    if (r < 110 && g > 155 && b > 90) fields.push('teal')
    if (r < 120 && g < 150 && b > 165) fields.push('blue')
    for (let x = 0; x < 22; x++) {
      const start = row + x * 3
      if (pixels[start] > 210 && pixels[start + 1] > 210 && pixels[start + 2] > 210) {
        positions.add(x)
        break
      }
    }
  }
  assert.deepEqual(
    fields.filter((field, i) => field !== fields[i - 1]),
    ['orange', 'teal', 'blue'],
    'Missing or out-of-order panel colors',
  )
  assert(positions.size >= 5, 'Insufficient movement in the recording: ' + positions.size)
  return { width, height, duration, frames, positions: positions.size, timeBase }
}
