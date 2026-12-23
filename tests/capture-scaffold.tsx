import React from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist'
import '../web/src/base.css'
import { Recorder } from '../web/src/capture'
import { defaultShortcuts, saveShortcuts } from '../web/src/platform'
import type { CaptureResult, RecorderProps } from '../web/src/capture'

// This fixture never requests any real camera, microphone, or screen permission.
const params = new URLSearchParams(location.search)
const desktop = params.has('desktop')
const wayland = params.has('wayland')
const ffmpeg = params.has('ffmpeg')
const overlay = ffmpeg && params.has('overlay')
document.documentElement.classList.toggle('desktop', desktop)
document.documentElement.dataset.theme = params.has('dark') ? 'dark' : 'light'
document.body.style.cssText = 'display:grid;place-items:center;min-height:100dvh;background:#ecedf0'
const root = document.querySelector<HTMLElement>('#root')!
root.style.cssText = desktop
  ? 'width:100%;height:100dvh'
  : 'width:min(420px, 100vw - 20px);border-radius:18px;box-shadow:0 12px 50px #12254119'
const view = createRoot(root)
const result: CaptureResult[] = []
const calls: { cmd: string; args: unknown }[] = []
const callbacks = new Map<number, (event: { payload: number }) => void>()
const events = new Map<string, number>()
const screens: DisplayMediaStreamOptions[] = []
const cameras: MediaStreamConstraints[] = []
const encoders: MediaRecorderOptions[] = []
let flagged = false,
  uploads = params.has('auto')
let trigger: RecorderProps['trigger']
let busy = false
let holdMic = false
let grantMic: (() => void) | undefined
const tracks: MediaStreamTrack[] = []
const record = (stream: MediaStream) => {
  tracks.push(...stream.getTracks())
  return stream
}

function scene(color: string) {
  const c = document.createElement('canvas')
  c.width = 1280
  c.height = 720
  const g = c.getContext('2d')!
  g.fillStyle = '#fe2035'
  g.fillRect(0, 0, c.width, c.height)
  g.fillStyle = color
  g.fillRect(320, 180, 640, 360)
  g.fillStyle = 'black'
  g.font = '32px system-ui'
  g.fillText('Keep this private', 410, 280)
  return c
}

function feed(video: boolean, audio: boolean, color: string) {
  const c = scene(color)
  const g = c.getContext('2d')!
  const stream = video ? c.captureStream(24) : new MediaStream()
  if (video) {
    const id = setInterval(() => {
      if (!stream.active) {
        clearInterval(id)
        return
      }
      g.fillStyle = color
      g.fillRect(580, 335, 220, 43)
      g.fillStyle = 'white'
      g.fillText(String(performance.now().toFixed(0)), 600, 370)
    }, 42)
  }
  if (audio) {
    const ctx = new AudioContext()
    const out = ctx.createMediaStreamDestination()
    const oscillator = ctx.createOscillator()
    oscillator.connect(out)
    oscillator.start()
    stream.addTrack(out.stream.getAudioTracks()[0])
    const check = setInterval(() => {
      if (!stream.active) {
        clearInterval(check)
        oscillator.stop()
        void ctx.close()
      }
    }, 100)
  }
  return record(stream)
}

// Capture the encoder request before a browser chooses its actual bitrate.
// Recording, cropping, and decoding still use each engine's real codecs.
if (typeof MediaRecorder !== 'undefined') {
  window.MediaRecorder = new Proxy(MediaRecorder, {
    construct(target, args) {
      const recorder = Reflect.construct(target, args)
      encoders.push(args[1])
      return recorder
    },
  })
}
Object.defineProperty(navigator, 'mediaDevices', {
  value: {
    getDisplayMedia: params.has('mobile')
      ? undefined
      : async (opts: DisplayMediaStreamOptions) => {
          screens.push(opts)
          if (flagged) throw new DOMException('Denied', 'NotAllowedError')
          return feed(true, !!opts.audio, '#1ad270')
        },
    getUserMedia: async (opts: MediaStreamConstraints) => {
      cameras.push(opts)
      if (opts.audio && holdMic) {
        await new Promise<void>(resolve => {
          grantMic = resolve
        })
        grantMic = undefined
        holdMic = false
      }
      return feed(!!opts.video, !!opts.audio, '#4e4af3')
    },
    enumerateDevices: async () => [],
  },
})
if (desktop) {
  const still = scene('#22cd86').toDataURL()
  const handlers: Record<string, unknown> = {
    encoder_check: {
      source: 'system',
      state: 'ready',
      ready: true,
      version: '8.1.1',
      audio: true,
      backend: 'gdigrab',
      arm64: false,
      message: 'Screen recording is ready.',
    },
    capture_caps: {
      platform: wayland ? 'linux' : ffmpeg ? 'windows' : 'macos',
      supportsWindowRecording: !wayland,
      requiresDisplaySelection: wayland,
      wayland,
      maxFps: ffmpeg && !overlay ? 60 : 120,
      refreshRate: overlay ? 119 : ffmpeg ? 60 : 120,
      supportsCameraOverlay: overlay,
      ...(overlay ? { primaryPixels: 1920 * 1080, autoPixelBudget: 1920 * 1080 * 120 } : {}),
      supportsQuality: ffmpeg,
      supportsMic: true,
      supportsSystemAudio: true,
      supportsAutoZoom: !ffmpeg,
      supportsClickPoints: !ffmpeg,
      supportsCursorPath: !ffmpeg,
      supportsPause: true,
      recordingBar: true,
    },
    capture_sources: [
      {
        id: 'display:1',
        kind: 'display',
        name: 'Built-in Retina Display',
        width: 1512,
        height: 982,
        refreshRate: overlay ? 119 : ffmpeg ? 60 : 120,
        primary: !wayland,
      },
      ...(wayland
        ? [
            {
              id: 'display:4',
              kind: 'display',
              name: 'External',
              width: 1920,
              height: 1080,
              primary: false,
              refreshRate: 60,
            },
          ]
        : []),
      {
        id: 'window:2',
        kind: 'window',
        name: 'Photos',
        width: 930,
        height: 688,
        primary: false,
        refreshRate: 60,
      },
    ],
    capture_mics: [{ id: 'my-mic', name: 'Built-in microphone', primary: true }],
    capture_cameras: [{ id: 'camera:0000000000000001', name: 'Synthetic webcam' }],
    capture_preview: still,
    screenshot: '/cache/frozen.png',
    frame_ready: null,
    stop_recording: { path: '/cache/record.mp4', duration: 1.75, points: [{ x: 0.5, y: 0.6, time: 1.2 }] },
    start_recording: null,
    cancel_recording_start: null,
    open_permission_settings: null,
    reveal_running_app: null,
    reopen_for_access: null,
    permission_status: { screen: 'unknown', microphone: 'unknown', camera: 'unknown' },
    replay_start: null,
    replay_status: { active: false },
    discard_recording: null,
    pause_recording: null,
    layout: null,
    work_remove: null,
    camera_activity: null,
  }
  Object.assign(window, {
    __TAURI_EVENT_PLUGIN_INTERNALS__: {
      unregisterListener: (event: string, key: number) => {
        callbacks.delete(key)
        if (events.get(event) === key) events.delete(event)
      },
    },
    __TAURI_INTERNALS__: {
      transformCallback: (handler: (event: { payload: number }) => void) => {
        const key = callbacks.size + 1
        callbacks.set(key, handler)
        return key
      },
      invoke: async (cmd: string, args: unknown) => {
        calls.push({ cmd, args })
        if (cmd === 'plugin:event|listen') {
          const { event, handler } = args as { event: string; handler: number }
          events.set(event, handler)
          return handler
        }
        if (cmd === 'plugin:event|unlisten') return
        if (cmd === 'set_shortcuts' && params.has('customKeys')) {
          const { bindings } = args as { bindings: typeof defaultShortcuts }
          return Object.fromEntries(
            Object.entries(bindings).map(([id, binding]) => [id, { binding, global: !!binding }]),
          )
        }
        if (!(cmd in handlers)) throw new Error('Unmocked native command ' + cmd)
        if (cmd === 'capture_caps' && params.has('holdCaps')) {
          await new Promise<void>(resolve => {
            Object.assign(window, { releaseCaps: resolve })
          })
        }
        if (cmd === 'stop_recording' && flagged) {
          return { path: '/cache/partial.mp4', duration: 1.75, interrupted: 'The capture source stopped.' }
        }
        return handlers[cmd]
      },
      convertFileSrc: () => still,
    },
  })
  if (params.has('customKeys')) await saveShortcuts({ ...defaultShortcuts, record: 'CmdOrCtrl+Shift+9' })
}

function render() {
  view.render(
    <Recorder
      desktop={desktop}
      canReopen={!params.has('publishing')}
      autoUpload={uploads}
      initial={params.has('video') ? 'video' : 'image'}
      trigger={trigger}
      maxBytes={250 * 1024 * 1024}
      maxSeconds={600}
      onAutoUpload={value => {
        uploads = value
        render()
      }}
      onCapture={capture => {
        result.push(capture)
      }}
      onImport={() => calls.push({ cmd: 'import', args: null })}
      onClose={() => calls.push({ cmd: 'close', args: null })}
      onLibrary={() => calls.push({ cmd: 'library', args: null })}
      onSettings={() => calls.push({ cmd: 'settings', args: null })}
      onBusy={v => {
        busy = v
      }}
    />,
  )
}
Object.assign(window, {
  testCapture: {
    result,
    calls,
    screens,
    cameras,
    encoders,
    countdown: (payload: number) => {
      const callback = callbacks.get(events.get('stillcut-recording-countdown') ?? -1)
      if (!callback) throw new Error('No native countdown listener')
      callback({ payload })
    },
    live: () => tracks.filter(t => t.readyState === 'live').length,
    hotkey: (action: NonNullable<RecorderProps['trigger']>['action']) => {
      trigger = { action, nonce: (trigger?.nonce || 0) + 1, issuedAt: performance.now() }
      render()
    },
    flag: (v: boolean) => {
      flagged = v
    },
    busy: () => busy,
    deferMic: () => {
      holdMic = true
    },
    pendingMic: () => Boolean(grantMic),
    resumeMic: () => grantMic?.(),
  },
})
render()
