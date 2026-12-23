// Only embedded into an unprivileged hidden app. The copy_link command is
// intentionally absent, so check the visible fallback link field instead.
const { invoke } = window.__TAURI_INTERNALS__
const request = (path, data) => invoke('api', { path, method: 'POST', body: JSON.stringify(data) })
const $ = sel => document.querySelector(sel)
const steps = []
const uploads = []
const fail = message => {
  throw new Error(message)
}
async function wait(read, label) {
  const limit = performance.now() + 40000
  while (performance.now() < limit) {
    if (window.stillcutSmokeErrors.length) fail(window.stillcutSmokeErrors.join(' | '))
    if ($('[role=alert]')?.textContent?.trim()) fail($('[role=alert]').textContent.slice(0, 200))
    const result = read()
    if (result) return result
    await new Promise(resolve => setTimeout(resolve, 35))
  }
  fail('Waiting for ' + label)
}
async function click(selector, label) {
  const control = await wait(
    () =>
      [...document.querySelectorAll(selector)].find(
        el => !el.disabled && (!label || el.textContent.trim() === label),
      ),
    label || selector,
  )
  control.click()
}
async function choose(label, value) {
  const select = await wait(() => $('dialog[open] select[aria-label="' + label + '"]'), label)
  select.value = value
  if (select.value !== value) fail('Missing option ' + value)
  select.dispatchEvent(new Event('change', { bubbles: true }))
}
async function step(name) {
  await invoke('smoke_status')
  steps.push(name)
  await request('/api/progress', name)
}
async function share(motion) {
  await click('[aria-label="Export options"]')
  await click('.st-menu button', 'Create share link')
  await choose('Resolution', '720')
  if (motion) await choose('Frame rate', '24')
  await click('dialog[open] button', 'Continue')
  await choose('Link expiry', '3600')
  if (motion) await click('dialog[open] [aria-label="Allow feedback"]')
  await step(motion ? 'Rendered motion' : 'Rendered still')
  await click('dialog[open] button', 'Upload and copy link')
  const link = await wait(() => $('dialog[open] input[aria-label="Copy link value"]')?.value, 'public link')
  // The recorder talks to a local proxy, but shared links must use the
  // configured public origin. Check the entire URL against Axum in the parent.
  if (new URL(link).origin === (await invoke('server'))) fail('Leaked the API proxy in a public link')
  uploads.push(link)
  if (motion) {
    const movie = await wait(() => $('dialog[open] .publish-thumb video'), 'MP4 player')
    await wait(() => movie.readyState >= 1 || movie.error, 'video metadata')
    if (movie.error) fail(movie.error.message)
    if (Math.abs(movie.duration - 5) > 0.1) fail('Incorrect duration')
    // WKWebView can deliver metadata before the first byte range is seekable,
    // especially for a hidden, paused player that only requested a poster.
    movie.muted = true
    movie.preload = 'auto'
    await wait(() => movie.seekable.length && movie.seekable.end(0) > 3.5, 'seekable segment')
    movie.currentTime = 3.5
    try {
      await wait(
        () => movie.readyState >= 2 && !movie.seeking && Math.abs(movie.currentTime - 3.5) < 0.2,
        'decoded video frame',
      )
    } catch (e) {
      fail(
        String(e) +
          ' at ' +
          movie.currentTime +
          's, readyState=' +
          movie.readyState +
          ', seeking=' +
          movie.seeking +
          ', error=' +
          movie.error?.message,
      )
    }
  } else {
    await wait(() => $('dialog[open] .publish-thumb img')?.naturalWidth > 0, 'preview image')
  }
  await step(motion ? 'Read uploaded MP4 and sought to 3.5s' : 'Loaded uploaded image preview')
  await click('dialog[open] button', 'Done')
  await wait(() => !$('dialog[open]'), 'dismissed sharing')
}
// The isolated Mac build substitutes an animated window owned by this
// process for the picker. It cannot record a display or write to the system
// clipboard. This opt-in belongs to an ephemeral profile and local server.
async function recordAndShare() {
  const origin = await invoke('server')
  if (!/^http:\/\/127\.0\.0\.1:[0-9]+\/?$/.test(origin)) fail('Expected a local test service')
  await click('.lib-top button[title="Open recorder"]')
  await click('.cr-segment button', 'Record')
  await wait(() => $('.cr-primary')?.textContent.includes('Record '), 'record tab')
  if (!$('.cr-sources [aria-pressed="true"]')?.textContent.includes('Display')) {
    await click('.cr-sources button', 'Display')
  }
  const enabled = () => $('.cr-launch [aria-label="Auto-upload"]')?.getAttribute('aria-checked')
  if (enabled() !== 'false') fail('Unexpected auto-upload consent')
  await click('.cr-launch [aria-label="Auto-upload"]')
  await click('dialog[open] button', 'Enable auto-upload')
  await wait(() => !$('dialog[open]') && enabled() === 'true', 'local auto-upload consent')
  await click('.cr-primary')
  await wait(
    () => Number($('.cr-native-timer [aria-label="Recording time"]')?.textContent.split(':').pop()) >= 2,
    'recording the test panel',
  )
  const clips = () => document.querySelectorAll('.tl-video-lane [data-track="clips"]').length
  // Hold just this take's first asset URL. The replacement must decode the
  // real recording through the one-file reader, with the upload still live.
  const proto = HTMLMediaElement.prototype
  const src = Object.getOwnPropertyDescriptor(proto, 'src')
  let stalled = false
  let reader
  Object.defineProperty(proto, 'src', {
    ...src,
    set(value) {
      if (this instanceof HTMLVideoElement && !stalled && value.startsWith('asset:')) {
        stalled = true
        return
      }
      if (stalled && value.startsWith('http://127.0.0.1:')) reader = value
      src.set.call(this, value)
    },
  })
  try {
    await invoke('smoke_recording_action', { pause: false })
    await wait(() => $('.sc-studio.motion .sc-timeline') && clips() === 1, 'editor after Stop')
    if (!stalled || !reader) fail('Did not recover from the stalled local asset')
  } finally {
    Object.defineProperty(proto, 'src', src)
  }
  await click('.tl-video-lane [data-track="clips"]')
  await click('.tl-tools [aria-label="Split clip (S)"]')
  await wait(() => clips() === 2, 'split auto-uploaded recording')
  const link = await wait(() => $('.sc-recording-link input')?.value, 'inline recording link')
  if ($('dialog[open]') || clips() !== 2) fail('Upload interrupted editing')
  uploads.push(link)
  await click('.sc-recording-link button[aria-label="Dismiss recording link"]')
  await click('.tl-tools [aria-label="Undo"]')
  await wait(() => clips() === 1, 'undo after upload')
  await click('.st-actions button[title="Save and close"]')
  await click('.lib-top [aria-label="Library section"] button', 'Shared')
  await wait(() => document.querySelectorAll('.files .file').length === 3, 'exactly one new upload')
  const open = await fetch(reader, { method: 'HEAD' }).then(
    response => response.ok,
    () => false,
  )
  if (open) fail('Playback reader remained available after Done')
  await step('Recovered a stalled local video and closed its temporary reader on Done')
  await step('Recorded the test window, split the clip and undid the edit after automatic upload')
}
try {
  await invoke('smoke_status')
  await click('.sc-onboarding button', 'Skip')
  await click('.cr-head [aria-label="Library"]')
  await click('.lib-empty button', 'Try the sample project')
  await wait(() => $('.sc-studio.motion .sc-timeline'), 'motion editor')
  await share(true)
  await click('.st-mode button, .sc-studio header button', 'Static')
  await wait(() => !$('.sc-timeline'), 'static editor')
  await share(false)
  await click('.st-actions button[title="Save and close"]')
  await click('.lib-top [aria-label="Library section"] button', 'Shared')
  await wait(() => document.querySelectorAll('.files .file').length === 2, 'two uploaded captures')
  await step('Reopened real server library with two captures')
  if (/Mac/.test(navigator.platform)) await recordAndShare()
  await request('/api/result', { ok: true, steps, uploads })
} catch (e) {
  await request('/api/result', {
    ok: false,
    error: String(e),
    steps,
    view: document.body.innerText.slice(-390),
  })
}
