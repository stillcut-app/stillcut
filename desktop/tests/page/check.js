// Only bundled by tests/bridge.mjs. No screen, camera or clipboard access.
const { invoke, convertFileSrc } = window.__TAURI_INTERNALS__
const request = (path, body = null) => invoke('api', { path, body, method: 'POST' })
const assert = (ok, label) => {
  if (!ok) throw new Error(label)
}
const paths = new Set()
const steps = []
async function stage(bytes, extension) {
  const path = await invoke('work_new', { extension })
  paths.add(path)
  for (let offset = 0; offset < bytes.byteLength; offset += 8192) {
    await invoke('work_append', bytes.slice(offset, offset + 8192), {
      headers: { 'x-file': path.split(/[\\/]/).at(-1) },
    })
  }
  return path
}
try {
  await invoke('smoke_status')
  const server = await invoke('server')
  assert(server.startsWith('http://127.0.0.1:'), 'Fixture origin')
  const welcome = await request('/api/library', '{}')
  assert(welcome.status === 200, 'Session')
  steps.push('local session')
  const caps = await invoke('capture_caps')
  assert(typeof caps.platform === 'string', 'Capability response')
  assert([30, 60, 120].includes(caps.maxFps), 'Native frame rate limit')
  assert(caps.supportsQuality === (caps.platform !== 'macos'), 'Recording quality capability')
  assert(!('refreshRate' in caps), 'Hidden test reads no display settings')
  steps.push('capabilities')
  steps.push(
    'secure context ' +
      window.isSecureContext +
      ', camera API ' +
      typeof navigator.mediaDevices?.getUserMedia,
  )
  // Toggle only the native lifecycle guard. Do not start a camera stream.
  await invoke('camera_activity', { active: true })
  const second = await invoke('camera_activity', { active: true }).then(
    () => true,
    () => false,
  )
  await invoke('camera_activity', { active: false })
  assert(!second, 'Exclusive camera controls')
  steps.push('camera lifecycle')
  const canvas = document.createElement('canvas')
  canvas.width = 17
  canvas.height = 11
  const ctx = canvas.getContext('2d')
  if (caps.platform === 'macos') {
    const own = await invoke('screenshot')
    paths.add(own)
    const orange = new Image()
    // Match RegionPicker and loadImage. Tauri assets use a distinct origin.
    orange.crossOrigin = 'anonymous'
    orange.src = convertFileSrc(own)
    await orange.decode()
    assert(
      orange.naturalWidth >= 720 &&
        orange.naturalHeight >= 480 &&
        orange.naturalWidth * 2 === orange.naturalHeight * 3,
      'Real ScreenCaptureKit still at the native display scale',
    )
    ctx.drawImage(orange, 0, 0, 17, 11)
    const [r, g, b, a] = ctx.getImageData(8, 5, 1, 1).data
    assert(r > 199 && g < 155 && b < 90 && a === 255, 'Correct pixels from the private test surface')
    await invoke('work_remove', { path: own })
    paths.delete(own)
    steps.push('ScreenCaptureKit own-window capture, PNG and WKWebView pixel readback')
  }
  ctx.fillStyle = '#2671fa'
  ctx.fillRect(0, 0, 17, 11)
  const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
  const frame = await png.arrayBuffer()
  const direct = await invoke('persist_png', frame)
  assert(typeof direct === 'string' && direct.endsWith('.png'), 'One-request PNG storage')
  paths.add(direct)
  assert((await invoke('persist_work', { path: direct })) === direct, 'Already in the project folder')
  const directFile = await fetch(convertFileSrc(direct))
  const readback = new Uint8Array(await directFile.arrayBuffer())
  assert(
    directFile.ok &&
      readback.length === frame.byteLength &&
      new Uint8Array(frame).every((value, i) => value === readback[i]),
    'Stored crop must exactly match the flattened PNG',
  )
  await invoke('work_remove', { path: direct })
  paths.delete(direct)
  assert((await invoke('persist_png', frame.slice(0, -1))) === null, 'Incomplete PNG uses fallback')
  steps.push('single-call PNG storage and byte identity')
  const temp = await stage(await png.arrayBuffer(), 'png')
  steps.push('binary IPC')
  const path = await invoke('persist_work', { path: temp })
  paths.add(path)
  paths.delete(temp)
  assert(path !== temp, 'Persistent file location')
  assert((await invoke('persist_work', { path })) === path, 'Reopening pinned file')
  const fork = await invoke('duplicate_work', { path })
  assert(fork !== path, 'Duplicate needs its own path')
  paths.add(fork)
  const duplicate = await fetch(convertFileSrc(fork))
  assert(duplicate.ok && (await duplicate.blob()).size === png.size, 'Copied project source')
  await invoke('work_remove', { path: fork })
  await invoke('work_remove', { path: fork })
  paths.delete(fork)
  steps.push('duplicate and remove without losing original')
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.src = convertFileSrc(path)
  await img.decode()
  ctx.drawImage(img, 0, 0)
  assert(ctx.getImageData(0, 0, 1, 1).data[2] === 250, 'Canvas readback')
  steps.push('durable asset readback')
  const video = await request('/api/fixture')
  assert(video.status === 200, 'Session cookie')
  const raw = Uint8Array.from(atob(video.body), c => c.charCodeAt(0))
  const movie = await stage(raw.buffer, 'mp4')
  const source = convertFileSrc(movie)
  const range = await fetch(source, { headers: { Range: 'bytes=0-127' } })
  const partial = await range.arrayBuffer()
  assert(
    (range.status === 206 && partial.byteLength === 128) ||
      (range.status === 200 && partial.byteLength === raw.length),
    'Asset byte ranges',
  )
  steps.push('video bytes')
  const media = document.createElement('video')
  media.preload = 'metadata'
  media.muted = true
  media.crossOrigin = 'anonymous'
  await new Promise((resolve, reject) => {
    media.onloadedmetadata = resolve
    media.onerror = () => reject(new Error('Video metadata ' + media.error?.message))
    media.src = source
    media.load()
  })
  assert(media.videoWidth === 128 && media.videoHeight === 64, 'Video resolution')
  media.removeAttribute('src')
  media.load()
  steps.push('video decode')
  const upload = await invoke('upload', { path: movie, ttl: 3600, name: 'Résumé · 2', video: true })
  assert(upload.status === 201 && JSON.parse(upload.body).ok, 'Streaming upload')
  steps.push('authenticated upload')
  const excluded = async (command, args) =>
    invoke(command, args).then(
      () => false,
      () => true,
    )
  const destination = { origin: server, device: 'd'.repeat(16) }
  const options = { path: movie, ttl: 3600, name: 'Résumé · 2', video: true, destination }
  const subtitles = await stage(
    new TextEncoder().encode('1\n00:00:00,000 --> 00:00:01,000\nRésumé\n').buffer,
    'srt',
  )
  assert(await excluded('persist_work', { path: subtitles }), 'Only media can become a project')
  assert(await excluded('upload', { ...options, path: subtitles }), 'Subtitles stay local')
  await invoke('work_remove', { path: subtitles })
  paths.delete(subtitles)
  steps.push('local subtitle staging')
  assert(
    await excluded('api', { path: '/api/storage/tickets', method: 'POST', body: '{}' }),
    'No access to signed storage URLs from generic JSON',
  )
  for (const [label, args] of [
    ['fallback upload', options],
    ['direct public media', options],
    ['direct private project', { ...options, project: true, ttl: undefined }],
  ]) {
    const result = await invoke('upload', args)
    assert(result.status === 201 && JSON.parse(result.body).ok, label)
    steps.push(label)
  }
  assert(await excluded('download_project', { ...destination, id: 'b'.repeat(22) }), 'Reject wrong file type')
  const downloaded = await invoke('download_project', { ...destination, id: 'p'.repeat(22) })
  paths.add(downloaded)
  assert(downloaded !== movie && /[\\/][A-Za-z0-9_-]{22}\.mp4$/.test(downloaded), 'Private staging name')
  const projectBytes = new Uint8Array(await (await fetch(convertFileSrc(downloaded))).arrayBuffer())
  assert(
    projectBytes.length === raw.length && projectBytes.every((b, i) => b === raw[i]),
    'Original media preserved',
  )
  steps.push('private project download')
  const long = await invoke('work_new', { extension: 'mp4' })
  paths.add(long)
  const large = await request('/api/large', JSON.stringify(long))
  const { size, checkRange, render } = JSON.parse(large.body)
  const url = convertFileSrc(long)
  const head = await fetch(url, { method: 'HEAD' })
  assert(
    Number(head.headers.get('Content-Length')) === size,
    'Large MP4 byte count ' + head.status + ' ' + head.headers.get('Content-Length'),
  )
  steps.push('HEAD ' + size)
  const tail = await fetch(url, { headers: { Range: 'bytes=' + (size - 128) + '-' + (size - 1) } })
  assert(tail.status === 206, 'Range status ' + tail.status)
  const bytes = new Uint8Array(await tail.arrayBuffer())
  assert(btoa(String.fromCharCode(...bytes)) === checkRange, 'Random-access file read')
  steps.push('MP4 tail ' + tail.headers.get('Content-Range'))
  if (render) {
    const engine = await import('./engine.js')
    await engine.default({ source: url, invoke, convertFileSrc, steps })
  }
  for (const path of paths) await invoke('work_remove', { path })
  await invoke('smoke_status')
  paths.clear()
  steps.push('cleanup')
  assert(
    window.stillcutSmokeErrors?.length === 0,
    'Unexpected browser activity ' + window.stillcutSmokeErrors,
  )
  await request('/api/result', JSON.stringify({ ok: true, steps }))
} catch (error) {
  for (const path of paths) await invoke('work_remove', { path }).catch(() => {})
  await request('/api/result', JSON.stringify({ ok: false, steps, error: String(error), line: error?.line }))
}
