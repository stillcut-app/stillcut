import { api, cancelled, downloadProject, forgetFile, href, openLibrary, upload } from '../platform'
import { createWork, listProjects, persist, projectById, type Saved, type Work } from '../projects'

export type CloudItem = {
  id: string
  title: string
  video: boolean
  mime: string
  bytes: number
  width: number
  height: number
  duration: number
  created: number
  updated: number
  revision: number
}
type Remote = CloudItem & { snapshot: unknown }
export type Cue = NonNullable<Work['transcript']>[number]
export type Highlight = { start: number; end: number; title: string; reason: string }
const projectPath = (id: string) => {
  if (!/^[\w-]{22}$/.test(id)) throw new Error('Unknown project ID.')
  return '/api/projects/' + id
}
export async function activeDevice(origin: string, signal: AbortSignal) {
  if (href() !== origin) throw new Error('Reconnect to this project’s server in Settings.')
  const session = await openLibrary()
  if (signal.aborted) throw cancelled()
  const device = session.devices.find(d => d.current)?.id
  if (href() !== origin || !device)
    throw new Error('Your server or library changed. Review Settings and try again.')
  return device
}

export function prepareSnapshot(work: Work) {
  const { doc, thumb, cursor, mode, star, tags, points, transcript, importDetails, clip } = work
  return { version: 1, doc, thumb, cursor, mode, star, tags, points, transcript, importDetails, clip }
}

export async function syncProject(
  work: Work,
  asNew: boolean,
  origin: string,
  signal: AbortSignal,
  progress: (value: number) => void,
): Promise<NonNullable<Saved['cloud']>> {
  const snapshot = prepareSnapshot(work)
  if (new Blob([JSON.stringify(snapshot)]).size > 1900000)
    throw new Error('These edits exceed 1.9 MB. Try a smaller custom background.')
  const { validate } = await import('./validate')
  validate(snapshot)
  const linked = asNew ? undefined : work.cloud
  const device = await activeDevice(linked?.origin ?? origin, signal)
  const remote =
    linked ?? (await upload<Remote>(work.source, work.title, work.video, 0, progress, signal, device, true))
  const path = projectPath(remote.id)
  const verify = () => {
    if (origin !== href())
      throw new Error('Your server changed. Check your cloud projects before trying again.')
  }
  try {
    verify()
    if (signal.aborted) throw cancelled()
    // Once committed, always acknowledge the revision, even if Cancel was
    // pressed on the last frame. Otherwise the next write could conflict.
    progress(1)
    const result = await api<Remote>(
      path,
      'PATCH',
      { revision: remote.revision, title: work.title, snapshot },
      undefined,
      { device },
    )
    verify()
    return { origin, id: result.id, revision: result.revision, syncedAt: work.updated }
  } catch (e) {
    if (!linked && href() === origin) {
      // Only remove an unedited provisional upload. A concurrent device may
      // already have committed a version (including a timed out response).
      const live = await api<Remote>(path, 'GET', undefined, undefined, { device }).catch(() => null)
      if (live?.revision === remote.revision && href() === origin)
        await api(path, 'DELETE', { revision: remote.revision }, undefined, { device }).catch(() => {})
    }
    throw e
  }
}

export async function openCloud(item: CloudItem, device: string, signal: AbortSignal) {
  const origin = href()
  const remote = await api<Remote>(projectPath(item.id), 'GET', undefined, undefined, { signal, device })
  if (remote.id !== item.id || remote.video !== item.video || !Number.isSafeInteger(remote.revision))
    throw new Error('This project has changed. Refresh and try again.')
  const { validate } = await import('./validate')
  const snapshot = validate(remote.snapshot)
  const local = (await listProjects()).find(
    x =>
      x.cloud?.origin === origin &&
      x.cloud.id === item.id &&
      x.cloud.revision === remote.revision &&
      x.updated <= x.cloud.syncedAt,
  )
  if (signal.aborted || origin !== href()) throw cancelled()
  if (local) return projectById(local.id)
  // Never replace a dirty local project. Opening a newer cloud version
  // creates an independent local copy and its own revision guard.
  const source = await downloadProject(item.id, device, signal)
  let work: Work | undefined
  try {
    if (signal.aborted || href() !== origin) throw cancelled()
    work = await createWork(source, remote.title, remote.video, remote.duration)
    Object.assign(work, snapshot, {
      width: remote.width,
      height: remote.height,
      created: remote.created,
      cloud: { origin, id: remote.id, revision: remote.revision, syncedAt: work.updated },
    })
    if (signal.aborted || href() !== origin) throw cancelled()
    await persist(work)
    return work
  } catch (e) {
    const path = work?.source ?? source
    if (typeof path === 'string') await forgetFile(path).catch(() => {})
    throw e
  }
}

export async function transcribe(cloud: NonNullable<Work['cloud']>, signal: AbortSignal): Promise<Cue[]> {
  const device = await activeDevice(cloud.origin, signal)
  const cues = await api<Cue[]>(projectPath(cloud.id) + '/transcript', 'POST', {}, undefined, {
    signal,
    device,
  })
  return (await import('./validate')).validateCues(cues)
}
export async function propose(
  cues: Cue[],
  instruction: string,
  signal: AbortSignal,
  local: boolean,
): Promise<Highlight[]> {
  if (local) {
    const { invoke } = await import('@tauri-apps/api/core')
    if (signal.aborted) throw cancelled()
    const stop = () => void invoke('assistant_cancel').catch(() => {})
    signal.addEventListener('abort', stop, { once: true })
    try {
      const result = await invoke<Highlight[]>('assistant_plan', { cues, instruction })
      if (signal.aborted) throw cancelled()
      return result
    } finally {
      signal.removeEventListener('abort', stop)
    }
  }
  const device = await activeDevice(href(), signal)
  return api<Highlight[]>('/api/assist/plan', 'POST', { cues, instruction }, undefined, { signal, device })
}
export function localAssistant() {
  try {
    return localStorage.getItem('sc-assistant') === 'chatgpt'
  } catch {
    return false
  }
}
export function autoTranscript(provider: string, server: string, device: string) {
  try {
    return localStorage.getItem('sc-transcribe') === JSON.stringify([provider, server, device])
  } catch {
    return false
  }
}
