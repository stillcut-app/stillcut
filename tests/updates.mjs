import { session } from './page.mjs'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
await session(async ({ load, click, page, s, shot, size }) => {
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
  await shot('changelog')
  publish('New local settings')
  await load('/app/settings', '.settings-modal')
  await page.locator('.settings-news').click()
  await page.getByText('New local settings').waitFor()
  await shot('app-updates')
  assert.equal(await page.locator('.rn-entry').count(), 2)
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
