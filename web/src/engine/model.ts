/** All times are seconds. Points and rectangles are fractions of the uncropped
 * source, except captions which are positioned on the final composition. */
export type Point = { x: number; y: number }
/** Coordinates on the uncropped source. Missing x/y temporarily hides the
 * pointer when it leaves a captured area or recording pauses. */
export type CursorSample = { time: number; x?: number; y?: number }
export type PointerLayer = Point & {
  enabled: boolean
  hidden?: boolean // rings only when the cursor is already part of the recording
  style: 'classic' | 'light' | 'breeze' | 'hand' | 'spot' | 'cross'
  color: string
  size: number
  halo: boolean
  smooth: number
  follow: boolean
  pulse: boolean
  path?: CursorSample[]
  clicks?: (Point & { time: number })[]
}
export type Rect = Point & { width: number; height: number }
export type Size = { width: number; height: number }
export const browserBrands = ['safari', 'chrome', 'brave', 'edge', 'arc', 'dia', 'helium', 'tor'] as const
export type BrowserBrand = (typeof browserBrands)[number]
export type MediaInfo = Size & { video: boolean; duration: number }
export type Media = MediaInfo & {
  element: HTMLImageElement | HTMLVideoElement
  input: Blob | string
  dispose(): void
}

export type Tool =
  'pen' | 'arrow' | 'box' | 'ellipse' | 'highlighter' | 'pin' | 'text' | 'redact' | 'pixelate'

/** x2 and y2 are the other corner (tip for arrows). Size is in units per
 * 1000 source pixels along the shorter edge. Pen and highlighter use points.
 * Text and pin use x,y as their anchor and text for their content. */
export type Annotation = Point & {
  id: string
  type: Tool
  x2?: number
  y2?: number
  points?: Point[]
  color: string
  size: number
  text?: string
  fill?: boolean
}

export type Background = {
  type: 'none' | 'color' | 'gradient' | 'image'
  color: string
  end: string
  angle: number
  image?: string
  blur: number // 0..100
  noise: number // 0..100
}

/** Source in/out, inclusive start, exclusive end. Clips play back to back
 * in array order. Speed is a multiplier. Volume 0..2 where 1 is unity. */
export type Clip = {
  id: string
  start: number
  end: number
  speed: number
  volume: number
  muted: boolean
}

export type Span = { id: string; start: number; end: number }

/** x and y identify a point on the source to zoom toward. A zoom fades in
 * and out over ease seconds on the composition timeline. Angles in degrees. */
export type Zoom = Span &
  Point & {
    scale: number // 1..5
    ease: number // seconds
    tiltX?: number
    tiltY?: number
    rotate?: number
    auto?: boolean
  }

export type Caption = Span &
  Point & {
    text: string
    color: string
    background: string // CSS color or 'transparent'
    size: number // pixels per 1000px of composition height
    effect?: 'none' | 'fade' | 'rise' | 'pop'
  }

/** Radius, border and shadow are in units per 1000px of the shorter edge. */
export type Project = {
  pointer?: PointerLayer
  motionBlur?: number // 0..100% of camera movement. Missing in older projects.
  crop: Rect
  ratio: number // 0 for source aspect, otherwise width/height
  background: Background
  padding: number // 0..45 percent of shorter canvas edge, per side
  radius: number // 0..500
  border: number // 0..50
  borderColor: string
  shadow: number // 0..100
  frame: 'none' | 'mac' | 'browser'
  /** Omitted for the minimal browser bar used in earlier projects. */
  browserBrand?: BrowserBrand
  browserDark?: boolean
  frameTitle: string
  watermark: string // empty hides it
  rotate: number // degrees
  tiltX: number // -60..60 degrees
  tiltY: number
  x: number // composition offset in canvas fractions
  y: number
  scale: number // 1 = fit
  annotations: Annotation[]
  clips: Clip[]
  zooms: Zoom[]
  captions: Caption[]
}

export type ExportOptions = {
  format: 'png' | 'jpeg' | 'webp' | 'mp4' | 'webm'
  /** A server or native transcoder can accept an intermediate WebM and
   * deliver the requested MP4. Normal file exports always honor format. */
  forShare?: boolean
  forNativeMP4?: boolean
  time?: number
  resolution?: 720 | 1080 | 'original'
  fps?: number // 1..120, including fractional frame rates such as 30000/1001
  compression?: 'compact' | 'balanced' | 'high'
  quality?: number // image compression 0..1
  signal?: AbortSignal
  onProgress?: (fraction: number) => void
}

export function createProject(media: MediaInfo): Project {
  return {
    motionBlur: 0,
    crop: { x: 0, y: 0, width: 1, height: 1 },
    ratio: 0,
    background: { type: 'none', color: '#b5dbff', end: '#6651e5', angle: 135, blur: 0, noise: 0 },
    padding: 0,
    radius: 0,
    border: 0,
    borderColor: '#ffffff',
    shadow: 0,
    frame: 'none',
    frameTitle: '',
    watermark: '',
    rotate: 0,
    tiltX: 0,
    tiltY: 0,
    x: 0,
    y: 0,
    scale: 1,
    annotations: [],
    clips: [
      { id: 'take-1', start: 0, end: media.video ? media.duration : 5, speed: 1, volume: 1, muted: false },
    ],
    zooms: [],
    captions: [],
  }
}

export function clipDuration(clip: Clip) {
  return Math.max(0, clip.end - clip.start) / clip.speed
}

export function duration(project: Pick<Project, 'clips'>) {
  return project.clips.reduce((sum, clip) => sum + clipDuration(clip), 0)
}

/** The clip at a composition time and corresponding unedited source time.
 * End of timeline maps to the last frame instead of wrapping to the first. */
export function locate(project: Pick<Project, 'clips'>, time: number) {
  let offset = 0
  for (const [index, clip] of project.clips.entries()) {
    const length = clipDuration(clip)
    if (time < offset + length - 1e-8 || index === project.clips.length - 1) {
      const elapsed = Math.min(length, Math.max(0, time - offset))
      return { index, clip, offset, sourceTime: clip.start + elapsed * clip.speed }
    }
    offset += length
  }
  throw new Error('Add a clip before playing this recording.')
}

/** Source time to display. The final timeline position is an exclusive
 * boundary. Seeking directly to it could show the first discarded frame. */
export function frameTime({ clip, sourceTime }: ReturnType<typeof locate>) {
  return sourceTime < clip.end - 1e-8 ? sourceTime : Math.max(clip.start, clip.end - 0.001)
}
