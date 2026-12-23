import { session } from './page.mjs'
import { fixture } from './instance.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { Resvg } from '@resvg/resvg-js'
import { writeFileSync } from 'node:fs'

await session(async ({ load, waitCanvas, page, s, context, click, button, shot, size, runtime }) => {
  const preview = page.locator('canvas[aria-label="Project preview"]')
  const studio = page.locator('.sc-studio')
  const dialog = page.locator('dialog[open]').last()
  const projects = page.locator('.files .file')
  const image = new Resvg(
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><path d="M0 0H640V360H0Z" fill="#24df50"/></svg>',
    { font: { loadSystemFonts: false } },
  )
    .render()
    .asPng()
  const start = performance.now()
  const log = n => console.log(Math.round(performance.now() - start) + 'ms', n)
  const choice = async (name, value) => page.getByLabel(name, { exact: true }).selectOption(value)
  async function saved(list) {
    await page.waitForFunction(count => document.querySelectorAll('.files .file').length === count, list)
  }
  async function checkPlayback(id) {
    const response = await context.request.get(s.origin + '/m/' + id + '/clip.mp4')
    assert.equal(response.status(), 200)
    const file = join(s.dir, 'shared-playback.mp4')
    writeFileSync(file, await response.body())
    const { streams } = JSON.parse(
      execFileSync('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_name,height',
        '-of',
        'json',
        file,
      ]),
    )
    assert.deepEqual(
      streams.map(track => track.codec_name),
      ['h264', 'aac'],
    )
    assert.equal(streams[0].height, 720, 'share must preserve the requested resolution')
    const pcm = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-threads',
      '2',
      '-i',
      file,
      '-map',
      '0:a:0',
      '-ac',
      '1',
      '-ar',
      '8000',
      '-f',
      'f32le',
      '-',
    ])
    // Verify the fixture's 500 Hz tone in both halves of the clip. Merely
    // finding an AAC stream would let an all-silent real-time recording pass.
    for (const offset of [4000, 12000]) {
      let a = 0,
        b = 0
      for (let i = 0; i < 1200; i++) {
        const value = pcm.readFloatLE((offset + i) * 4)
        const phase = (2 * Math.PI * 500 * i) / 8000
        a += value * Math.sin(phase)
        b += value * Math.cos(phase)
      }
      assert(Math.hypot(a, b) / 1200 > 0.005, 'shared playback lost sound at ' + offset / 8000 + 's')
    }
  }
  async function publish(title, video, feedback = true) {
    await click('Export options')
    await click('Create share link')
    await button('Continue', dialog).waitFor()
    const format = dialog.getByLabel('Format', { exact: true })
    assert.equal(await format.count(), video ? 0 : 1)
    if (video) {
      await click('Download', dialog)
      await choice('Format', 'webm')
      await click('Share link', dialog)
      assert.equal(await format.count(), 0)
      await click('Download', dialog)
      assert.equal(await format.inputValue(), 'webm')
      await choice('Format', 'mp4')
      await click('Share link', dialog)
      await choice('Resolution', '720')
      await choice('Frame rate', '24')
    }
    await click('Continue', dialog)
    const error = page.locator('.export-dialog [role=alert]')
    await page.getByText('Share a capture', { exact: true }).or(error).first().waitFor({ timeout: 90000 })
    if (await error.isVisible()) assert.fail('Editor export failed: ' + (await error.innerText()))
    await dialog.getByLabel('Title', { exact: true }).fill(title)
    if (feedback) await dialog.getByRole('switch', { name: 'Allow feedback' }).click()
    await choice('Link expiry', '3600')
    await click('Upload and copy link', dialog)
    const field = page.getByLabel('Copy link value')
    await field.waitFor({ timeout: 30000 })
    const url = await field.inputValue()
    assert(url.startsWith(s.origin + '/s/'))
    await click('Done', dialog)
    const item = await (await context.request.get(s.origin + '/api/public/' + url.split('/').pop())).json()
    assert.equal(item.video, video)
    assert.equal(item.title, title)
    assert.equal(item.feedback, feedback)
    assert.equal(item.expires - item.created, 3600)
    if (video) await checkPlayback(item.id)
    return url
  }
  await load('/app', '.quick-launch')
  await shot('welcome')
  assert.equal(await projects.count(), 0)
  await click('Settings')
  await dialog.getByRole('switch', { name: 'Auto-upload' }).click()
  await click('Cancel', dialog)
  assert.equal(
    await dialog.getByRole('switch', { name: 'Auto-upload' }).getAttribute('aria-checked'),
    'false',
  )
  await click('Devices', dialog)
  await click('Create pairing code', dialog)
  assert((await page.getByLabel('Copy code value').inputValue()).length >= 8)
  await click('Finish pairing', dialog)
  await page.getByLabel('Code from another device').waitFor()
  await click('Close', dialog)
  // Closing a dialog can uncover the last pixel of a tile. A moving hit
  // box used to flicker between hovered and unhovered on every frame.
  const recordButton = page.getByRole('button', { name: /^Record\b/ })
  const tile = await recordButton.boundingBox()
  assert(tile)
  await page.mouse.move(tile.x + tile.width / 2, tile.y + tile.height - 1)
  const stable = await recordButton.evaluate(async element => {
    const tops = new Set()
    for (let i = 0; i < 6; i++) {
      await new Promise(resolve => requestAnimationFrame(resolve))
      tops.add(element.getBoundingClientRect().top)
    }
    return tops.size === 1 && element.matches(':hover')
  })
  assert(stable, 'Record stays under the pointer near the edge')
  await recordButton.click()
  await page.locator('.cr-launch').waitFor()
  await click('Screenshot', page.locator('.cr-segment'))
  await page.keyboard.press('Escape')
  await page.locator('.cr-launch').waitFor({ state: 'hidden' })
  log('Clean profile, switch confirmation, pairing and recorder')
  const uploads = () => page.locator('input[type=file]').first()
  await uploads().setInputFiles({ name: 'privacy.png', mimeType: 'image/png', buffer: image })
  await waitCanvas()
  const hide = button('Hide permanently on export').first()
  if (!(await hide.isVisible())) await click('Annotate')
  await hide.click()
  const r = await preview.boundingBox()
  await page.mouse.move(r.x + r.width * 0.3, r.y + r.height * 0.27)
  await page.mouse.down()
  await page.mouse.move(r.x + r.width * 0.72, r.y + r.height * 0.73, { steps: 2 })
  await page.mouse.up()
  // Save as soon as the mask lands. A previous frame must never become the project thumbnail.
  await page.locator('.st-actions .primary').evaluate(b => b.click())
  await saved(1)
  const thumb = await projects.locator('.file-image img').evaluate(async img => {
    await img.decode()
    const c = document.createElement('canvas')
    c.width = 1
    c.height = 1
    const ctx = c.getContext('2d')
    ctx.drawImage(
      img,
      Math.floor(img.naturalWidth * 0.5),
      Math.floor(img.naturalHeight * 0.5),
      1,
      1,
      0,
      0,
      1,
      1,
    )
    return Array.from(ctx.getImageData(0, 0, 1, 1).data)
  })
  assert(thumb[1] < 180, 'project thumbnail should be masked ' + thumb)
  await click('Add favorite')
  await button('Remove favorite').waitFor()
  await click('Project details')
  await page.getByLabel('Tags').fill('Private, Demo, Private')
  await click('Save changes')
  await page.getByLabel('Search').fill('demo')
  await saved(1)
  await click('Open privacy')
  await waitCanvas()
  await click('Export options')
  await click('View original')
  assert.equal(
    await dialog.locator('img').evaluate(async img => {
      await img.decode()
      return img.naturalWidth
    }),
    640,
  )
  await click('Close', dialog)
  await click('Crop')
  const cropWidth = page.getByLabel('Crop width', { exact: true })
  await cropWidth.fill('480')
  await cropWidth.press('Enter')
  assert.equal(await cropWidth.inputValue(), '480')
  const cropBox = page.locator('.crop-box')
  await cropBox.focus()
  await cropBox.press('Shift+ArrowRight')
  await page.waitForFunction(() => parseFloat(document.querySelector('.crop-box').style.left) > 0)
  assert.equal(await cropBox.evaluate(el => (parseFloat(el.style.left) * 640) / 100), 10)
  await page.keyboard.press('Control+s')
  await page.getByText('Apply or cancel the crop before exporting.').first().waitFor()
  assert.equal(await page.locator('dialog[open]').count(), 0)
  assert(await button('Export').isDisabled())
  await shot('crop')
  assert(
    await preview.evaluate(
      c => c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data[1] < 180,
    ),
    'Keep masks visible while cropping',
  )
  await click('Reset crop')
  assert.equal(await cropWidth.inputValue(), '640')
  await click('Apply crop')
  await click('Export')
  const dl = page.waitForEvent('download')
  await click('Export PNG', dialog)
  const path = join(s.dir, 'private.png')
  await (await dl).saveAs(path)
  const exported = execFileSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    path,
    '-vf',
    'crop=2:2:iw/2:ih/2',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    '-frames:v',
    '1',
    'pipe:1',
  ])
  assert(exported.length === 12 && exported[1] < 180, 'export should be masked')
  const shotUrl = await publish('Private area', false, false)
  await click('Done')
  await saved(1)
  log('Source, crop, masked thumbnail and PNG, local metadata, image upload')
  await load('/app?demo', 'canvas')
  await waitCanvas()
  await page.getByLabel('Project name').fill('Trip highlights')
  const controls = page.locator('.sc-timeline')
  await click('Ember wallpaper')
  await click('Undo', controls)
  assert.equal(await button('Glacier wallpaper').getAttribute('aria-pressed'), 'true')
  await click('Redo', controls)
  assert.equal(await button('Ember wallpaper').getAttribute('aria-pressed'), 'true')
  await click('Play (Space)')
  await page.waitForFunction(
    () => Number(document.querySelector('[aria-label=Playhead]').getAttribute('aria-valuenow')) > 0.8,
  )
  await click('Pause (Space)')
  await click('Split clip (S)')
  assert.equal(await page.locator('[data-track=clips]').count(), 3)
  await click('Undo', controls)
  assert.equal(await page.locator('[data-track=clips]').count(), 2)
  await click('Static')
  await controls.waitFor({ state: 'hidden' })
  await click('Motion')
  await controls.waitFor()
  await click('Done')
  await saved(2)
  await click(/^Open Trip highlights\b/)
  await waitCanvas()
  assert.equal(await button('Ember wallpaper').getAttribute('aria-pressed'), 'true')
  await click('Export')
  await choice('Resolution', '720')
  await choice('Frame rate', '24')
  const clipPath = join(s.dir, 'demo.mp4')
  const exportClip = page.waitForEvent('download', { timeout: 90000 })
  await click('Export MP4', dialog)
  await (await exportClip).saveAs(clipPath)
  const metadata = JSON.parse(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'stream=width,height,duration,codec_name',
      '-of',
      'json',
      clipPath,
    ]),
  )
  assert.equal(metadata.streams[0].codec_name, 'h264')
  assert.equal(metadata.streams[0].height, 720)
  assert(Math.abs(Number(metadata.streams[0].duration) - 5) < 0.2)
  log('Motion playback, timeline split, undo/redo, mode switch, persistence, real MP4 export')
  await click('Done')
  await saved(2)
  await uploads().setInputFiles(fixture(s.dir, 'mp4', 1, 2.4))
  await waitCanvas()
  const url = await publish('Launch video', true)
  await click('Done')
  await saved(3)
  await click('Shared')
  await saved(2)
  await shot('shared-library')
  await load(url.slice(s.origin.length), 'main video')
  const media = page.locator('main video')
  await choice('Playback speed', '1.5')
  assert.equal(await media.evaluate(v => v.playbackRate), 1.5)
  await media.evaluate(async v => {
    v.currentTime = 0.85
    await v.play()
    v.pause()
  })
  await click('Copy at current time')
  await page.waitForFunction(() => window.testCopied?.includes('#t='))
  await click('Like')
  await button('Like').getByText('1').waitFor()
  await click('Add timestamp')
  await page.getByLabel('Comment').fill('This spot looks good.')
  await click('Post')
  await page.locator('.comments article').first().waitFor()
  await shot('viewer', true)
  await page.reload()
  await page.getByText('This spot looks good.').waitFor()
  await page.locator('.comments .time').click()
  const jumped = await media.evaluate(v => v.currentTime)
  assert(jumped >= 0.75 && jumped <= 1.5, 'timestamp should seek ' + jumped)
  await click('Delete comment')
  await click('Delete', dialog)
  await page.locator('.comments article').waitFor({ state: 'hidden' })
  await page.getByRole('link', { name: 'Report', exact: true }).click()
  await page.locator('.report-form textarea').fill('Synthetic test report for the local server.')
  await page.waitForFunction(() =>
    document.querySelector('.report-form input[name=item]')?.value.includes('/s/'),
  )
  await click('Send report')
  await page.locator('.report-success, .report-form .error-text').waitFor()
  assert.equal(
    await page
      .locator('.report-form .error-text')
      .allTextContents()
      .then(x => x.join()),
    '',
  )
  await page.locator('.report-success').waitFor()
  assert(s.cli('reports').includes('Synthetic test report'))
  log('Uploaded recording, playback, reactions, timestamp links, comments, report receipt')
  await load(shotUrl.slice(s.origin.length), '.open-shot')
  assert.equal(await page.getByLabel('Comment').count(), 0)
  await click('Enlarge screenshot')
  await click('View at original size')
  await click('Close', dialog)
  await load('/app', '.files')
  await click('Shared')
  await saved(2)
  await click('Open Private area')
  await click('Link settings')
  await dialog.getByLabel('Title', { exact: true }).fill('Renamed capture')
  await click('Save changes', dialog)
  await dialog.getByText('Renamed capture', { exact: true }).waitFor()
  await click('Delete link', dialog)
  await click('Delete link', dialog)
  await saved(1)
  assert.equal((await context.request.get(shotUrl)).status(), 404)
  log('Shared library management, link title, expiry and revocation')
  if (runtime !== 'webkit') {
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready
    })
    await context.setOffline(true)
    await load('/app', '.files')
    await click(/^Open Trip highlights\b/)
    await waitCanvas()
    await click('Done')
    await saved(3)
    await context.setOffline(false)
    log('Offline editor reload')
  }
  await size(390, 844)
  await load('/#editor', 'canvas[aria-label="Project preview"]')
  await waitCanvas()
  await page.locator('.demo-window .st-actions .primary').click()
  await page.waitForURL(/\/app(?:\?.*)?$/)
  await preview.waitFor()
  assert.equal(await page.getByLabel('Project name').inputValue(), 'Dolomites walkthrough')
  await page.locator('.st-actions .primary').click()
  await saved(4)
  log('Interactive home editor transfers to mobile library')
})
