import { useState, useCallback, useEffect, useRef } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { desktop, message } from './platform'
import { useToast } from './ui'

type Release = { current: string; version?: string | null }
type State = { version?: string; checking: boolean; checked: boolean; problem?: string }
export type UpdateState = State & { check: () => Promise<void> }

export function useUpdateChecks(enabled: boolean): UpdateState {
  const [state, set] = useState<State>({ checking: false, checked: false })
  const pending = useRef(false),
    last = useRef(0),
    notified = useRef('')
  const toast = useToast()
  const check = useCallback(
    async (automatic = false) => {
      if (!desktop || pending.current) return
      pending.current = true
      last.current = Date.now()
      set(prev => ({ ...prev, checking: true, problem: undefined }))
      try {
        const { version } = await invoke<Release>('update_check')
        set({ checking: false, checked: true, version: version || undefined })
        if (automatic && version && notified.current !== version) {
          notified.current = version
          toast('Stillcut ' + version + ' is ready. Open Settings → Update available to review it.', 'info')
        }
      } catch (e) {
        set({ checking: false, checked: false, problem: message(e) })
      } finally {
        pending.current = false
      }
    },
    [toast],
  )
  useEffect(() => {
    if (!desktop || !enabled) return
    const run = () => {
      if (Date.now() - last.current >= 12 * 3600 * 1000 && !document.hidden) void check(true)
    }
    const launch = window.setTimeout(run, 3600)
    const timer = window.setInterval(run, 5 * 60 * 1000)
    document.addEventListener('visibilitychange', run)
    return () => {
      clearTimeout(launch)
      clearInterval(timer)
      document.removeEventListener('visibilitychange', run)
    }
  }, [enabled, check])
  return { ...state, check }
}
