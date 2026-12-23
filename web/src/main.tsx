import { createRoot, hydrateRoot } from 'react-dom/client'
import '@fontsource-variable/geist'
import './base.css'
import { desktop } from './platform'
import { App } from './app'
import { followAppearance } from './theme'
const stopFollowing = followAppearance()
if (import.meta.hot) import.meta.hot.dispose(stopFollowing)
document.documentElement.classList.toggle('desktop', desktop)
const root = document.getElementById('root')!
if (!desktop && root.hasChildNodes()) hydrateRoot(root, <App />)
else createRoot(root).render(<App />)
if (!desktop && import.meta.env.PROD && 'serviceWorker' in navigator && location.pathname.startsWith('/app'))
  navigator.serviceWorker.register('/sw.js').catch(() => undefined)
