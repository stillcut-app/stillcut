// Use a synthetic high-cadence source. This measures the encoded streams,
// not the machine's screen refresh rate or a physical capture device.
import { session } from './page.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { statSync, readFileSync } from 'node:fs'

await session(async ({ load, page, click, button, s, waitCanvas, shot }) => {
  const seconds = 2,
    rate = 120
  const src = join(s.dir, 'motion.mp4')
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-v',
    'error',
    '-filter_threads',
    '1',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=960x540:rate=' + rate,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '12',
    '-threads',
    '2',
    '-pix_fmt',
    'yuv420p',
    '-t',
    String(seconds),
    '-movflags',
    '+faststart',
    src,
  ])
  await load('/app', '.quick-launch')
  await page.locator('input[type=file]').first().setInputFiles(src)
  await waitCanvas()
  await page.locator('.tl-filmstrip').first().waitFor()
  await page.getByRole('button', { name: 'Next frame (→)' }).click()
  await page.waitForFunction(
    () =>
      Math.abs(Number(document.querySelector('.tl-head').getAttribute('aria-valuenow')) - 1 / 120) < 0.001,
  )
  await page.getByRole('button', { name: 'Previous frame (←)' }).click()
  await page.waitForFunction(
    () => Number(document.querySelector('.tl-head').getAttribute('aria-valuenow')) === 0,
  )
  console.log('120 fps frame step verified in both directions')
  await shot('filmstrip')
  const metric = {}
  for (const name of ['source', 'compact', 'high']) {
    await click('Export')
    const compression = page.getByLabel('Compression', { exact: true })
    if (name === 'source') assert.equal(await compression.inputValue(), 'source')
    else {
      await compression.selectOption(name)
      await page.waitForFunction(() =>
        document.querySelector('.export-settings p.sub')?.textContent?.includes('Target'),
      )
      await page.waitForFunction(() =>
        Array.from(document.querySelectorAll('dialog select option')).some(el =>
          el.textContent.includes('120 fps'),
        ),
      )
      await shot('compression-' + name)
    }
    const save = button('Export MP4')
    const pending = page.waitForEvent('download', { timeout: 60000 })
    const t = performance.now()
    await save.click()
    const out = join(s.dir, name + '.mp4')
    await (await pending).saveAs(out)
    const duration = Math.round(performance.now() - t)
    const file = statSync(out)
    const [video] = JSON.parse(
      execFileSync('ffprobe', [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-count_frames',
        '-threads',
        '2',
        '-show_entries',
        'stream=codec_name,avg_frame_rate,duration,nb_read_frames',
        '-of',
        'json',
        out,
      ]),
    ).streams
    metric[name] = {
      bytes: file.size,
      ms: duration,
      fps: video.avg_frame_rate,
      frames: Number(video.nb_read_frames),
    }
    assert.equal(video.codec_name, 'h264')
    assert(Math.abs(Number(video.duration) - seconds) < 0.04, video.duration)
    assert.equal(metric[name].frames, seconds * rate, name + ' preserves all input frames')
    if (name === 'source')
      assert(readFileSync(out).equals(readFileSync(src)), 'Untouched export preserves bytes')
    await save.waitFor({ state: 'hidden' })
  }
  console.log('2-second H.264 sample', JSON.stringify(metric))
  assert(metric.compact.bytes < metric.high.bytes)
  assert(metric.compact.bytes < metric.source.bytes)
})
