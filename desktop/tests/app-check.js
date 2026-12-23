// No imports from web/src. Check the same DOM and saved project a user sees.
const { invoke, convertFileSrc } = window.__TAURI_INTERNALS__
const request = (path, value) => invoke('api', { path, method: 'POST', body: JSON.stringify(value) })
const $ = selector => document.querySelector(selector)
const all = selector => Array.from(document.querySelectorAll(selector))
const errors = window.stillcutSmokeErrors
const title = 'Stillcut desktop check'
const projectCard = '.file-image[aria-label^="Open ' + title + '"]'
const key = 'stillcut-smoke-progress'
const saved = sessionStorage.getItem(key)
const steps = saved ? JSON.parse(saved) : []
const count = () => all('.tl-video-lane [data-track="clips"]').length
function assert(value, label) {
  if (!value) throw new Error(label)
}
function check() {
  assert(Array.isArray(errors), 'The browser guard did not initialize')
  assert(errors.length === 0, errors.join(' | '))
  const warning = $('.studio-alert,.studio-load [role=alert],.toast.is-error,.cr-message')
  assert(!warning, warning?.textContent?.trim().slice(0, 240))
}
async function wait(read, label) {
  const start = performance.now()
  let wake = start,
    gap = 0,
    polls = 0
  for (;;) {
    check()
    const result = read()
    if (result) return result
    // macOS may coalesce timers in an invisible window. Check the actual
    // state on wake before deciding a deadline has been missed.
    const now = performance.now()
    gap = Math.max(gap, now - wake)
    if (now - start >= 16500) {
      throw new Error(
        'Timed out waiting for ' +
          label +
          ' after ' +
          Math.round(now - start) +
          ' ms (' +
          polls +
          ' polls, longest gap ' +
          Math.round(gap) +
          ' ms)',
      )
    }
    polls++
    wake = now
    await new Promise(resolve => setTimeout(resolve, 35))
  }
}
async function click(selector, label) {
  const result = await wait(
    () => all(selector).find(el => !el.disabled && (!label || el.textContent.trim() === label)),
    label || selector,
  )
  result.click()
}
async function choose(selector, value) {
  const select = await wait(() => $(selector), selector)
  select.value = value
  assert(select.value === value, 'Missing option ' + value)
  select.dispatchEvent(new Event('change', { bubbles: true }))
}
async function step(name) {
  check()
  const [width, height] = await invoke('smoke_status')
  assert(width > 0 && height > 0, 'Missing webview size')
  const description = name + ' [' + width + '×' + height + ']'
  steps.push(description)
  await request('/api/progress', description)
}
let naturalLights
async function verifyControls(mode) {
  const studio = mode === 'editor'
  const mac = /Mac/.test(navigator.platform)
  let report
  for (let attempt = 0; attempt < 22; attempt++) {
    const probes = []
    if (studio && mac) {
      const header = $('.sc-studio.native-mac .st-header')
      assert(header && !header.querySelector('.st-mac-dots'), 'Expected native titlebar controls')
      assert(Math.abs(header.getBoundingClientRect().height - 60) <= 1, 'Studio titlebar height')
      const buttons = all('.st-header button, .st-header input')
      for (const el of buttons) {
        const { x, y, width, height } = el.getBoundingClientRect()
        if (width <= 2 || height <= 2 || y > 60) continue
        const point = [x + width / 2, y + height / 2]
        if (!el.contains(document.elementFromPoint(...point))) continue
        assert(x >= 85, 'A web control intrudes into the traffic lights')
        probes.push(point, [point[0], y + 4], [point[0], y + height - 4])
      }
      assert(probes.length >= 12, 'Missing studio header hit areas')
    }
    report = await invoke('smoke_titlebar', { probes })
    if (!mac && report === null) return
    assert(report, 'Missing native AppKit probe')
    const { buttons, blocked, enabled, pending } = report
    const inside = buttons.every(
      b =>
        b.enabled &&
        b.attached &&
        !b.hidden &&
        b.hit &&
        b.w > 8 &&
        b.h > 8 &&
        b.x >= b.w / 2 &&
        b.y >= b.h / 2 &&
        (!studio || b.x + b.w / 2 <= 86),
    )
    const separate = buttons.every(
      (b, i) => !i || b.x - buttons[i - 1].x >= (b.w + buttons[i - 1].w) / 2 - 0.5,
    )
    const centered = studio
      ? Math.abs((buttons[0].x + buttons[2].x) / 2 - 43) <= 1 && buttons.every(b => Math.abs(b.y - 30) <= 1)
      : !naturalLights ||
        buttons.every(
          (b, i) => Math.abs(b.x - naturalLights[i].x) <= 1 && Math.abs(b.y - naturalLights[i].y) <= 1,
        )
    if (!pending && report.mode === mode && enabled && inside && separate && centered && !blocked.length) {
      if (!studio) naturalLights = buttons
      if (studio)
        await step(
          'AppKit close, minimize and zoom hit targets at ' +
            buttons.map(b => b.x + ',' + b.y).join(' / ') +
            ' and ' +
            probes.length +
            ' web header points',
        )
      return
    }
    await new Promise(resolve => setTimeout(resolve, 55))
  }
  throw new Error('AppKit ' + mode + ' controls ' + JSON.stringify(report))
}
async function recorder() {
  if (!saved) {
    await wait(() => $('.sc-onboarding[data-step="welcome"]'), 'first launch guide')
    await click('.sc-onboarding button', 'Get started')
    await wait(() => $('.sc-onboarding[data-step="permissions"]'), 'permissions')
    const before = await invoke('permission_status')
    assert(before.screen !== 'granted' && before.camera !== 'granted', 'No permission before a click')
    await click('.sc-onboarding button[aria-label="Allow screen recording"]')
    await wait(() => !$('.sc-onboarding button[aria-label="Allow screen recording"]'), 'screen granted')
    const after = await invoke('permission_status')
    assert(
      after.screen === 'granted' && after.microphone !== 'granted' && after.camera !== 'granted',
      'Only screen access requested',
    )
    await click('.sc-onboarding button', 'Continue')
    await click('.sc-onboarding button', 'Open recorder')
    await step('first launch, isolated screen permission and optional inputs skipped')
  }
  await wait(() => $('.sc-recorder.cr-desktop .cr-launch'), 'desktop recorder')
  // On reload the previous library size can outlive the new recorder DOM.
  // Wait for the native resize and its WebView layout before measuring.
  await wait(
    () => innerWidth >= 300 && innerWidth <= 420 && innerHeight >= 280 && innerHeight <= 536,
    'compact recorder content',
  )
  assert(localStorage.getItem('stillcut-setup-v1') === 'done', 'Saved setup completion')
  await wait(() => $('.cr-brand img')?.naturalWidth, 'Stillcut logo')
  assert($('.cr-brand').textContent.trim() === 'Stillcut', 'Recorder brand')
  assert($('.cr-head[data-tauri-drag-region]'), 'Draggable launcher header')
  assert($('.cr-primary').textContent.includes('Select area'), 'Area capture default')
  assert(document.documentElement.classList.contains('desktop'), 'Unexpected web entry point')
  const [width, height] = await invoke('smoke_status')
  assert(width <= 420 && height <= 536, 'Compact launcher geometry')
  await verifyControls('launcher')
  const bounds = $('.cr-primary').getBoundingClientRect()
  assert(
    bounds.width > 140 && bounds.bottom <= innerHeight + 1,
    'Primary action does not fit ' + JSON.stringify(bounds),
  )
  await click('.cr-segment button', 'Record')
  await wait(() => $('.cr-primary')?.textContent.includes('Record '), 'record tab')
  if (!saved) {
    await click('.cr-more[aria-label^="Recording options"]')
    await choose('.cr-panel select[aria-label="Resolution"]', '720')
    await choose('.cr-panel select[aria-label="Frame rate"]', '24')
    await click('.cr-panel .cr-primary', 'Done')
  }
  await wait(() => $('.cr-more[aria-label^="Recording options, 720p 24 fps"]'), 'recording settings')
  await click('.cr-segment button', 'Screenshot')
  await wait(() => $('.cr-primary')?.textContent.includes('Select area'), 'screenshot tab')
  await step(saved ? 'recorder preferences after reload' : 'compact recorder, mode switch and preferences')
  await click('.cr-head [aria-label="Library"]')
  await wait(() => $('.sc-workspace .lib-body h1')?.textContent === 'Your projects', 'local library')
  await wait(() => innerWidth > 650, 'library layout')
}
async function editor(clipCount) {
  await wait(
    () => $('.sc-studio.motion .sc-timeline') && count() === clipCount,
    'sample editor with ' + clipCount + ' clips',
  )
  assert($('.st-art canvas[aria-label="Project preview"]'), 'Project preview')
  assert(all('.tl-motion-lane [data-track="zooms"]').length === 2, 'Two zoom segments')
  assert(all('.tl-caption-lane [data-track="captions"]').length === 1, 'One caption')
  await wait(() => $('.tl-video-lane')?.clientWidth > 620, 'desktop timeline layout')
  await verifyControls('editor')
  return $('input[aria-label="Project name"]')
}
async function closeEditor() {
  await click('.st-actions button[title="Save and close"]', 'Done')
  const card = await wait(() => $(projectCard), 'saved project card')
  await verifyControls('workspace')
  assert(
    card.querySelector('.file-duration')?.textContent.trim() === '0:05',
    'Five-second edited project card',
  )
  await request('/api/check-local', {})
}
async function checkDatabase() {
  const read = req =>
    new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  const db = await read(indexedDB.open('stillcut-projects'))
  try {
    const tx = db.transaction(['list', 'source', 'document'], 'readonly')
    const [meta, source, state] = await Promise.all(
      ['list', 'source', 'document'].map(name => read(tx.objectStore(name).getAll())),
    )
    assert(meta.length === 1 && meta[0].title === title, 'Persisted project metadata')
    assert(source.length === 1, 'One local source')
    const path = source[0].replaceAll('\\', '/')
    assert(
      /\/app\.stillcut\.bridge[0-9a-f]{24}\/projects\/[a-zA-Z0-9_-]{22}\.jpe?g$/.test(path),
      'Source in isolated projects directory',
    )
    const response = await fetch(convertFileSrc(source[0]), { method: 'HEAD' })
    assert(response.ok && Number(response.headers.get('Content-Length')) > 1024, 'Readable pinned sample')
    assert(
      state.length === 1 && state[0].mode === 'motion' && state[0].doc.clips.length === 3,
      'Persisted timeline',
    )
  } finally {
    db.close()
  }
}
async function motionAndLocalTools() {
  const head = $('.tl-head')
  await click('[aria-label="Play (Space)"]')
  await wait(() => $('[aria-label="Pause (Space)"]'), 'playing')
  const values = []
  const start = performance.now()
  let animation = head.getAnimations().length
  const initial = head.getAttribute('aria-valuenow')
  await new Promise(resolve => {
    let frame
    const end = setTimeout(() => {
      cancelAnimationFrame(frame)
      resolve()
    }, 1200)
    const tick = () => {
      if (performance.now() - start > 1100) {
        clearTimeout(end)
        resolve()
        return
      }
      values.push(head.getBoundingClientRect().left)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
  })
  animation = Math.max(animation, head.getAnimations().length)
  const during = head.getAttribute('aria-valuenow')
  if ($('[aria-label="Pause (Space)"]')) await click('[aria-label="Pause (Space)"]')
  await wait(() => head.getAnimations().length === 0, 'stopped playback clock')
  const changes = values.slice(1).filter((x, i) => x > values[i]).length
  assert(
    animation > 0 || changes > 2,
    'No playback animation ' +
      JSON.stringify({
        initial,
        during,
        attached: head.isConnected,
        frames: values.length,
        visibility: document.visibilityState,
      }),
  )
  if (values.length > 12)
    assert(changes / (values.length - 1) > 0.86, 'Frozen frames during desktop playback')
  await step(
    values.length > 2
      ? 'playhead moved on ' + changes + '/' + (values.length - 1) + ' hidden display intervals'
      : 'WebKit committed playhead animation, display callbacks suspended while hidden',
  )
  await click('.ins-rail [aria-label="Background"]')
  await click('button.wp-more')
  await wait(
    () => $('.wp-sheet .wp-grid') || (!$('.wp-sheet .wp-pending') && $('.wp-sheet .sub')),
    'wallpaper list',
  )
  if ($('.wp-sheet .wp-grid')) {
    const tile = await wait(
      () =>
        all('.wp-sheet .wp-tile').find(
          el =>
            !el.disabled &&
            !el.hasAttribute('data-download') &&
            el.getAttribute('aria-pressed') !== 'true' &&
            el.querySelector('img')?.naturalWidth,
        ),
      'stock wallpaper thumbnail',
    )
    const selectedAt = performance.now()
    tile.click()
    await wait(() => {
      const error = $('.wp-sheet [role=alert]')
      assert(!error, error?.textContent)
      return !$('.wp-sheet') && $('.fill-label[aria-label="Wallpaper"][aria-pressed=true]')
    }, 'installed wallpaper applied')
    const elapsed = Math.round(performance.now() - selectedAt)
    await click('.tl-tools [aria-label="Undo"]')
    await wait(() => $('button.wp-more'), 'original wallpaper restored')
    await step('stock wallpaper selection and undo (applied in ' + elapsed + ' ms)')
  } else await click('.wp-sheet [aria-label="Close"]')
  if (/Mac/.test(navigator.platform)) {
    await click('.st-top button, .sc-studio button', 'Static')
    await click('button[aria-label="Read text"]')
    const text = await wait(() => $('textarea[aria-label="Recognized text"]')?.value, 'Vision OCR result')
    assert(
      /Dolomites|Offtrail|Explore|Veneto|Belluno/i.test(text),
      'The local image text did not match the sample project',
    )
    await click('.st-reading button[aria-label="Close"]')
    await click('.sc-studio button', 'Motion')
    await wait(() => $('.tl-head'), 'returned to motion')
    await step('Apple Vision text extraction on flattened demo')
  }
}
async function firstVisit() {
  await step('empty project library')
  if (/Mac/.test(navigator.platform)) {
    await invoke('smoke_pin')
    await step('hidden native pin loaded a synthetic PNG and released its private image')
  }
  await click('.lib-empty button', 'Try the sample project')
  const input = await editor(2)
  assert(input.value === 'Dolomites walkthrough', 'Original sample title')
  await step('sample motion editor')
  await motionAndLocalTools()
  await click('.tl-video-lane [data-id="take-2"]')
  await wait(() => Number($('.tl-head')?.getAttribute('aria-valuenow')) === 3.75, 'playhead on second clip')
  await click('.tl-tools [aria-label="Split clip (S)"]')
  await wait(() => count() === 3, 'split clip')
  await click('.tl-tools [aria-label="Undo"]')
  await wait(() => count() === 2, 'undo split')
  await click('.tl-tools [aria-label="Redo"]')
  await wait(() => count() === 3, 'redo split')
  await step('seek, split, undo and redo')
  const typeName = text => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  input.focus({ preventScroll: true })
  typeName(title.slice(0, 3))
  await new Promise(resolve => setTimeout(resolve, 0))
  assert(input.value === title.slice(0, 3), 'The edited title was not accepted')
  // Send the same close event as the OS immediately, before the 660 ms
  // autosave. The isolated host acknowledges without hiding its test surface.
  // GTK input can arrive in the renderer after the native shortcut.
  const requested = invoke('smoke_close_editor')
  await new Promise(resolve => setTimeout(resolve, 20))
  typeName(title)
  await requested
  assert(input.value === title, 'Close interrupted the pending input')
  await checkDatabase()
  await step('native close saved the last edit before acknowledgement')
  await closeEditor()
  await checkDatabase()
  await step('renamed and saved with Done')
  await click('.lib-top [aria-label="Library section"] button', 'Shared')
  await wait(
    () =>
      $('.lib-caption .sub')?.textContent.includes('127.0.0.1') &&
      $('.lib-empty h2')?.textContent === 'No shared links yet',
    'connected empty library',
  )
  await step('saved project stays local')
  sessionStorage.setItem(key, JSON.stringify(steps))
  location.reload()
}
async function revisit() {
  await click(projectCard)
  const input = await editor(3)
  assert(input.value === title, 'The edited title was not restored')
  assert($('.tl-video-lane [aria-label="Image 3 · 1.25s 1×"]'), 'The last split was not restored')
  await step('reopened local source and edits from IndexedDB')
  const setTitle = text => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  setTitle('Immediate switch')
  await invoke('smoke_library_action')
  const updatedCard = '.file-image[aria-label="Open Immediate switch 0:05"]'
  await wait(() => $(updatedCard), 'tray switch saves dirty editor')
  await click(updatedCard)
  const updated = await editor(3)
  assert(updated.value === 'Immediate switch', 'Tray action saved the latest title')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(updated, title)
  updated.dispatchEvent(new Event('input', { bubbles: true }))
  await closeEditor()
  await step('saved an active edit through a tray action')
  await click('.lib-top [aria-label="Settings"]')
  await choose('dialog[open] select[aria-label="Appearance"]', 'dark')
  await wait(
    () => document.documentElement.dataset.theme === 'dark' && localStorage.getItem('sc-theme') === 'dark',
    'dark appearance',
  )
  await click('dialog[open] button', 'Server')
  const server = await wait(() => $('dialog[open] input[type="url"]'), 'server panel')
  assert(server.value === (await invoke('server')), 'Settings address disagrees with the desktop client')
  await wait(() => $('dialog[open] .server-state'), 'connected session')
  await click('.settings-news')
  await wait(() => $('.rn-entry h3')?.textContent === 'Sample host news', 'host changelog')
  await click('.rn-current button', 'Check now')
  await click('.rn-current button', 'Review update')
  await wait(() => $('.rn-confirm')?.textContent.includes('99.0.0'), 'review update')
  await click('.rn-confirm button', 'Cancel')
  await step('server notices and simulated update review with no installer')
  await click('dialog[open] button[aria-label="Close"]')
  await wait(() => !$('dialog[open]'), 'closed settings')
  await step('Settings, appearance and connected address')
  await click('.lib-top [aria-label="Settings"]')
  await click('dialog[open] button', 'Review setup')
  await click('.sc-onboarding button', 'Skip')
  await wait(() => $('.cr-launch'), 'dismissed reopened guide')
  await step('review setup from Settings and skip')
  if (/Mac/.test(navigator.platform)) {
    // The smoke identity maps screenshot exclusively to its own hidden orange
    // test surface. Exercise the real launcher → region picker → editor.
    await click('.cr-segment button', 'Screenshot')
    await wait(() => $('.cr-primary')?.textContent.includes('Select area'), 'ready for own-window test')
    await click('.cr-primary')
    await click('.sc-region button[aria-label="Select all"]')
    await click('.sc-region button[aria-label="Copy image"]')
    await wait(() => document.body.textContent.includes('Image copied'), 'private pasteboard verification')
    await wait(() => $('.cr-primary')?.textContent.includes('Select area'), 'recorder after copying')
    await step('Select all to private macOS pasteboard with exact PNG readback')
    await click('.cr-primary')
    await click('.sc-region button[aria-label="Select all"]')
    const edit = await wait(
      () =>
        $('.sc-region button[aria-label="Edit"]') ||
        all('.sc-region-primary').find(el => el.textContent.trim() === 'Edit'),
      'edit private frame',
    )
    edit.click()
    await wait(() => {
      const canvas = $('.st-art canvas[aria-label="Project preview"]')
      if (!canvas || canvas.width < 10) return false
      const [r, g, b, a] = canvas
        .getContext('2d')
        .getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
      return r > 199 && g < 155 && b < 90 && a === 255
    }, 'verified orange screenshot in editor')
    await step('real ScreenCaptureKit app-owned frame through Select area and Edit')
    await click('.st-actions button[title="Save and close"]', 'Done')
    await click('.lib-top button[title="Open recorder"]')
    await click('.cr-segment button', 'Record')
    await wait(() => $('.cr-primary')?.textContent.includes('Record '), 'record tab after still')
    if (!$('.cr-sources [aria-pressed="true"]')?.textContent.includes('Display')) {
      await click('.cr-sources button', 'Display')
    }
    await click('.cr-primary')
    await wait(() => $('.cr-picker-countdown'), 'countdown after selecting our own test panel')
    assert(!$('.cr-native-timer'), 'No live timer until the video writer starts')
    const timer = () =>
      Number($('.cr-native-timer [aria-label="Recording time"]')?.textContent.split(':').pop())
    await wait(() => timer() >= 1, 'live second')
    await step('post-selection countdown and confirmed live timer')
    await invoke('smoke_recording_action', { pause: true })
    const paused = await wait(() => $('.cr-native-timer [aria-label="Recording paused"]'), 'menu pause')
    const seconds = Number(paused.textContent.split(':').pop())
    await invoke('smoke_recording_action', { pause: true })
    await wait(() => timer() > seconds, 'menu resume and live timer advancing')
    await step('menu pause and resume with the same window filter')
    const stoppedAt = performance.now()
    // Same action as Stop in the menu bar, with the control window hidden.
    await invoke('smoke_recording_action', { pause: false })
    try {
      await wait(() => $('.sc-studio.motion .sc-timeline') && count() === 1, 'Stop opens the motion editor')
    } catch (e) {
      const state = {
        clips: count(),
        decoder: window.stillcutSmokeMedia,
        hidden: document.hidden,
        studio: $('.sc-studio')?.className,
        recorder: $('.sc-recorder')?.innerText?.slice(0, 130),
        notice: $('.toast,.studio-load,.sc-dialog[open]')?.innerText?.slice(0, 130),
      }
      throw new Error(e.message + ' ' + JSON.stringify(state))
    }
    await wait(() => $('.tl-video-lane')?.clientWidth > 620, 'recorded video editor dimensions')
    await verifyControls('editor')
    let sample
    try {
      await wait(() => {
        const canvas = $('.st-art canvas[aria-label="Project preview"]')
        if (!canvas || canvas.width < 10) return false
        const [r, g, b, a] = canvas
          .getContext('2d')
          .getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
        sample = [canvas.width, canvas.height, r, g, b, a]
        return a === 255 && Math.max(r, g, b) - Math.min(r, g, b) > 80
      }, 'first rendered frame of the real H.264 recording')
    } catch (e) {
      throw new Error(e.message + ' ' + JSON.stringify({ hidden: document.hidden, sample }))
    }
    await step('menu Stop to editable H.264 preview in ' + Math.round(performance.now() - stoppedAt) + ' ms')
    await step('native decoder ' + window.stillcutSmokeMedia.map(e => e[0] + '-' + e[1]).join(' '))
    await click('.tl-video-lane [data-track="clips"]')
    await click('.tl-tools [aria-label="Split clip (S)"]')
    await wait(() => count() === 2, 'split newly recorded clip')
    await click('.tl-tools [aria-label="Undo"]')
    await wait(() => count() === 1, 'undo recording split')
    await step('split and undo on a new recording')
  }
  sessionStorage.removeItem(key)
  await request('/api/result', { ok: true, steps, storage: window.stillcutSmokeStorage })
}
try {
  await invoke('smoke_status')
  await request('/api/progress', 'Webview ready at ' + innerWidth + '×' + innerHeight)
  await recorder()
  if (saved) await revisit()
  else await firstVisit()
} catch (error) {
  await request('/api/result', {
    ok: false,
    steps,
    error: String(error),
    line: error?.line,
    storage: window.stillcutSmokeStorage,
    pending: window.stillcutSmokeTransactions,
    current: $('input[aria-label="Project name"]')?.value,
    busy: !!$('.st-actions .primary svg'),
    capture: $('.cr-primary')?.textContent?.trim().slice(0, 40),
    view: document.title,
    state: [
      $('.st-actions .primary')?.disabled,
      $('.studio-alert')?.textContent?.slice(0, 160),
      $('.lib-caption')?.textContent?.slice(0, 140),
      $('dialog[open]')?.getAttribute('aria-label'),
    ],
    layout: [innerWidth, innerHeight],
    alerts: all('[role=alert]').map(e => e.textContent?.slice(0, 140)),
  })
}
