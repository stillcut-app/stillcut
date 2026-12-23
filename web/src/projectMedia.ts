import { invoke } from '@tauri-apps/api/core'
import { loadMedia } from './engine/media'
import { asUrl, desktop, desktopMac, type Source } from './platform'

// Prefer direct file playback on macOS. WKWebView can suspend a local MP4
// at metadata indefinitely after a recording, especially across a pause.
// If no frame arrives, close the first decoder before trying the same
// bounded one-file reader used for WebKitGTK. Keep the saved source intact.
export async function loadProjectMedia(source: Source, video: boolean, signal?: AbortSignal) {
  if (!video || !desktop || typeof source !== 'string' || !source.startsWith('/')) {
    return loadMedia(asUrl(source), video, signal)
  }
  signal?.throwIfAborted()
  if (desktopMac) {
    const first = new AbortController()
    const cancel = () => first.abort()
    signal?.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(cancel, 1500)
    try {
      return await loadMedia(asUrl(source), true, first.signal)
    } catch (error) {
      signal?.throwIfAborted()
      if (!first.signal.aborted) throw error
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
    }
  }
  const { id, url } = await invoke<{ id: string; url: string }>('open_video', { path: source })
  const release = () => {
    void invoke('close_video', { id }).catch(() => {})
  }
  try {
    const media = await loadMedia(url, true, signal)
    const dispose = media.dispose
    let active = true
    media.dispose = () => {
      if (!active) return
      active = false
      try {
        dispose()
      } finally {
        release()
      }
    }
    return media
  } catch (error) {
    release()
    throw error
  }
}
