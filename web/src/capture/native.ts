import { invoke, convertFileSrc } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { applyNativeLayout } from '../platform.ts'
import type { CaptureOptions, NativeCaps, NativeVideo, Region, Source, VideoControls } from './types'

// A global shortcut can arrive before the first paint. Reuse an in-flight
// query, but never cache a monitor configuration across launcher sessions.
let querying: Promise<NativeCaps> | undefined
export function capabilities() {
  return (querying ??= invoke<NativeCaps>('capture_caps').finally(() => {
    querying = undefined
  }))
}
export const checkEncoder = () => invoke<{ ready: boolean; message: string }>('encoder_check')
export async function getOverlayCameras(platform?: NativeCaps['platform']) {
  if (platform === 'macos') {
    const report = await invoke<{ camera: string }>('request_permission', { kind: 'camera' })
    if (report.camera !== 'granted')
      throw new Error('Allow camera access in System Settings → Privacy & Security → Camera, then try again.')
  }
  return invoke<Array<{ id: string; name: string }>>('capture_cameras')
}
export const getSources = (includeWindows = true) => invoke<Source[]>('capture_sources', { includeWindows })
export const sourcePreview = (id: string) => invoke<string>('capture_preview', { id })
export const takeStill = (id: string, overlay: boolean, recording = false) =>
  invoke<string>('screenshot', { id, overlay, recording })
export const macPicker = (kind: Source['kind']): Source => ({
  id: 'picker:' + kind,
  kind,
  name: 'macOS picker',
  width: 0,
  height: 0,
  primary: false,
})
export const privacySettings = (kind: 'screen' | 'microphone' | 'camera') =>
  invoke<void>('open_permission_settings', { kind })
export const revealRunningApp = () => invoke<void>('reveal_running_app')
export const reopenForAccess = () => invoke<void>('reopen_for_access')
export const checkScreenAccess = async () =>
  (await invoke<{ screen: string }>('permission_status')).screen === 'granted'
export const cancelRecordingStart = () => invoke<void>('cancel_recording_start')
export function watchRecordingCountdown(step: (seconds: number) => void) {
  let active = true
  const off = listen<number>('stillcut-recording-countdown', ({ payload }) => {
    if (active && Number.isInteger(payload) && payload >= 0 && payload <= 10) step(payload)
  }).catch(() => undefined)
  return () => {
    active = false
    void off.then(unlisten => unlisten?.()).catch(() => {})
  }
}
export const imageSrc = (path: string) => convertFileSrc(path)
export const revealFrame = (path: string) => invoke<void>('frame_ready', { path })
export const resetWindow = (mode: 'launcher' | 'editor' = 'launcher') => applyNativeLayout(mode)
export const discardFrame = (path: string) => invoke<void>('work_remove', { path }).catch(() => undefined)

export async function recordDesktop(
  id: string,
  prefs: CaptureOptions,
  region: Region | null,
  maxBytes: number,
  maxSeconds: number,
  caps: NativeCaps,
): Promise<VideoControls> {
  await invoke<void>('start_recording', {
    id,
    region,
    ...(caps.platform === 'macos' ? { delay: prefs.delay } : {}),
    mic: prefs.mic,
    microphoneId: prefs.micId || null,
    overlayCameraId: prefs.bubble ? prefs.overlayCameraId || null : null,
    systemAudio: prefs.systemAudio,
    fps: prefs.fps,
    quality: prefs.quality,
    height: prefs.height,
    cursor: prefs.cursor,
    trackCursor: !!prefs.trackCursor,
    trackClicks: !!prefs.trackClicks,
    autoZoom: prefs.autoZoom,
    maxSeconds,
    maxBytes,
  })
  let result: Promise<NativeVideo> | undefined
  return {
    ...(caps.supportsPause
      ? { pause: (paused: boolean) => invoke<void>('pause_recording', { paused }) }
      : {}),
    async stop(discard) {
      if (discard) {
        if (result) await discardFrame((await result).path)
        else await invoke<void>('discard_recording')
        return
      }
      const recording = await (result ??= invoke<NativeVideo>('stop_recording'))
      const { path, ...video } = recording
      return { ...video, source: path }
    },
  }
}
export const getMics = () => invoke<Array<{ id: string; name: string; primary: boolean }>>('capture_mics')
let cameraQueue = Promise.resolve()
export function cameraScope(signal: AbortSignal) {
  const release = () => invoke<void>('camera_activity', { active: false })
  const acquire = cameraQueue.then(async () => {
    signal.throwIfAborted()
    await invoke<void>('camera_activity', { active: true })
    if (signal.aborted) {
      await release()
      signal.throwIfAborted()
    }
    signal.addEventListener(
      'abort',
      () => {
        cameraQueue = cameraQueue.then(release).catch(() => {})
      },
      { once: true },
    )
  })
  cameraQueue = acquire.catch(() => {})
  return acquire
}
export const cameraIdle = () => cameraQueue
