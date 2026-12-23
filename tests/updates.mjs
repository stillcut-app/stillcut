import { session } from './page.mjs'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
await session(async ({ load, click, page, s, shot, size }) => {
  async function checkHistory() {
    const labels = await page.locator('.rn-entry > div > b').allTextContents()
    assert.equal(labels[0], 'From this server · 1.1.0')
    assert.equal(labels[1], 'Stillcut · ' + version)
    assert(labels.slice(2).includes('Stillcut · 1.0.3'))
    assert(labels.slice(2).includes('Stillcut · 1.0.2'))
    assert(labels.slice(2).includes('Stillcut · 1.0.1'))
    assert(labels.slice(2).includes('Stillcut · 1.0.0'))
    assert.equal(new Set(labels).size, labels.length)
  }
  const file = join(s.dir, 'announcements.json')
  const publish = title => {
    writeFileSync(
      file,
      JSON.stringify([
        { title, version: '1.1.0', date: '2026-12-23', changes: ['A new command', '<b>Plain text</b>'] },
      ]),
    )
    s.cli('changelog', file)
  }
  publish('New capture options')
  await load('/changelog', '.rn-entry')
  await page.getByText('New capture options').waitFor()
  const first = page.locator('.rn-entry').first()
  assert.equal(await first.locator('li b').count(), 0)
  assert.match(await first.innerText(), /Plain text/)
  await checkHistory()
  await shot('changelog')
  publish('New local settings')
  await load('/app/settings', '.settings-modal')
  await page.locator('.settings-news').click()
  await page.getByText('New local settings').waitFor()
  await shot('app-updates')
  await checkHistory()
  assert.equal(await page.getByText('Check now').count(), 0)
  await size(375, 720)
  await shot('updates-mobile')
  await click('Settings', page.locator('.release-panel'))
  assert(await page.locator('.settings-news').isVisible())
  assert.equal(
    await page.locator('.settings-modal').evaluate(el => el.clientWidth < el.scrollWidth - 1),
    false,
  )
})
