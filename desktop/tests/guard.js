// Only in the isolated copy of the built app. Block privileged browser
// methods before the real production entry module runs.
{
  const errors = []
  window.stillcutSmokeErrors = errors
  const storage = (window.stillcutSmokeStorage = [])
  for (const [object, key] of [
    [IDBFactory.prototype, 'open'],
    [IDBObjectStore.prototype, 'put'],
    [IDBDatabase.prototype, 'transaction'],
  ]) {
    const operation = object[key]
    object[key] = function (...args) {
      const report = error =>
        storage.push('IndexedDB ' + (this.name || '') + ' ' + key + ' ' + String(error).slice(0, 200))
      try {
        const request = operation.apply(this, args)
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
