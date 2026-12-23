import assert from 'node:assert/strict'
import { session } from './page.mjs'

await session(async ({ page, click, load, button, shot, waitCanvas, size }) => {
  await load('/app?demo', '.tl-head')
  await waitCanvas()
  const keys = page.keyboard
  const picker = page.getByRole('dialog', { name: 'Find a tool' })
  const input = picker.getByRole('combobox')
  const rows = picker.getByRole('option')
  const selected = picker.locator('[aria-selected=true]')
  const isFocused = () => input.evaluate(el => document.activeElement === el)
  const open = async (shortcut = '/') => {
    await keys.press(shortcut)
    await picker.waitFor()
    assert(await isFocused(), 'typing works as soon as the finder opens')
  }
  async function pick(text, label) {
    await input.fill(text)
    assert.equal(await selected.locator('span').textContent(), label)
    assert.equal(await selected.getAttribute('id'), await input.getAttribute('aria-activedescendant'))
    await keys.press('Enter')
    await picker.waitFor({ state: 'hidden' })
  }
  await open('Control+k')
  assert((await rows.count()) > 15)
  await shot('tools')
  await keys.press('ArrowUp')
  assert.equal(await selected.locator('span').textContent(), 'Share')
  await keys.press('ArrowDown')
  assert.equal(await selected.locator('span').textContent(), 'Crop')
  await input.fill('not a tool')
  assert.equal(await rows.count(), 0)
  await keys.press('Enter')
  assert(await picker.isVisible())
  await keys.press('Escape')
  await picker.waitFor({ state: 'hidden' })
  const title = page.getByRole('textbox', { name: 'Project name' })
  await title.focus()
  await keys.press('End')
  await keys.press('/')
  assert(!(await picker.isVisible()) && (await title.inputValue()).endsWith('/'))
  await keys.press('Backspace')
  await keys.press('Enter')
  await open()
  await pick('volume', 'Motion and audio')
  await page.locator('.ins-rail [aria-label="Motion and audio"][aria-pressed=true]').waitFor()
  await open('?')
  await pick('redact', 'Hide permanently on export')
  await button('Hide permanently on export').first().waitFor()
  await page.locator('.ins-rail [aria-label="Annotate"][aria-pressed=true]').waitFor()
  await open()
  await pick('static', 'Switch to Static')
  await page.locator('.sc-studio.static').waitFor()
  await size(360, 640)
  await click('Export options')
  await click('Find a tool')
  await picker.waitFor()
  assert.equal(await picker.getByRole('option', { name: 'Split clip' }).count(), 0)
  await input.fill('cu')
  await shot('tools-mobile')
  assert(
    await picker.evaluate(el => {
      const b = el.getBoundingClientRect()
      return (
        b.top >= 0 &&
        b.bottom <= innerHeight &&
        b.left >= 0 &&
        b.right <= innerWidth &&
        el.scrollWidth <= el.clientWidth
      )
    }),
  )
  await picker.getByRole('option', { name: 'Cursor', exact: true }).click()
  await page.locator('.show-inspector .ins-rail [aria-label="Cursor"][aria-pressed=true]').waitFor()
  await open()
  await pick('crop', 'Crop')
  await button('Cancel crop').waitFor()
  await keys.press('Escape')
  await button('Cancel crop').waitFor({ state: 'hidden' })
  console.log('Search aliases, keyboard focus, escape, mode-specific tools and compact inspector verified.')
})
