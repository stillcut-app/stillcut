import { destination, ensureArea, pngFits, viewport } from './bounds.js'

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const ownPage = chrome.runtime.getURL('popup.html')
let capturing = false,
  transferring = false

// No content scripts, background snapshots or listeners for browsing activity.
// The toolbar popup is the only sender accepted.
chrome.runtime.onMessage.addListener((request, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== ownPage) return false
  if (request?.action === 'capture') {
    if (capturing) {
      respond({ error: 'A capture is already in progress.' })
      return false
    }
    capturing = true
    capture(request)
      .then(
        result => respond(result),
        e => respond({ error: describe(e) }),
      )
      .finally(() => {
        capturing = false
      })
  } else if (request?.action === 'handoff') {
    if (transferring) {
      respond({ error: 'A transfer is already in progress.' })
      return false
    }
    transferring = true
    handoff(request)
      .then(
        () => respond({ ok: true }),
        e => respond({ error: describe(e) }),
      )
      .finally(() => {
        transferring = false
      })
  } else return false
  return true
})

class Notice extends Error {}
const describe = e =>
  e instanceof Notice ? e.message : 'Stillcut couldn’t complete that action. Reload the tab and try again.'

async function measure(tabId, documentId, position) {
  const target = documentId ? { tabId, documentIds: [documentId] } : { tabId }
  // Only viewport coordinates cross the isolated world boundary. No page
  // content, cookies, HTML, page scripts or network traffic are read.
  const [frame] = await chrome.scripting.executeScript({
    target,
    world: 'ISOLATED',
    func: restore => {
      if (restore) window.scrollTo({ left: restore.x, top: restore.y, behavior: 'instant' })
      return { x: window.scrollX, y: window.scrollY, w: window.innerWidth, h: window.innerHeight }
    },
    args: [position ?? null],
  })
  if (!frame?.result || !frame.documentId) throw new Notice('This page is unavailable for capture.')
  return { doc: frame.documentId, ...frame.result }
}

async function settle(tabId, documentId) {
  // Let layout settle, without waiting forever on slow web fonts or a
  // background tab. Only already requested resources are awaited.
  await chrome.scripting.executeScript({
    target: { tabId, documentIds: [documentId] },
    world: 'ISOLATED',
    func: async () => {
      await Promise.race([
        new Promise(resolve => setTimeout(resolve, 1000)),
        Promise.all([
          document.fonts.ready,
          new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
        ]),
      ])
    },
  })
}

async function capture({ tabId, kind, theme, size, width, height }) {
  if (!['full', 'visible'].includes(kind) || !['current', 'light', 'dark'].includes(theme)) {
    throw new Notice('Choose a capture area and appearance.')
  }
  let dimensions
  try {
    dimensions = viewport(size, width, height)
  } catch (e) {
    throw new Notice(e.message)
  }
  const [tab] = await chrome.tabs.query({ currentWindow: true, active: true })
  if (!tab || tab.id !== tabId || !/^https?:\/\//i.test(tab.url || '') || tab.pendingUrl) {
    throw new Notice('Open a regular website and click Stillcut in the toolbar.')
  }
  let original
  try {
    original = await measure(tabId)
  } catch {
    throw new Notice('The browser prevents capture here. Choose a regular website.')
  }
  const [w, h] = dimensions ?? [original.w, original.h]
  try {
    ensureArea(w, h)
  } catch (e) {
    throw new Notice(e.message)
  }
  const target = { tabId }
  const run = (method, params = {}) => chrome.debugger.sendCommand(target, method, params)
  try {
    await chrome.debugger.attach(target, '1.3')
  } catch {
    throw new Notice('Couldn’t open the capture session. Close DevTools on this tab, then try again.')
  }
  try {
    // Attach may briefly display a debugging notice and change the viewport.
    // Always use the selected dimensions, measured before attachment.
    await run('Emulation.setDeviceMetricsOverride', {
      width: w,
      height: h,
      mobile: false,
      deviceScaleFactor: 1,
    })
    if (theme !== 'current')
      await run('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] })
    await settle(tabId, original.doc)
    await pause(120)
    const page = await run('Page.getLayoutMetrics')
    const visible = page.cssVisualViewport
    const clip =
      kind === 'full'
        ? {
            x: 0,
            y: 0,
            width: Math.ceil(page.cssContentSize.width),
            height: Math.ceil(page.cssContentSize.height),
            scale: 1,
          }
        : {
            x: Math.floor(visible.pageX),
            y: Math.floor(visible.pageY),
            width: w,
            height: h,
            scale: 1,
          }
    try {
      ensureArea(clip.width, clip.height)
    } catch (e) {
      throw new Notice(e.message)
    }
    await measure(tabId, original.doc)
    const { data } = await run('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: kind === 'full',
      clip,
    })
    // If the original document navigated during capture, discard the result.
    await measure(tabId, original.doc)
    if (!pngFits(data)) throw new Notice('PNG is over 24 MB. Try Viewport or a smaller width.')
    return { png: data }
  } finally {
    // Do this in the worker. Dismissing the popup must not strand the
    // selected website in an emulated display or theme.
    if (theme !== 'current') await run('Emulation.setEmulatedMedia', { features: [] }).catch(() => {})
    await run('Emulation.clearDeviceMetricsOverride').catch(() => {})
    await chrome.debugger.detach(target).catch(() => {})
    await pause(80)
    await measure(tabId, original.doc, { x: original.x, y: original.y }).catch(() => {})
  }
}

async function ready(tabId, url) {
  const until = Date.now() + 15000
  while (Date.now() < until) {
    const tab = await chrome.tabs.get(tabId)
    if (!tab.pendingUrl && tab.status === 'complete' && tab.url !== 'about:blank') {
      if (tab.url !== url)
        throw new Notice('The server redirected the editor. Your image stayed in Stillcut.')
      return
    }
    await pause(150)
  }
  throw new Notice('The editor didn’t load. Check your server address.')
}

async function handoff({ server, png, release }) {
  let site
  try {
    site = destination(server)
  } catch (e) {
    throw new Notice(e.message)
  }
  const permission = { origins: [site.permission] }
  if (!(await chrome.permissions.contains(permission)))
    throw new Notice('Allow temporary access to your editor to send the PNG.')
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), b =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  const url = site.origin + '/app?import=extension#' + nonce
  let opened,
    accepted = false
  try {
    if (!pngFits(png)) throw new Notice('Take a new screenshot before opening the editor.')
    // Keep the popup open if the destination is unavailable, so the user can
    // still save their PNG. No image bytes are included in the URL or an HTTP request.
    opened = await chrome.tabs.create({ url, active: false })
    await ready(opened.id, url)
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: opened.id },
      world: 'ISOLATED',
      func: async (expected, token, payload) => {
        if (location.href !== expected || window !== window.top) return false
        // Avoid allocating an intermediate array with one JS number per byte.
        let bytes
        if (typeof Uint8Array.fromBase64 === 'function') bytes = Uint8Array.fromBase64(payload)
        else {
          const raw = atob(payload)
          bytes = new Uint8Array(raw.length)
          for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
        }
        const file = new Blob([bytes], { type: 'image/png' })
        return new Promise(resolve => {
          const finish = accepted => {
            clearInterval(timer)
            clearTimeout(timeout)
            window.removeEventListener('message', onMessage)
            resolve(accepted)
          }
          function onMessage(event) {
            if (
              event.source === window &&
              event.origin === location.origin &&
              event.data?.type === 'stillcut-extension-received-v1' &&
              event.data?.nonce === token
            )
              finish(true)
          }
          function send() {
            if (location.href !== expected) {
              finish(false)
              return
            }
            window.postMessage({ type: 'stillcut-extension-v1', nonce: token, file }, location.origin)
          }
          const timer = setInterval(send, 600)
          const timeout = setTimeout(() => finish(false), 30000)
          window.addEventListener('message', onMessage)
          send()
        })
      },
      args: [url, nonce, png],
    })
    if (!frame?.result)
      throw new Notice('Your server didn’t confirm the import. Save the PNG or update Stillcut.')
    accepted = true
  } catch (error) {
    if (error instanceof Notice) throw error
    throw new Notice('Couldn’t open the editor. Check the address and whether your server is running.')
  } finally {
    // Never leave an abandoned import waiting in the background. Preserve
    // any tab the user has brought forward or navigated elsewhere.
    if (opened?.id && !accepted) {
      const tab = await chrome.tabs.get(opened.id).catch(() => null)
      if (tab && !tab.active && tab.url === url && !tab.pendingUrl) {
        await chrome.tabs.remove(opened.id).catch(() => {})
      }
    }
    if (release) await chrome.permissions.remove(permission).catch(() => {})
    if (opened?.id && accepted) await chrome.tabs.update(opened.id, { active: true }).catch(() => {})
  }
}
