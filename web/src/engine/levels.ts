import { clamp } from './geometry'
import type { Clip } from './model'

// A MediaElement can belong to only one AudioContext. Attach gain lazily
// when the user requests boost and keep it for that media's lifetime.
const mixer = new WeakMap<HTMLVideoElement, { context: AudioContext; gain: GainNode }>()

export function levels(video: HTMLVideoElement, clip: Clip, playing: boolean) {
  let link = mixer.get(video)
  if (playing && !link && !clip.muted && clip.volume > 1 && typeof AudioContext !== 'undefined') {
    try {
      const context = new AudioContext()
      const gain = context.createGain()
      try {
        context.createMediaElementSource(video).connect(gain).connect(context.destination)
        link = { context, gain }
        mixer.set(video, link)
      } catch {
        void context.close()
      }
    } catch {
      /* Continue with element volume on devices without Web Audio. */
    }
  }
  if (link) {
    link.gain.gain.value = clip.muted ? 0 : Math.max(0, clip.volume)
    if (playing && link.context.state === 'suspended') void link.context.resume().catch(() => {})
  }
  const muted = clip.muted || clip.volume === 0
  const volume = link ? 1 : clamp(clip.volume, 0, 1)
  const speed = clamp(clip.speed, 0.25, 4)
  if (video.muted !== muted) video.muted = muted
  if (video.volume !== volume) video.volume = volume
  if (video.playbackRate !== speed) video.playbackRate = speed
  // Match source-speed resampling on export.
  video.preservesPitch = false
}

export function silence(video?: HTMLVideoElement) {
  if (!video) return
  video.pause()
  const bus = mixer.get(video)
  if (bus?.context.state === 'running') void bus.context.suspend().catch(() => {})
}

export function releaseAudio(video: HTMLVideoElement) {
  video.pause()
  const bus = mixer.get(video)
  if (bus) {
    bus.gain.disconnect()
    void bus.context.close().catch(() => {})
    mixer.delete(video)
  }
}
