// A clean temporary origin, local fixtures and a single headless browser.
// No external account, real exports or permissions are used.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { crc32, deflateRawSync } from 'node:zlib'
import { Resvg } from '@resvg/resvg-js'
import { session } from './page.mjs'

const tmp = await mkdtemp(join(tmpdir(), 'stillcut-imports-'))
const text = (name, body) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(body) })
const file = (name, mimeType, buffer) => ({ name, mimeType, buffer })
// Tiny independent ZIP fixtures. The optional overrides exercise bounds and
// bad metadata without allocating large bodies or reading the host filesystem.
function archive(name, records) {
  const contents = [],
    directory = []
  let offset = 0
  for (const [path, data, options = {}] of records) {
    const filename = Buffer.from(path)
    const bytes = Buffer.from(data)
    const body = options.store ? bytes : deflateRawSync(bytes)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x800 | (options.encrypted ? 1 : 0), 6)
    local.writeUInt16LE(options.store ? 0 : 8, 8)
    local.writeUInt16LE(0x5c21, 12)
    local.writeUInt32LE((crc32(bytes) + (options.badCrc ? 1 : 0)) >>> 0, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(options.size ?? bytes.length, 22)
    local.writeUInt16LE(filename.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(0x0314, 4)
    local.copy(central, 6, 4)
    central.writeUInt32LE(options.symlink ? 0xa1ff0000 : 0x81a40000, 38)
    central.writeUInt32LE(offset, 42)
    contents.push(local, filename, body)
    directory.push(central, filename)
    offset += local.length + filename.length + body.length
  }
  const index = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(records.length, 8)
  end.writeUInt16LE(records.length, 10)
  end.writeUInt32LE(index.length, 12)
  end.writeUInt32LE(offset, 16)
  return file(name, 'application/zip', Buffer.concat([...contents, index, end]))
}
const id = '826ab418ec0e466194bf56be583d9a1f'
const poster = new Resvg(
  '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="360"><rect fill="#2088ef" width="600" height="360"/></svg>',
  { font: { loadSystemFonts: false } },
)
  .render()
  .asPng()
function clip(name, color) {
  const dst = join(tmp, name)
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'color=c=' + color + ':size=320x180:rate=12:duration=2.5',
    '-threads',
    '1',
    '-filter_threads',
    '1',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    dst,
  ])
  return readFile(dst)
}

try {
  const video = await clip('tour.mp4', 'blue')
  const rendered = await clip('cap.mp4', 'green')
  const instant = await clip('instant.mp4', 'yellow')
  const screen = await clip('screen.mp4', 'red')
  const folder = join(tmp, 'Cap exports'),
    studio = join(folder, 'Product demo.cap'),
    draft = join(folder, 'Draft.cap'),
    quick = join(folder, 'Instant.cap')
  const segment = n => 'content/segments/segment-' + n + '/'
  const take = n => ({
    display: { path: segment(n) + 'display.mp4', fps: 12 },
    cursor: segment(n) + 'cursor.json',
  })
  for (const dir of [
    join(studio, 'output'),
    join(studio, 'content', 'segments', 'segment-0'),
    join(quick, 'content'),
    join(draft, segment(0)),
    join(draft, segment(1)),
  ])
    await mkdir(dir, { recursive: true })
  await writeFile(
    join(studio, 'recording-meta.json'),
    JSON.stringify({
      pretty_name: 'Edited launch',
      sharing: { link: 'https://example.invalid/private' },
      segments: [take(0)],
    }),
  )
  await writeFile(
    join(studio, 'project-config.json'),
    JSON.stringify({
      captions: { sourceTimed: true, segments: [{ start: 0, end: 1, text: 'Never include private cuts' }] },
      timeline: { captionSegments: [{ start: 0.1, end: 1.55, text: 'Approved cut' }] },
    }),
  )
  await writeFile(join(studio, 'output', 'result.mp4'), rendered)
  await writeFile(join(studio, 'content', 'segments', 'segment-0', 'display.mp4'), video)
  await writeFile(join(studio, take(0).cursor), '{}')
  await writeFile(join(studio, 'private.txt'), 'Private workspace notes')
  await writeFile(
    join(draft, 'recording-meta.json'),
    JSON.stringify({
      pretty_name: 'Release notes',
      status: { status: 'Complete' },
      sharing: { link: 'https://example.invalid/private' },
      transcript: 'Private notes',
      segments: [take(0), { display: take(1).display, camera: { path: segment(1) + 'camera.mp4' } }],
    }),
  )
  await writeFile(join(draft, take(0).display.path), screen)
  await writeFile(join(draft, take(0).cursor), '{"private":"ignore"}')
  await writeFile(join(draft, take(1).display.path), video)
  await writeFile(join(draft, segment(1), 'camera.mp4'), rendered)
  await writeFile(join(draft, 'transcript.txt'), 'Private words')
  await writeFile(
    join(draft, 'project-config.json'),
    JSON.stringify({
      timeline: { captionSegments: [{ start: 0.1, end: 1.55, text: 'Private edit' }] },
    }),
  )
  await writeFile(join(quick, 'content', 'output.mp4'), instant)
  await writeFile(
    join(quick, 'recording-meta.json'),
    JSON.stringify({ prettyName: 'Quick update', createdAt: '2025-03-08T10:52:11Z' }),
  )
  await writeFile(
    join(quick, 'captions.vtt'),
    'WEBVTT\n\nNOTE annotation\nignore\n\nopening\n00:00.200 --> 00:01.800 align:center\n<v Demo>One &amp; two</v>\n\n00:02.000 --> 00:03.000\nGoodbye',
  )
  await session(async ({ page, load, click, button, shot, size, waitCanvas }) => {
    const dlg = page.getByRole('dialog', { name: 'Import library' })
    const choose = dlg.locator('input[aria-label="Choose files"]')
    const directory = dlg.locator('input[aria-label="Choose folder"]')
    const zip = dlg.locator('input[aria-label="Choose ZIP"]')
    const open = () => load('/app?import=library', '.sc-migration[open]')
    const summary = async phrase => dlg.getByText(phrase, { exact: true }).waitFor()
    const cancelPicker = async input => {
      await input.dispatchEvent('cancel', { bubbles: true })
      assert(await dlg.isVisible(), 'Closing a file picker must leave the import dialog open')
      if (await page.evaluate(() => !matchMedia('(pointer: coarse)').matches))
        await summary('Picker didn’t open? Enlarge the window or drop a ZIP here.')
    }
    const files = async entries => {
      await choose.setInputFiles(entries)
      await dlg.locator('.im-heading').waitFor()
    }
    // Distinguish listing selected directory entries from actually reading a
    // file. The temporary page only receives our synthetic test folder.
    const watchDraft = () =>
      page.evaluate(() => {
        window.draftReads = []
        for (const method of ['text', 'slice', 'stream', 'arrayBuffer']) {
          const original = File.prototype[method]
          File.prototype[method] = function (...args) {
            const relative = this.webkitRelativePath?.split('Draft.cap/')[1]
            if (relative) window.draftReads.push(relative)
            return original.apply(this, args)
          }
        }
      })
    const draftReads = () => page.evaluate(() => [...new Set(window.draftReads)].sort())
    const projects = () =>
      page.evaluate(async () => {
        const db = await new Promise((ok, no) => {
          const req = indexedDB.open('stillcut-projects')
          req.onsuccess = () => ok(req.result)
          req.onerror = () => no(req.error)
        })
        try {
          const stores = ['list', 'source', 'document']
          const tx = db.transaction(stores)
          const [rows, sources, docs] = await Promise.all(
            stores.map(
              name =>
                new Promise((ok, no) => {
                  const req = tx.objectStore(name).getAll()
                  req.onsuccess = () => ok(req.result)
                  req.onerror = () => no(req.error)
                }),
            ),
          )
          return rows.map(({ thumb, ...item }, i) => ({
            ...item,
            preview: thumb.startsWith('data:image/jpeg'),
            sourceSize: sources[i].size,
            details: docs[i].importDetails,
            transcript: docs[i].transcript,
            captions: docs[i].doc.captions.map(({ start, end, text }) => [start, end, text]),
          }))
        } finally {
          db.close()
        }
      })
    const requests = []
    page.on('request', req => {
      const url = req.url()
      if (
        url.includes('example.invalid') ||
        url.includes('loom.com') ||
        url.includes('cap.so/') ||
        (req.method() !== 'GET' && /\/api\/(?:upload|projects|media|storage)/.test(url))
      )
        requests.push(url)
    })
    await open()
    await shot('import-loom')
    await size(360, 535)
    await click('Cap', dlg)
    await summary('Bring your Cap projects')
    await shot('import-cap-small')
    assert.equal(await dlg.evaluate(el => el.scrollWidth - el.clientWidth), 0)
    await cancelPicker(directory)
    await summary('Bring your Cap projects')
    await click('Loom', dlg)
    await size(1152, 760)
    await files([
      file(id + '.mp4', 'video/mp4', video),
      file('Plans.png', 'image/png', poster),
      text('bad.mp4', '#EXTM3U\nhttps://example.invalid/stream'),
      text(
        'Engagement insights.csv',
        'Video URL,Video Title,Created At,Tags,Description\r\nhttps://www.loom.com/share/' +
          id +
          ',"Winter tour, final",2025-12-01T10:00:00Z,"Launch,Product","Two lines\r\nand a ""quote"""\r\nhttps://www.loom.com/share/ffffffffffffffffffffffffffffffff,Unmatched,2025-12-02,,',
      ),
      text(
        'Winter tour, final.srt',
        '1\r\n00:00:00,120 --> 00:00:01,030\r\n<b>Start</b>\r\n\r\n2\r\n00:00:01,150 --> 00:00:02,030\r\nNext step\r\n',
      ),
      text(
        id + '.json',
        JSON.stringify({
          chapters: [
            { time: 0, title: 'Start' },
            { time: 1.15, title: 'Next' },
          ],
          starred: true,
          privateLink: 'https://example.invalid/secret',
        }),
      ),
      text(
        'Plans.json',
        JSON.stringify({ title: '<img src="https://example.invalid/leak">Plan draft', tags: ['docs'] }),
      ),
      text('Private notes.srt', 'This has no matching title'),
    ])
    await summary('3 of 3 selected')
    await click('Clear selection', dlg)
    assert(await button('Import', dlg).isDisabled())
    await click('Select all', dlg)
    await dlg.getByLabel('Include Plan draft').uncheck()
    await summary('2 of 3 selected')
    await dlg.getByLabel('Include Plan draft').check()
    await files([text(id + '.transcript.txt', 'Retain the untimed transcript.')])
    await summary('3 of 3 selected')
    await dlg.locator('.im-notes summary').click()
    await dlg.getByText(/1 unmatched or unsupported row/).waitFor()
    await shot('import-review')
    await click('Import 3', dlg)
    await summary('2 imported · 1 failed')
    await shot('import-results')
    await click('View library', dlg)
    const saved = await projects()
    assert.equal(saved.length, 2)
    const tour = saved.find(item => item.title === 'Winter tour, final')
    assert.deepEqual(tour.captions, [
      [0.12, 1.03, 'Start'],
      [1.15, 2.03, 'Next step'],
    ])
    assert.equal(tour.details.provider, 'loom')
    assert.equal(tour.details.transcript, 'Retain the untimed transcript.')
    assert.equal(tour.details.description, 'Two lines\nand a "quote"')
    assert.equal(tour.details.chapters[1].time, 1.15)
    assert.equal(tour.created, Date.parse('2025-12-01T10:00:00Z') / 1000)
    assert(tour.star && tour.width === 320 && tour.height === 180 && tour.seconds === 2.5)
    assert.deepEqual(tour.tags, ['Launch', 'Product'])
    assert(saved.every(item => item.preview && item.importKey && item.sourceSize && !item.importDetails))
    assert(!JSON.stringify(saved).includes('example.invalid'))
    await click(/^Open Winter tour, final 0:02$/)
    await waitCanvas()
    assert.equal(
      (await page.locator('.tl-caption-lane button').count()) >= 2,
      true,
      'Timed captions must open in the editor',
    )
    await click('Done')
    await page.locator('.files').waitFor()
    assert.equal(
      (await projects()).find(item => item.title === 'Winter tour, final').details.transcript,
      tour.details.transcript,
    )
    console.log('Loom CSV, SRT, transcript, PNG, title, source retention and per-file errors passed.')

    await open()
    await click('Cap', dlg)
    await watchDraft()
    await directory.setInputFiles(folder)
    await summary('2 of 2 selected')
    assert.equal(await button('Review unedited takes', dlg).count(), 1)
    assert.equal(await dlg.getByLabel(/Include Unedited/).count(), 0)
    await dlg.locator('.im-notes summary').click()
    await dlg.getByText(/No rendered video/).waitFor()
    await shot('import-cap-folder')
    await click('Import 2', dlg)
    await summary('2 imported')
    assert.deepEqual(await draftReads(), [])
    await click('View library', dlg)
    const cap = (await projects()).filter(p => p.details.provider === 'cap')
    assert.equal(cap.length, 2)
    assert.deepEqual(cap.find(p => p.title === 'Edited launch').captions, [[0.1, 1.55, 'Approved cut']])
    assert.deepEqual(cap.find(p => p.title === 'Quick update').captions, [
      [0.2, 1.8, 'One & two'],
      [2, 2.5, 'Goodbye'],
    ])
    assert(!/private/i.test(JSON.stringify(cap)))
    console.log(
      'Cap Studio and Instant rendered folder outputs, edited-time captions, VTT and excluded raw tracks passed.',
    )

    await open()
    await click('Other', dlg)
    await files([file('renamed.mp4', 'video/mp4', video), file('same.png', 'image/png', poster)])
    await click('Import 2', dlg)
    await summary('0 imported · 2 duplicates')
    await click('Done', dlg)
    assert.equal((await projects()).length, 4)
    await open()
    await click('Other', dlg)
    await files([
      file('extra.mp4', 'video/mp4', video),
      text('extra.json', JSON.stringify({ subtitles: [{ startMs: 150, endMs: 700, text: 'Plain text' }] })),
    ])
    await dlg.getByRole('switch', { name: 'Skip duplicate media' }).click()
    await dlg.getByRole('switch', { name: 'Add captions to timeline' }).click()
    await click('Import 1', dlg)
    await summary('1 imported')
    await click('View library', dlg)
    const extra = (await projects()).find(p => p.title === 'extra')
    assert.equal(extra.details.transcript, 'Plain text')
    assert.deepEqual(extra.transcript, [{ start: 0.15, end: 0.7, text: 'Plain text' }])
    assert.deepEqual(extra.captions, [])
    await open()
    await files([text('unmatched.srt', 'No match'), text('metadata.json', '{}')])
    await summary('No media found')
    await click('Back', dlg)
    await files([file('cancel.mp4', 'video/mp4', video)])
    if (await page.evaluate(() => !!navigator.locks)) {
      await page.evaluate(
        () =>
          new Promise(started => {
            void navigator.locks.request(
              'stillcut-library-import',
              () =>
                new Promise(release => {
                  window.releaseImport = release
                  started()
                }),
            )
          }),
      )
      await click('Import 1', dlg)
      await click('Stop import', dlg)
      await page.evaluate(() => window.releaseImport())
      await summary('Import stopped')
      await click('Done', dlg)
    } else await click('Close', dlg)
    assert.equal((await projects()).length, 5)
    assert.deepEqual(requests, [])
    console.log(
      'Duplicate prevention, optional text-only import, failed matches and safe cancellation passed without external requests.',
    )

    await open()
    const loomZip = archive('Workspace.zip', [
      ['Team A/Review.mp4', video],
      ['Team B/Review.mp4', instant, { store: true }],
      ['Team A/Review.srt', '1\n00:00:00,120 --> 00:00:01,040\nOpening line'],
      ['Team B/Review.txt', 'No provider account needed.'],
      [
        'library.csv',
        'Filepath,Video Title,Tags\nTeam A/Review.mp4,North review,North\nTeam B/Review.mp4,South review,South',
      ],
      ['Broken.png', poster, { badCrc: true, store: true }],
      ['Omit.png', poster, { badCrc: true }],
      ['.private.png', poster],
      ['__MACOSX/extra.png', poster],
      ['nested.zip', 'not a recording'],
    ])
    const capZip = archive('Announcement.cap.zip', [
      [
        'recording-meta.json',
        JSON.stringify({
          prettyName: 'Announcement export',
          transcript: 'Private source words',
          description: 'Private details',
        }),
      ],
      [
        'project-config.json',
        JSON.stringify({
          captions: { sourceTimed: true, segments: [{ start: 0, end: 1, text: 'Private take' }] },
          timeline: { captionSegments: [{ start: 0.2, end: 1.6, text: 'Finished take' }] },
        }),
      ],
      ['output/result.mp4', rendered],
      ['content/segments/segment-0/display.mp4', video],
      ['content/segments/segment-0/camera.mp4', instant],
    ])
    await zip.setInputFiles([loomZip, capZip])
    await summary('5 of 5 selected')
    await dlg.getByLabel('Include Omit').uncheck()
    await summary('4 of 5 selected')
    await files([text('North review.txt', 'A different export must not attach.')])
    await summary('4 of 5 selected')
    await dlg.getByRole('switch', { name: 'Skip duplicate media' }).click()
    await size(360, 535)
    assert.equal(await dlg.evaluate(el => el.scrollWidth - el.clientWidth), 0)
    await shot('import-zip-small')
    await cancelPicker(zip)
    await summary('4 of 5 selected')
    await click('Import 4', dlg)
    await summary('3 imported · 1 failed')
    await dlg.getByText(/ZIP integrity check failed/).waitFor()
    await click('View library', dlg)
    const unpacked = await projects()
    assert.equal(unpacked.length, 8)
    const north = unpacked.find(p => p.title === 'North review')
    const south = unpacked.find(p => p.title === 'South review')
    const release = unpacked.find(p => p.title === 'Announcement export')
    assert.deepEqual(north.captions, [[0.12, 1.04, 'Opening line']])
    assert.equal(north.details.transcript, 'Opening line')
    assert.equal(south.details.transcript, 'No provider account needed.')
    assert.deepEqual(south.tags, ['South'])
    assert.equal(release.details.provider, 'cap')
    assert.equal(release.details.fileName, 'result.mp4')
    assert.deepEqual(release.captions, [[0.2, 1.6, 'Finished take']])
    assert(!/private|Workspace\.zip|different export/i.test(JSON.stringify([north, south, release])))

    await size(1152, 760)
    await open()
    await click('Other', dlg)
    await files([
      archive('Photos.zip', [
        ['Photos/Retake.png', poster],
        ['Photos/Retake.json', '{"title":"Rejected metadata"}', { badCrc: true }],
      ]),
    ])
    await summary('1 of 1 selected')
    await dlg.locator('.im-notes summary').click()
    await dlg.getByText(/ZIP integrity check failed/).waitFor()
    await dlg.getByLabel('Include Retake').waitFor()
    await click('Import 1', dlg)
    await summary('0 imported · 1 duplicate')
    await click('Done', dlg)

    await open()
    await zip.setInputFiles([
      archive('Draft.cap.zip', [
        ['recording-meta.json', '{}'],
        ['content/display.mp4', video],
        ['transcript.txt', 'Never import text from this unfinished recording.'],
      ]),
      archive('Unsafe.zip', [['../capture.png', poster]]),
      archive('Link.zip', [['link.png', 'capture.png', { symlink: true }]]),
      archive('Locked.zip', [['locked.png', poster, { encrypted: true }]]),
      archive('Large.zip', [['large.mp4', 'tiny', { size: 512 * 1024 ** 2 + 1 }]]),
      archive(
        'Oversize.zip',
        [1, 2, 3].map(i => [i + '.mp4', 'tiny', { size: 3 * 1024 ** 3 }]),
      ),
      archive(
        'Many.zip',
        Array.from({ length: 10_001 }, (_, i) => [i + '.txt', '', { store: true }]),
      ),
      archive('Duplicate.zip', [
        ['clip.mp4', video],
        ['CLIP.MP4', instant],
      ]),
      file('Truncated.zip', 'application/zip', Buffer.from('PK')),
    ])
    await summary('No media found')
    const warnings = await dlg.locator('.im-notes').innerText()
    for (const pattern of [
      /unsafe path or link/,
      /No rendered video/,
      /Encrypted ZIP/,
      /Over 512 MiB/,
      /exceed 8 GiB/,
      /10,000 entries/,
      /Conflicting ZIP entries/,
      /Couldn’t open this ZIP/,
    ])
      assert.match(warnings, pattern)
    assert.equal(warnings.match(/unsafe path or link/g)?.length, 2)
    assert(await button('Import', dlg).isDisabled())
    await click('Close', dlg)
    assert.equal((await projects()).length, 8)
    assert.deepEqual(requests, [])
    console.log(
      'ZIP subfolders, Cap renders, isolated companions, bounds, paths, CRC and local-only behavior passed.',
    )

    // Desktop Chromium can suppress native directory enumeration below
    // 400 × 300. Use a normal browser window for both real folder pickers.
    // Run the entire original-take review and import in the compact layout.
    await size(1152, 760)
    await open()
    await click('Cap', dlg)
    await watchDraft()
    await directory.setInputFiles(folder)
    await summary('2 of 2 selected')
    await size(360, 535)
    await click('Clear selection', dlg)
    await cancelPicker(choose)
    await summary('0 of 2 selected')
    assert.deepEqual(await draftReads(), [])
    await click('Review unedited takes', dlg)
    await summary('0 of 2 selected')
    await summary('Unedited originals')
    assert.deepEqual(await draftReads(), ['recording-meta.json'])
    assert.equal(await button('Select all', dlg).count(), 0)
    assert.equal(await button('Add files', dlg).count(), 0)
    assert.equal(await dlg.getByRole('checkbox', { checked: true }).count(), 0)
    assert(await button('Import originals', dlg).isDisabled())
    assert.equal(await dlg.evaluate(el => el.scrollWidth - el.clientWidth), 0)
    await shot('import-cap-originals-small')
    const first = dlg.getByLabel('Include Unedited · Take 1 · Release notes')
    const second = dlg.getByLabel('Include Unedited · Take 2 · Release notes')
    await second.check()
    await click('Back', dlg)
    await summary('0 of 2 selected')
    await click('Select all', dlg)
    await summary('2 of 2 selected')
    await click('Review unedited takes', dlg)
    await summary('0 of 2 selected')
    assert(!(await second.isChecked()))
    await first.check()
    await summary('1 of 2 selected')
    assert.deepEqual(await draftReads(), ['recording-meta.json'])
    await click('Import 1 original', dlg)
    await summary('1 imported')
    assert.deepEqual(await draftReads(), [take(0).display.path, 'recording-meta.json'])
    await click('View library', dlg)
    const recovered = await projects()
    assert.equal(recovered.length, 9)
    const takeOne = recovered.find(item => item.title === 'Unedited · Take 1 · Release notes')
    assert.equal(takeOne.details.provider, 'cap')
    assert.equal(takeOne.details.fileName, 'display.mp4')
    assert.match(takeOne.details.description, /without Cap edits or masks/)
    assert.deepEqual(takeOne.captions, [])
    assert(!takeOne.transcript && !takeOne.details.transcript)
    assert(!/private|example\.invalid|Draft\.cap/i.test(JSON.stringify(takeOne)))
    assert(!recovered.some(item => item.title.includes('Take 2')))

    await size(1152, 760)
    const legacy = archive('Original.cap.zip', [
      [
        'recording-meta.json',
        JSON.stringify({
          pretty_name: 'Early launch',
          display: { path: 'content/display.mp4' },
          camera: null,
          cursor: 'cursor.json',
          segments: [{ start: 0, end: 2 }],
        }),
      ],
      ['content/display.mp4', video],
      // Only their directory entries may be consulted, never their contents.
      ['cursor.json', '{"events":[]}', { badCrc: true }],
      ['content/camera.mp4', rendered, { badCrc: true }],
      ['captions.srt', '1\n00:00:00,120 --> 00:00:01,040\nPrivate words', { badCrc: true }],
    ])
    const ineligible = (name, patch, { badCrc = false, missing = false } = {}) => {
      const base = name + '.cap/'
      return [
        [
          base + 'recording-meta.json',
          JSON.stringify({
            pretty_name: name,
            segments: [take(0)],
            ...patch,
          }),
          { badCrc },
        ],
        [base + take(0).cursor, '{}'],
        [base + segment(0) + 'camera.mp4', rendered],
        ...(missing
          ? [
              [base + segment(0) + 'display/init.mp4', video],
              [base + segment(0) + 'display/0.m4s', 'fragment'],
            ]
          : [[base + take(0).display.path, screen]]),
      ]
    }
    const rejected = archive('Excluded.zip', [
      ...ineligible('No evidence', { segments: [{ display: take(0).display }] }),
      ...ineligible('Camera', { segments: [{ ...take(0), camera_only: true }] }),
      ...ineligible('Camera source', { segments: [{ ...take(0), source: 'camera' }] }),
      ...ineligible('Device', {
        segments: [{ ...take(0), display: { ...take(0).display, device_id: 'camera' } }],
      }),
      ...ineligible('Audio', { audioOnly: true }),
      ...ineligible('Audio segment', { segments: [{ ...take(0), audio_only: true }] }),
      ...ineligible('Blank', { blank: true }),
      ...ineligible('Duplicate', { segments: [take(0), take(0)] }),
      ...ineligible('Wrong path', {
        segments: [{ ...take(0), display: { path: segment(0) + 'camera.mp4' } }],
      }),
      ...ineligible('External', {
        segments: [{ ...take(0), display: { path: 'https://example.invalid/display.mp4' } }],
      }),
      ...ineligible('Traversal', {
        segments: [{ ...take(0), display: { path: '../Original/content/display.mp4' } }],
      }),
      ...ineligible('Wrong cursor', { segments: [{ ...take(0), cursor: take(1).cursor }] }),
      ...ineligible('Busy', { status: { status: 'InProgress' } }),
      ...ineligible('Damaged', {}, { badCrc: true }),
      ...ineligible('Fragments', {}, { missing: true }),
      ['Unrelated.cap/content/display.mp4', screen],
      ['Unrelated.cap/content/camera.mp4', rendered],
      ['Unrelated.cap/anything.mp4', instant],
    ])
    await open()
    await click('Other', dlg)
    await zip.setInputFiles(legacy)
    await summary('No media found')
    assert.equal(await button('Review unedited takes', dlg).count(), 0)
    await click('Back', dlg)
    await click('Cap', dlg)
    await zip.setInputFiles([legacy, rejected])
    await summary('No rendered videos')
    assert.equal(await dlg.getByText(/ZIP integrity/).count(), 0)
    assert(await button('Import', dlg).isDisabled())
    await click('Review unedited takes', dlg)
    await summary('0 of 1 selected')
    await dlg.locator('.im-notes summary').click()
    assert.equal(await dlg.getByText(/ZIP integrity/).count(), 1)
    await dlg.getByLabel('Include Unedited · Take 1 · Early launch').check()
    await dlg.getByRole('switch', { name: 'Skip duplicate media' }).click()
    await click('Import 1 original', dlg)
    await summary('1 imported')
    await click('View library', dlg)
    const withLegacy = await projects()
    assert.equal(withLegacy.length, 10)
    const selected = withLegacy.find(item => item.title === 'Unedited · Take 1 · Early launch')
    assert.deepEqual(selected.captions, [])
    assert.equal(selected.sourceSize, video.length)
    assert(!/private|example\.invalid|Original\.cap/i.test(JSON.stringify(selected)))
    assert.deepEqual(requests, [])
    console.log(
      'Cap opt-in folder and ZIP screen recovery, consent reset, source exclusions and local-only reads passed.',
    )
  })
} finally {
  await rm(tmp, { recursive: true, force: true })
}
