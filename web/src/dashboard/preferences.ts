import { useSyncExternalStore } from 'react'

export type LibraryPreferences = {
  density: 'comfortable' | 'compact'
  showCounts: boolean
  showTags: boolean
}

const key = 'sc-library-display'
const defaults: LibraryPreferences = { density: 'comfortable', showCounts: true, showTags: true }
const subscribers = new Set<() => void>()
let current = defaults
let saved: string | null | undefined

function read(input: Partial<LibraryPreferences> | null): LibraryPreferences {
  return {
    density: input?.density === 'compact' ? 'compact' : 'comfortable',
    showCounts: input?.showCounts !== false,
    showTags: input?.showTags !== false,
  }
}

function publish(next: LibraryPreferences) {
  current = next
  subscribers.forEach(fn => fn())
}

function sync() {
  let raw
  try {
    raw = localStorage.getItem(key)
  } catch {
    return // Keep session preferences if disk storage is blocked.
  }
  if (raw === saved) return
  saved = raw
  let next = defaults
  try {
    if (raw) next = read(JSON.parse(raw))
  } catch {
    // Discard damaged display preferences without touching capture settings.
  }
  publish(next)
}

function storage(event: StorageEvent) {
  if (event.key === key || event.key === null) sync()
}

function subscribe(fn: () => void) {
  subscribers.add(fn)
  if (subscribers.size === 1) {
    window.addEventListener('storage', storage)
    window.addEventListener('pageshow', sync)
    sync()
  }
  return () => {
    subscribers.delete(fn)
    if (subscribers.size) return
    window.removeEventListener('storage', storage)
    window.removeEventListener('pageshow', sync)
  }
}

function change(patch: Partial<LibraryPreferences>) {
  sync() // Merge another tab's changes even before its storage event arrives.
  const next = read({ ...current, ...patch })
  const raw = JSON.stringify(next)
  try {
    localStorage.setItem(key, raw)
    saved = raw
  } catch {
    publish(next)
    return false
  }
  publish(next)
  return true
}

if (typeof window !== 'undefined') sync()
export function useLibraryPreferences() {
  return [
    useSyncExternalStore(
      subscribe,
      () => current,
      () => defaults,
    ),
    change,
  ] as const
}
