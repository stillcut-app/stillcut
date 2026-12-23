import { useEffect, useRef, useState } from 'react'
import { Monitor } from 'lucide-react'
import { Spinner } from '../ui'
import { mac } from '../platform'
import { stockImage, type Stock } from './stock'

const previews = new Map<string, string>()
// A 208 px tile can still require decoding a 4K file. Keep pending work here,
// where filtering, changing tabs or choosing a wallpaper can drop it before IPC.
const queued = new Set<() => Promise<void>>()
let available = mac ? 2 : 1
function drainPreviews() {
  while (available && queued.size) {
    const next = queued.values().next().value!
    queued.delete(next)
    available--
    void next().finally(() => {
      available++
      drainPreviews()
    })
  }
}

export function Thumbnail({ item, priority, paused }: { item: Stock; priority: boolean; paused: boolean }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [src, set] = useState(previews.get(item.id))
  const [error, missing] = useState(false)
  useEffect(() => {
    if (src || error || paused) return
    let active = true
    let observer: IntersectionObserver | undefined
    const fetchPreview = async () => {
      observer?.disconnect()
      try {
        let data = previews.get(item.id)
        if (!data) {
          data = await stockImage(item, true)
          if (previews.size >= 72) previews.delete(previews.keys().next().value!)
          previews.set(item.id, data)
        }
        if (active) set(data)
      } catch {
        if (active) missing(true)
      }
    }
    const enqueue = () => {
      if (!active) return
      queued.add(fetchPreview)
      drainPreviews()
    }
    // Native sheets can be shown before the compositor reports any intersections.
    if (priority || typeof IntersectionObserver === 'undefined') {
      enqueue()
    } else {
      observer = new IntersectionObserver(
        entries => {
          if (entries.at(-1)?.isIntersecting) enqueue()
          else queued.delete(fetchPreview)
        },
        { rootMargin: '25px' },
      )
      observer.observe(ref.current!)
    }
    return () => {
      active = false
      observer?.disconnect()
      queued.delete(fetchPreview)
    }
  }, [item, src, priority, error, paused])
  return (
    <span ref={ref} className="wp-thumb">
      {src ? (
        <img decoding="async" src={src} alt="" />
      ) : error ? (
        <Monitor size={21} />
      ) : (
        <Spinner size={16} />
      )}
    </span>
  )
}
