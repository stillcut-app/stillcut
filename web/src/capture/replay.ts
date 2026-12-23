import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { savedFrameRate } from './recording'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { desktop, message } from '../platform'
import { createWork, makeThumb, persist, projectById, type Work } from '../projects'
import { useToast } from '../ui'
import type { VideoQuality } from './types'

interface ReplayStatus {
  displayLabel?: string
  starting: boolean
  stopping: boolean
  active: boolean
  saving: boolean
  seconds: number
  bytes: number
  available: number
  mic: boolean
  systemAudio: boolean
  error?: string | null
}
export interface ReplaySetup {
  seconds: number
  height: number
  fps: number
  quality: VideoQuality
  cursor: boolean
  mic: boolean
  systemAudio: boolean
  microphoneId: string | null
  id: string
}
export const lengths = [15, 30, 60, 120, 300]
export const sizes = [720, 1080, 1440, 2160]
type Preferences = Omit<ReplaySetup, 'id'>
const key = 'stillcut.replay.v1'
export function useReplaySetup(enabled: boolean) {
  const [values, set] = useState<Preferences>(() => {
    let data: Partial<Preferences> = {}
    if (enabled) {
      try {
        data = JSON.parse(localStorage.getItem(key) || '{}') || {}
      } catch {}
    }
    return {
      seconds: data.seconds && lengths.includes(data.seconds) ? data.seconds : 30,
      height: data.height && sizes.includes(data.height) ? data.height : 1080,
      fps: savedFrameRate(data.fps),
      cursor: data.cursor !== false,
      quality: data.quality === 'high' || data.quality === 'compact' ? data.quality : 'balanced',
      // Reopen with audio off. Never persist an armed session.
      mic: false,
      systemAudio: false,
      microphoneId: null,
    }
  })
  const { seconds, height, fps, quality, cursor } = values
  useEffect(() => {
    if (enabled)
      try {
        localStorage.setItem(key, JSON.stringify({ seconds, height, fps, quality, cursor }))
      } catch {}
  }, [enabled, seconds, height, fps, quality, cursor])
  return { values, change: (patch: Partial<Preferences>) => set(old => ({ ...old, ...patch })) }
}
interface Receipt {
  id: string
  path: string
  created: number
  seconds: number
}

const off: ReplayStatus = {
  starting: false,
  stopping: false,
  active: false,
  saving: false,
  seconds: 0,
  available: 0,
  bytes: 0,
  mic: false,
  systemAudio: false,
}
let current = off
const subscribers = new Set<() => void>()
function subscribe(fn: () => void) {
  subscribers.add(fn)
  return () => {
    subscribers.delete(fn)
  }
}
function publish(status: ReplayStatus) {
  // Source selection for a new screenshot can change while replay is on.
  // Keep the armed display label in memory for just this session.
  const displayLabel =
    status.active || status.starting || status.stopping
      ? (status.displayLabel ?? current.displayLabel)
      : undefined
  current = { ...off, ...status, displayLabel }
  for (const fn of subscribers) fn()
}
const snapshot = () => current
export const isReplaying = () => current.active || current.starting || current.stopping
// The editor and library don't need to re-render with the buffer's clock.
export const useReplaying = () => useSyncExternalStore(subscribe, isReplaying, isReplaying)
export const useReplayStatus = () => useSyncExternalStore(subscribe, snapshot, snapshot)

export const stopReplay = () => invoke<void>('replay_stop')
export const saveReplay = () => invoke<void>('replay_save')
export async function startReplay(setup: ReplaySetup, displayLabel: string) {
  if (isReplaying()) return
  const starting = {
    ...off,
    displayLabel,
    starting: true,
    seconds: setup.seconds,
    mic: setup.mic,
    systemAudio: setup.systemAudio,
  }
  publish(starting)
  const pending = current
  try {
    await invoke<void>('replay_start', { ...setup })
    if (current === pending) {
      const status = await invoke<ReplayStatus>('replay_status')
      if (current === pending) publish(status)
    }
  } catch (e) {
    if (current === pending) publish(off)
    throw e
  }
}

// Never hold up an acknowledgment on a media decoder. Revision-checked
// writes also protect edits (including redactions) made during decoding.
async function thumbnail(work: Work, changed: () => void) {
  const { loadProjectMedia } = await import('../projectMedia')
  const media = await loadProjectMedia(work.source, true)
  try {
    const latest = await projectById(work.id)
    if (latest.doc || latest.thumb || latest.revision !== work.revision || latest.updated !== work.updated)
      return
    await persist({
      ...latest,
      thumb: makeThumb(media.element),
      seconds: media.duration || work.seconds,
      width: media.width,
      height: media.height,
    })
    changed()
  } finally {
    media.dispose()
  }
}

async function register(entry: Receipt, changed: () => void) {
  const id = 'replay-' + entry.id
  let work = await projectById(id).catch(() => undefined)
  if (work && work.source !== entry.path) throw new Error('Couldn’t match the file to its replay.')
  if (!work) {
    const date = new Date(entry.created * 1000).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    })
    work = await createWork(entry.path, 'Replay · ' + date, true, entry.seconds)
    work.id = id
    work.updated = work.created = entry.created
    work.tags = ['Replay']
    work.clip = true
    await persist(work)
  }
  await invoke<void>('replay_ack', { id: entry.id })
  changed()
  return work
}

// A crash between saving the file and indexing it leaves a small receipt.
// Drain these serially, never feed them into the auto-upload handoff.
let indexing = Promise.resolve()
let thumbnails = Promise.resolve()
export function useReplayBridge(onChange: () => void) {
  const toast = useToast()
  const changed = useRef(onChange)
  changed.current = onChange
  useEffect(() => {
    if (!desktop) return
    let alive = true
    let version = 0
    const refresh = () => {
      if (alive) changed.current()
    }
    const reconcile = () => {
      indexing = indexing
        .then(async () => {
          if (!alive) return
          const entries = await invoke<Receipt[]>('replay_inbox')
          for (const entry of entries) {
            if (!alive) return
            try {
              const work = await register(entry, refresh)
              if (alive) toast('Replay saved · ' + Math.max(1, Math.round(entry.seconds)) + 's')
              if (!work.thumb && !work.doc) {
                thumbnails = thumbnails.then(() => thumbnail(work, refresh)).catch(() => {})
              }
            } catch {
              if (alive)
                toast('Replay saved on disk. Reopen Stillcut to retry adding it to the library.', true)
            }
          }
        })
        .catch(() => {
          if (alive) toast('Couldn’t read the saved replay list.', true)
        })
    }
    const listeners = [
      listen<ReplayStatus>('stillcut-replay', ({ payload }) => {
        if (!alive) return
        version++
        if (payload.error && current.active) toast(message(payload.error), true)
        publish(payload)
      }),
      listen<Receipt>('stillcut-replay-saved', () => {
        if (alive) reconcile()
      }),
      listen<string>('stillcut-replay-alert', ({ payload }) => {
        if (alive) toast(payload, true)
      }),
    ]
    void Promise.all(listeners)
      .then(async () => {
        const status = await invoke<ReplayStatus>('replay_status')
        if (!alive || !status) return
        if (!version && !isReplaying()) publish(status)
        reconcile()
      })
      .catch(() => {}) // A preview-only webview may omit the native recorder.
    return () => {
      alive = false
      for (const listener of listeners) void listener.then(dispose => dispose()).catch(() => {})
    }
  }, [toast])
}
