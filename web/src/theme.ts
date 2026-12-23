export type Appearance = 'light' | 'dark' | 'system'

const media = '(prefers-color-scheme: dark)'
const key = 'sc-theme'
let current: Appearance = 'light'
const subscribers = new Set<() => void>()

export const appearance = () => current
export function watchAppearance(update: () => void) {
  subscribers.add(update)
  return () => {
    subscribers.delete(update)
  }
}

function apply(value: string | null) {
  current = value === 'dark' || value === 'system' ? value : 'light'
  const dark = current === 'dark' || (current === 'system' && matchMedia(media).matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  subscribers.forEach(fn => fn())
}

export function changeAppearance(value: Appearance) {
  apply(value)
  try {
    localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

// Install once before mounting React. A system appearance change should also
// repaint an idle editor, a public guide or the recorder between captures.
export function followAppearance() {
  let saved: string | null = null
  try {
    saved = localStorage.getItem(key)
    if (!saved) saved = JSON.parse(localStorage.getItem('sc-prefs') || '{}')?.theme
  } catch {
    // Appearance still works for the current page with storage disabled.
  }
  apply(saved)
  const scheme = matchMedia(media)
  const whenSystem = () => {
    if (current === 'system') apply(current)
  }
  const changed = (event: StorageEvent) => {
    if (event.key === key || event.key === null) apply(event.newValue)
  }
  window.addEventListener('storage', changed)
  scheme.addEventListener('change', whenSystem)
  return () => {
    window.removeEventListener('storage', changed)
    scheme.removeEventListener('change', whenSystem)
  }
}
