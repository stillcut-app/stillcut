// One immutable, already-rendered image. No application IPC or project access.
(() => {
  const { protocol, host, pathname } = location
  const local = (protocol === 'stillcut-pin:' && host === 'localhost') ||
    (protocol === 'http:' && host === 'stillcut-pin.localhost')
  if (!local || !/^\/[A-Za-z0-9_-]{22}\/pin\.html$/.test(pathname)) return

  for (const event of ['dragstart', 'dragover', 'drop', 'contextmenu']) {
    document.addEventListener(event, e => e.preventDefault())
  }
  const image = document.querySelector('img')
  image.onerror = () => { document.title = 'Pin unavailable' }
  image.onload = () => {
    document.title = 'Stillcut pin ' + image.naturalWidth + ' × ' + image.naturalHeight
  }
  image.src = './image.png'
})()
