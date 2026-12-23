import { useEffect, useRef } from 'react'
import { locate, type Media, type Project } from '../engine/model'
import type { playbackClock } from './Timeline'
import type { frameReader } from './frame-reader'

type Reader = Awaited<ReturnType<typeof frameReader>>

/** Rapid keyboard repeats are serialized. A pointer seek, new edit or play
 * invalidates outstanding work, including a delayed demuxer response. */
export function useFrameStep(
  media: Media,
  doc: Project,
  clock: ReturnType<typeof playbackClock>,
  pause: () => void,
  seek: (s: number) => void,
) {
  const reader = useRef<Promise<Reader | null> | null>(null)
  const pending = useRef(Promise.resolve())
  const revision = useRef(0)
  const applying = useRef(false)
  useEffect(() => {
    return () => {
      revision.current++
      void reader.current?.then(r => r?.dispose())
      reader.current = null
    }
  }, [media])
  useEffect(() => {
    revision.current++
    return clock.subscribe(() => {
      if (!applying.current) revision.current++
    })
  }, [doc, clock])
  return (direction: 1 | -1) => {
    if (clock.read().playing) pause()
    if (!media.video) {
      seek(clock.read().time + direction / 30)
      return
    }
    const now = revision.current
    reader.current ??= import('./frame-reader')
      .then(({ frameReader }) => frameReader(media))
      .catch(() => null)
    const source = reader.current
    pending.current = pending.current.then(async () => {
      const index = await source
      if (now !== revision.current) return
      const time = clock.read().time
      const frame = await index?.next(doc, time, direction).catch(() => undefined)
      if (now !== revision.current) return
      const speed = locate(doc, time).clip.speed
      const target = frame ?? time + direction / (30 * speed)
      applying.current = true
      try {
        seek(target)
      } finally {
        applying.current = false
      }
    })
  }
}
