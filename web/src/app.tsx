import { lazy, startTransition, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { desktop, getConfig, message, offlineConfig, type Config } from './platform'
import { ConfigContext, Logo, Spinner, Toast, ToastContext } from './ui'
const Workspace = lazy(() => import('./Workspace'))
const Site = lazy(() => import('./site/Site'))
const SharePage = lazy(() => import('./SharePage'))

export function App({ route }: { route?: string } = {}) {
  const [config, setConfig] = useState<Config>(offlineConfig)
  const [unavailable, fail] = useState('')
  const [ready, setReady] = useState(false)
  const [notice, setNotice] = useState<{ text: string; error: boolean | 'info' }>()
  const timer = useRef<number>(0)
  const toast = useCallback((text: string, error: boolean | 'info' = false) => {
    clearTimeout(timer.current)
    setNotice({ text, error })
    timer.current = window.setTimeout(() => setNotice(undefined), error === true ? 5200 : 2500)
  }, [])
  const refresh = useCallback(async () => {
    try {
      const c = await getConfig()
      startTransition(() => {
        setConfig(c)
        fail('')
      })
      return c
    } catch (e) {
      fail(message(e))
      return null
    } finally {
      startTransition(() => setReady(true))
    }
  }, [])
  useEffect(() => {
    void refresh()
    const reload = () => {
      void refresh()
    }
    window.addEventListener('online', reload)
    return () => {
      clearTimeout(timer.current)
      window.removeEventListener('online', reload)
    }
  }, [])
  const path = route || location.pathname
  return (
    <ConfigContext.Provider value={config}>
      <ToastContext.Provider value={toast}>
        <Suspense
          fallback={
            <div className="screen-load">
              <div className="loading-mark">
                <Logo />
                <Spinner size={18} />
              </div>
            </div>
          }
        >
          {desktop || path.startsWith('/app') ? (
            <Workspace ready={ready} unavailable={unavailable} refresh={refresh} />
          ) : path.startsWith('/s/') ? (
            <SharePage id={path.split('/')[2]} />
          ) : (
            <Site page={path} ready={ready} />
          )}
        </Suspense>
        {notice && <Toast {...notice} />}
      </ToastContext.Provider>
    </ConfigContext.Provider>
  )
}
