// WKWebView can report HAVE_ENOUGH_DATA while its first surface is still
// missing. drawImage silently does nothing in that state, even in a visible
// editor. A VideoFrame handle can check readiness without copying any pixels.
function available(video: HTMLVideoElement) {
  if (video.readyState < 2 || video.seeking) return false
  if (typeof VideoFrame === 'undefined') return true
  try {
    new VideoFrame(video).close()
    return true
  } catch (error) {
    // Some platforms don't support constructing a VideoFrame from an
    // element. Only InvalidStateError signals a missing decoded surface.
    return !(error instanceof DOMException && error.name === 'InvalidStateError')
  }
}

/** Call after loadeddata, before a canvas read or the first seek. Never
 * start playback just to get pixels from a paused or detached element. */
export async function videoFrameReady(video: HTMLVideoElement, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (available(video)) return

  await new Promise<void>((resolve, reject) => {
    let callback: number | undefined
    const finish = (error?: unknown) => {
      if (callback !== undefined) video.cancelVideoFrameCallback(callback)
      clearInterval(retry)
      clearTimeout(deadline)
      video.removeEventListener('canplay', check)
      video.removeEventListener('error', fail)
      video.removeEventListener('emptied', fail)
      signal?.removeEventListener('abort', cancel)
      if (error !== undefined) reject(error)
      else resolve()
    }
    const check = () => {
      if (available(video)) finish()
    }
    const fail = () => finish(new Error('The recording has no readable video frame.'))
    const cancel = () => finish(signal?.reason)
    // A hidden or paused WebView may suppress presentation callbacks. Only
    // probe again when loadeddata actually preceded the decoded surface.
    const retry = setInterval(check, 100)
    const deadline = setTimeout(() => (available(video) ? finish() : fail()), 2000)
    signal?.addEventListener('abort', cancel, { once: true })
    video.addEventListener('error', fail)
    video.addEventListener('emptied', fail)
    video.addEventListener('canplay', check)
    callback = video.requestVideoFrameCallback?.(check)
  })
}
