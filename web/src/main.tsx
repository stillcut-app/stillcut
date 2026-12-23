import { createRoot, hydrateRoot } from 'react-dom/client'
import '@fontsource-variable/geist'
import './base.css'
import { desktop } from './platform'
import { App } from './app'
let requested: string | null = null
try {
  requested = localStorage.getItem('sc-theme')
} catch {
  /* Storage may be disabled in a private window. */
}
document.documentElement.dataset.theme =
  requested === 'dark' || (requested === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
    ? 'dark'
    : 'light'
document.documentElement.classList.toggle('desktop', desktop)
const root = document.getElementById('root')!
if (!desktop && root.hasChildNodes()) hydrateRoot(root, <App />)
else createRoot(root).render(<App />)
if (!desktop && import.meta.env.PROD && 'serviceWorker' in navigator && location.pathname.startsWith('/app'))
  navigator.serviceWorker.register('/sw.js').catch(() => undefined)
