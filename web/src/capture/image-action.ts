// Give the pressed control a frame before a large, synchronous canvas draw.
// Hidden windows can suspend animation frames, so bound the wait as well.
export function presentProgress() {
  return new Promise<void>(resolve => {
    const frame = requestAnimationFrame(() => {
      clearTimeout(backstop)
      window.setTimeout(resolve, 0)
    })
    const backstop = window.setTimeout(() => {
      cancelAnimationFrame(frame)
      resolve()
    }, 48)
  })
}
