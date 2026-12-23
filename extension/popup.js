import { destination, viewport } from './bounds.js'

const el = id => document.getElementById(id)
const setup = el('setup'),
  result = el('result'),
  capture = el('capture'),
  open = el('open')
const tab = chrome.tabs.query({ currentWindow: true, active: true }).then(tabs => tabs[0]?.id)
let png
function message(text = '') {
  el('error').textContent = text
  el('error').hidden = !text
}
function kind() {
  el('custom').hidden = el('size').value !== 'custom'
  for (const field of ['width', 'height']) el(field).disabled = el('custom').hidden
}
function showSetup() {
  message()
  png = undefined
  el('save').removeAttribute('href')
  el('shot').removeAttribute('src')
  el('status').textContent = 'Web capture'
  result.hidden = true
  setup.hidden = false
  capture.focus()
}
el('size').addEventListener('change', kind)
kind()
el('again').addEventListener('click', showSetup)
let editorOrigin
try {
  editorOrigin = localStorage.getItem('editor-origin')
} catch {
  /* Storage is optional. */
}
el('server').value = editorOrigin || 'http://127.0.0.1:4123'
setup.addEventListener('submit', async e => {
  e.preventDefault()
  if (capture.disabled) return
  message()
  const data = new FormData(setup)
  const size = el('size').value,
    width = el('width').valueAsNumber,
    height = el('height').valueAsNumber
  try {
    viewport(size, width, height)
  } catch (e) {
    message(e.message)
    return
  }
  const controls = [...setup.querySelectorAll('fieldset,select,input[type=number]')]
  for (const item of controls) item.disabled = true
  capture.disabled = true
  setup.setAttribute('aria-busy', 'true')
  capture.querySelector('span').textContent = 'Capturing…'
  try {
    const reply = await chrome.runtime.sendMessage({
      action: 'capture',
      tabId: await tab,
      kind: data.get('area'),
      theme: data.get('theme'),
      size,
      width,
      height,
    })
    if (reply?.error) {
      message(reply.error)
      return
    }
    png = reply.png
    el('shot').src = 'data:image/png;base64,' + png
    await el('shot').decode()
    el('status').textContent = el('shot').naturalWidth + ' × ' + el('shot').naturalHeight
    el('save').download = 'Stillcut ' + new Date().toISOString().replaceAll(':', '-').slice(0, 19) + '.png'
    el('save').href = el('shot').src
    setup.hidden = true
    result.hidden = false
    el('save').focus()
  } catch {
    png = undefined
    el('shot').removeAttribute('src')
    message('Couldn’t render the page. Try a smaller size.')
  } finally {
    for (const item of controls) item.disabled = false
    kind()
    setup.removeAttribute('aria-busy')
    capture.disabled = false
    capture.querySelector('span').textContent = 'Capture tab'
  }
})

let existing = []
async function readGrants() {
  existing = (await chrome.permissions.getAll()).origins || []
}
void readGrants()
el('editor').addEventListener('submit', async e => {
  e.preventDefault()
  if (open.disabled || !png) return
  message()
  let site
  try {
    site = destination(el('server').value)
  } catch (error) {
    message(error.message)
    return
  }
  const permission = { origins: [site.permission] }
  const temporary = !existing.includes(site.permission)
  open.disabled = true
  el('server').readOnly = true
  el('again').disabled = true
  open.textContent = 'Opening…'
  try {
    const granted = !temporary || (await chrome.permissions.request(permission))
    if (!granted) {
      message('Access wasn’t granted. You can still save the PNG.')
      return
    }
    try {
      localStorage.setItem('editor-origin', site.origin)
    } catch {
      /* No saved address this session. */
    }
    const result = await chrome.runtime.sendMessage({
      action: 'handoff',
      server: site.origin,
      png,
      release: temporary,
    })
    if (result?.error) message(result.error)
    else if (result?.ok) window.close()
  } catch {
    if (temporary) await chrome.permissions.remove(permission).catch(() => {})
    message('Couldn’t open the editor. Save the PNG or retry.')
  } finally {
    void readGrants()
    open.disabled = false
    el('server').readOnly = false
    el('again').disabled = false
    open.textContent = 'Open in editor'
  }
})
