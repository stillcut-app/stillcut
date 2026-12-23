// Only generated footage and a short local subtitle file are used here.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { session } from './page.mjs'

await session(async ({ page, s, runtime, load, click, button, waitCanvas, shot, size }) => {
  const webm = runtime === 'chromium' || runtime === 'firefox'
  const file = join(s.dir, webm ? 'Review.webm' : 'Review.mp4')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-threads',
    '1',
    '-filter_threads',
    '1',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=480x270:rate=12:duration=6',
    '-an',
    '-c:v',
    webm ? 'libvpx' : 'libx264',
    '-threads',
    '1',
    '-g',
    '12',
    file,
  ])
  const sent = []
  page.on('request', request => {
    if (request.method() !== 'GET' && /\/api\/(uploads|projects|transcribe|plan)/.test(request.url())) {
      sent.push(request.url())
    }
  })
  await load('/app', '.quick-launch')
  await page.locator('input[type=file]').first().setInputFiles(file)
  await waitCanvas()
  const modal = page.locator('dialog.sc-clips[open]')
  const tab = name => click(name, modal)
  const input = name => modal.getByLabel(name, { exact: true })
  const open = async () => {
    if (!(await button('Clips').isVisible())) await click('Export options')
    await click('Clips')
    await modal.waitFor()
  }
  const length = async () => Number(await page.locator('.tl-head').getAttribute('aria-valuemax'))
  await open()
  await input('Start').fill('0.5')
  await input('End').fill('0.51')
  assert(await button('Save clip', modal).isDisabled())
  await input('End').fill('4.250')
  await input('Clip start handle').press('Shift+ArrowRight')
  assert.equal(await input('Start').inputValue(), '00:00.510')
  await tab('Go to end')
  assert(Math.abs(Number(await input('Clip playhead').inputValue()) - 4.249) < 0.002)
  await shot('clips-range')
  await tab('Transcript')
  await input('Subtitle file').setInputFiles({
    name: 'review.vtt',
    mimeType: 'text/vtt',
    buffer: Buffer.from('WEBVTT\n\n00:00.100 --> 00:01.500\nOpening\n\n00:02.500 --> 00:05.000\nClose\n'),
  })
  await input('Caption 1').fill('Opening edits')
  await input('Line 2 start').fill('1.000')
  assert(await button('Apply captions', modal).isDisabled())
  await input('Line 2 start').fill('2.750')
  const event = page.waitForEvent('download')
  await tab('Export SRT')
  const download = await event
  assert.match(download.suggestedFilename(), /\.srt$/)
  const text = await readFile(await download.path(), 'utf8')
  assert.match(text, /Opening edits/)
  assert.match(text, /00:00:02,750 --> 00:00:05,000/)
  await shot('clips-transcript')
  await tab('AI edit')
  assert.match(await modal.innerText(), /2 timed lines/)
  await shot('clips-provider')
  await tab('Transcript')
  await tab('Apply captions')
  await modal.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.tl-captions').count(), 2)

  await open()
  await input('Start').fill('0.500')
  await input('End').fill('4.250')
  await input('Clip name').fill('Fresh excerpt')
  await tab('Save clip')
  await modal.getByText('Clip saved to your library').waitFor()
  assert(Math.abs((await length()) - 6) < 0.05)
  await tab('Trim project')
  await modal.waitFor({ state: 'hidden' })
  assert(Math.abs((await length()) - 3.75) < 0.001)
  await click('Undo', page.locator('.tl-tools'))
  assert(Math.abs((await length()) - 6) < 0.05)
  await click('Done')
  await page.getByRole('button', { name: /^Open Fresh excerpt 0:0[34]$/ }).click()
  await waitCanvas()
  assert(Math.abs((await length()) - 3.75) < 0.001)
  await open()
  await size(390, 844)
  await tab('Transcript')
  assert.equal(await input('Caption 1').inputValue(), 'Opening edits')
  assert.equal(await input('Line 1 start').inputValue(), '00:00.000')
  assert.equal(await input('Line 2 end').inputValue(), '00:03.750')
  assert(await modal.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await shot('clips-mobile')
  await input('Caption 2').fill('Uncommitted')
  await tab('Close')
  await click('Cancel', page.getByRole('dialog', { name: 'Discard caption edits?' }))
  assert.equal(await input('Caption 2').inputValue(), 'Uncommitted')
  assert.deepEqual(sent, [], 'Local clip operations must not send media or transcripts')
  console.log('Verified range edits, transcript import and export, saved clip recovery and undo.')
})
