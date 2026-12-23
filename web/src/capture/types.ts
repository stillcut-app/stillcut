export interface CaptureResult {
  sourceKind?: SourceKind
  effects?: RecordingEffects
  cursorPath?: import('../engine/model').CursorSample[]
  clicks?: { time: number; x: number; y: number }[]
  source: Blob | string | Promise<Blob>
  kind: 'image' | 'video'
  title: string
  action?: 'edit' | 'share' | 'save' | 'copy'
  interrupted?: string
  duration?: number
  points?: { time: number; x: number; y: number }[]
}

export interface RecorderProps {
  desktop: boolean
  canReopen?: boolean
  autoUpload: boolean
  initial: 'image' | 'video' | 'camera'
  trigger?: {
    action: 'screenshot' | 'display' | 'record' | 'stop' | 'pause' | 'replay'
    nonce: number
    // Monotonic time at receipt, before React schedules the render.
    issuedAt?: number
  }
  maxBytes: number
  maxSeconds: number
  onAutoUpload: (enabled: boolean) => void
  onCapture: (value: CaptureResult) => void
  onImport: () => void
  onSettings: () => void
  onLibrary: () => void
  onClose: () => void
  onBusy: (active: boolean) => void
}

export type Mode = 'image' | 'video'
export type SourceKind = 'display' | 'window' | 'area' | 'camera'
export type VideoQuality = 'compact' | 'balanced' | 'high'
export type RecordingEffects = {
  zoom: number
  hold: number
  ease: number
  blur: number
  volume: number
  pointer: import('../engine/model').PointerLayer['style']
  size: number
  smoothing: number
  halo: boolean
  color: string
}
export interface Region {
  x: number
  y: number
  width: number
  height: number
}

export interface CaptureOptions {
  source: SourceKind
  mode: Mode
  fps: number // 0 follows the display and the native encoder budget.
  quality: VideoQuality
  height: number
  delay: number
  mic: boolean
  systemAudio: boolean
  bubble: boolean
  overlayCameraId?: string
  cursor: boolean
  trackCursor?: boolean
  trackClicks?: boolean
  autoZoom: boolean
  effects?: RecordingEffects
  result: 'edit' | 'copy' | 'save'
  crosshair: boolean
  dimensions: boolean
  magnifier?: boolean
  quickCopy?: boolean
  facing: 'user' | 'environment'
  micId: string
  cameraId: string
}

export interface Source {
  id: string
  kind: 'display' | 'window'
  name: string
  width: number
  height: number
  primary: boolean
  refreshRate?: number
}

export interface NativeCaps {
  platform: 'macos' | 'windows' | 'linux'
  wayland?: boolean
  requiresDisplaySelection?: boolean
  supportsWindowRecording?: boolean
  supportsMic: boolean
  supportsCameraOverlay?: boolean
  supportsSystemAudio: boolean
  supportsPause: boolean
  supportsAutoZoom?: boolean
  supportsClickPoints?: boolean
  supportsCursorPath?: boolean
  supportsCursorToggle?: boolean
  supportsQuality?: boolean
  maxFps?: number
  refreshRate?: number
  autoPixelBudget?: number
  primaryPixels?: number
  recordingBar: boolean
}

export type NativeVideo = {
  cursorPath?: CaptureResult['cursorPath']
  path: string
  duration: number
  points?: CaptureResult['points']
  interrupted?: string
}

export type VideoControls = {
  pause?: (paused: boolean) => Promise<void>
  stop: (discard?: boolean) => Promise<(Omit<NativeVideo, 'path'> & { source: Blob | string }) | undefined>
  preview?: MediaStream
}
