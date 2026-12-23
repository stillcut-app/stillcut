import { cameraKeys, captionKeys } from './live-camera'
import { geometry } from './geometry'
import { duration, type Media, type Project } from './model'
import { pointerChanged } from './pointer'
import type { Renderer } from './renderer'
import { context, drawOverlay } from './visuals'

// A frame of the edited screen is independent from its camera pose. Paint
// source pixels only when the decoder or cursor advances. Let the browser
// composite the camera and text on its presentation timeline, even between
// two animation-frame callbacks. Pausing and exporting always use Renderer.
export function liveScene(
  host: HTMLElement,
  base: HTMLCanvasElement,
  renderer: Renderer,
  media: Media,
  project: Project,
  time: number,
  frame: number,
) {
  const { width, height } = base
  const total = duration(project)
  const captions = project.captions.filter(c => c.start < total && c.end > 0 && c.text.trim())
  const textLayers = captions.length + Number(!!project.watermark.trim())
  // Spatial shutter blur needs the full sampled projection. Keep complex
  // compositions on that same display-scheduled renderer and bound VRAM.
  if (
    project.motionBlur ||
    !project.zooms.length ||
    width < 2 ||
    height < 2 ||
    textLayers > 5 ||
    (textLayers + 1) * width * height > 8_500_000 ||
    typeof host.animate !== 'function' ||
    typeof document.timeline?.currentTime !== 'number'
  )
    return
  const keys = cameraKeys(media, project, base)
  if (!keys) return

  const scene = document.createElement('div')
  scene.className = 'st-live-scene'
  scene.style.width = width + 'px'
  scene.style.height = height + 'px'
  function fit() {
    scene.style.transform = `scale(${host.clientWidth / width},${host.clientHeight / height})`
  }
  fit()
  const animations: Animation[] = []
  const surfaces: HTMLCanvasElement[] = []
  let origin = 0,
    nextCheck = 0
  function sync(t: number) {
    const stamp = document.timeline.currentTime
    if (typeof stamp !== 'number') return
    const ms = t * 1000
    if (ms < nextCheck && origin !== 0) return
    if (!origin || Math.abs(stamp - origin - ms) > 115) {
      origin = stamp - ms
      for (const animation of animations) animation.startTime = origin
    }
    nextCheck = ms + 250
  }
  function layer() {
    const canvas = document.createElement('canvas')
    surfaces.push(canvas)
    scene.append(canvas)
    return canvas
  }
  function dispose() {
    for (const animation of animations) animation.cancel()
    for (const surface of surfaces) surface.width = surface.height = 0
    scene.remove()
    base.style.opacity = ''
  }
  try {
    if (project.background.type !== 'none' && !renderer.stageBackground(layer(), project)) {
      dispose()
      return
    }
    const pose = geometry(media, project, base, time)
    const plane = layer()
    plane.className = 'st-live-plane'
    const peak = project.zooms.reduce((scale, z) => Math.max(scale, z.scale), 1)
    const k = Math.min(
      2,
      Math.max(1, project.scale * peak),
      (media.video ? 1920 : 3072) / Math.max(pose.width, pose.height),
      Math.sqrt((media.video ? 2_073_600 : 4_194_304) / pose.width / pose.height),
    )
    plane.width = Math.max(1, Math.ceil(pose.width * k))
    plane.height = Math.max(1, Math.ceil(pose.height * k))
    plane.style.width = pose.width + 'px'
    plane.style.height = pose.height + 'px'
    const unit = Math.min(pose.width, pose.height) / 1000
    if (project.shadow) {
      const blur = unit * project.shadow
      plane.style.borderRadius = unit * project.radius + 'px'
      plane.style.boxShadow = `0 ${blur * 0.48}px ${blur}px rgba(0,8,24,.35)`
      plane.style.backgroundColor = 'rgba(0,8,24,.54)'
    }
    const paint = (time: number, frame: number) => {
      renderer.stagePicture(plane, pose, project, media, media.element, time, frame)
    }
    paint(time, frame)
    let drawn = time,
      generation = frame
    animations.push(plane.animate(keys, { duration: total * 1000, fill: 'both' }))
    for (const cue of captions) {
      const tile = layer()
      tile.className = 'st-live-caption'
      const ctx = context(tile, width, height)
      drawOverlay(ctx, { ...project, captions: [{ ...cue, effect: 'none' }], watermark: '' }, cue.start)
      tile.style.transformOrigin = `${cue.x * 100}% ${cue.y * 100}%`
      tile.style.opacity = '0'
      animations.push(
        tile.animate(captionKeys(cue, base), {
          delay: cue.start * 1000,
          duration: (cue.end - cue.start) * 1000,
          fill: 'none',
        }),
      )
    }
    if (project.watermark.trim()) {
      drawOverlay(context(layer(), width, height), { ...project, captions: [] }, 0)
    }
    host.append(scene)
    sync(time)
    base.style.opacity = '0'
    return {
      fit,
      dispose,
      update(t: number, decoded: number) {
        if (
          (media.video && generation !== decoded) ||
          (project.pointer?.enabled && pointerChanged(project, drawn, t))
        ) {
          paint(t, decoded)
          generation = decoded
          drawn = t
        }
        sync(t)
      },
    }
  } catch {
    // Some WebViews expose Web Animations but reject 3D keyframes.
    // Tear down the whole scene before returning to the canvas path.
    dispose()
    return
  }
}
