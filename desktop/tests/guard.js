// Only in the isolated copy of the built app. Block privileged browser
// methods before the real production entry module runs.
{
  const errors = []
  window.stillcutSmokeErrors = errors
  const storage = (window.stillcutSmokeStorage = [])
  // Keep pending storage steps for isolated WebKit timeouts. Avoid
  // recording filenames, document contents and media payloads.
  const pending = (window.stillcutSmokeTransactions = [])
  // Keep the last media events for a failed editor startup. Only capture
  // decoder state in this private test window, never a path or URL.
  const events = (window.stillcutSmokeMedia = [])
  const create = document.createElement.bind(document)
  let videos = 0
  document.createElement = function (tag, options) {
    const element = create(tag, options)
    if (tag === 'video') {
      const id = ++videos
      for (const name of [
        'loadstart',
        'suspend',
        'stalled',
        'loadedmetadata',
        'loadeddata',
        'canplay',
        'waiting',
        'seeking',
        'seeked',
        'abort',
        'emptied',
        'error',
      ]) {
        element.addEventListener(name, () => {
          events.push([id, name, element.readyState, element.networkState, element.error?.code || 0])
          if (events.length > 16) events.shift()
        })
      }
    }
    return element
  }
  let serial = 0
  const buffer = Blob.prototype.arrayBuffer
  Blob.prototype.arrayBuffer = async function () {
    const label = ++serial + ' blob read (' + this.size + ' bytes)'
    pending.push(label)
    try {
      return await buffer.call(this)
    } finally {
      pending.splice(pending.indexOf(label), 1)
    }
  }
  for (const [object, key] of [
    [IDBFactory.prototype, 'open'],
    [IDBObjectStore.prototype, 'get'],
    [IDBObjectStore.prototype, 'put'],
    [IDBDatabase.prototype, 'transaction'],
  ]) {
    const operation = object[key]
    object[key] = function (...args) {
      const report = error =>
        storage.push('IndexedDB ' + (this.name || '') + ' ' + key + ' ' + String(error).slice(0, 200))
      try {
        const request = operation.apply(this, args)
        if (key === 'transaction') {
          const label = ++serial + ' ' + request.mode + ' ' + Array.from(request.objectStoreNames).join(',')
          pending.push(label)
          const done = () => {
            const pos = pending.indexOf(label)
            if (pos !== -1) pending.splice(pos, 1)
          }
          request.addEventListener('complete', done)
          request.addEventListener('abort', done)
        } else if (key === 'put' || key === 'get') {
          const label = ++serial + ' ' + key + ' ' + this.name
          pending.push(label)
          const done = () => {
            const pos = pending.indexOf(label)
            if (pos !== -1) pending.splice(pos, 1)
          }
          request.addEventListener('success', done)
          request.addEventListener('error', done)
        }
        request.addEventListener('error', () => report(request.error))
        if (key === 'transaction') request.addEventListener('abort', () => report(request.error))
        return request
      } catch (error) {
        report(error)
        throw error
      }
    }
  }
  addEventListener('error', event => {
    if (event.message) errors.push(event.message.slice(0, 240))
  })
  addEventListener('unhandledrejection', event => errors.push(String(event.reason).slice(0, 240)))
  function deny(name) {
    return () => {
      const message = 'Unexpected use of ' + name
      errors.push(message)
      throw new Error(message)
    }
  }
  for (const [object, names] of [
    [navigator.mediaDevices, ['getDisplayMedia', 'getUserMedia', 'enumerateDevices']],
    [navigator, ['getUserMedia', 'webkitGetUserMedia']],
    [navigator.clipboard, ['read', 'readText', 'write', 'writeText']],
    [window, ['open', 'alert', 'confirm', 'prompt', 'showOpenFilePicker', 'showSaveFilePicker']],
  ])
    for (const name of names) {
      if (typeof object?.[name] === 'function') Object.defineProperty(object, name, { value: deny(name) })
    }
  document.addEventListener(
    'click',
    event => {
      if (event.target instanceof HTMLInputElement && event.target.type === 'file') {
        event.preventDefault()
        errors.push('Unexpected file chooser')
      }
    },
    true,
  )
}
