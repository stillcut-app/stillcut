import { invoke } from '@tauri-apps/api/core'
import { loadMedia } from './engine/media'
import { asUrl, desktop, desktopMac, type Source } from './platform'

// WebKitGTK's video decoder needs an ordinary, seekable media URL. The
// desktop process owns this one-file reader for exactly the edit lifetime.
// The project and cloud metadata always keep the original Source instead.
export async function loadProjectMedia(source: Source, video: boolean, signal?: AbortSignal) {
  if (!video || !desktop || desktopMac || typeof source !== 'string' || !source.startsWith('/')) {
    return loadMedia(asUrl(source), video, signal)
  }
  signal?.throwIfAborted()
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
