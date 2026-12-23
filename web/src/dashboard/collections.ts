import { useCallback, useEffect, useRef, useState } from 'react'
import { id, message } from '../platform'

export type Section =
  'local' | 'favorites' | 'clips' | 'cloud' | 'remote' | 'templates' | `collection:${string}`
export type Collection = {
  id: string
  name: string
  color: string
  items: string[]
  revision: number
}
export const colors = ['#2589ee', '#825ce4', '#d65799', '#df6a37', '#dca224', '#18a183', '#65748b']
export const collectionKey = (id: string): Section => `collection:${id}`
const changes = 'sc-collections-changed'
type Row = Collection & { normalized: string }

// Store local membership independently. Grouping a large video should never
// need to load its media, change a cloud revision, or make another copy.
let db: Promise<IDBDatabase> | undefined
function database() {
  return (db ??= new Promise<IDBDatabase>((ok, fail) => {
    const req = indexedDB.open('stillcut-collections', 1)
    req.onupgradeneeded = () =>
      req.result
        .createObjectStore('folders', { keyPath: 'id' })
        .createIndex('normalized', 'normalized', { unique: true })
    req.onsuccess = () => {
      const current = req.result
      current.onversionchange = current.onclose = () => {
        db = undefined
        current.close()
      }
      ok(current)
    }
    req.onerror = () => {
      db = undefined
      fail(req.error)
    }
  }))
}
async function load(): Promise<Collection[]> {
  const d = await database()
  return new Promise((ok, fail) => {
    const req = d.transaction('folders').objectStore('folders').getAll()
    req.onerror = () => fail(req.error)
    req.onsuccess = () =>
      ok(
        (req.result as Collection[]).sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { numeric: true }),
        ),
      )
  })
}
async function mutate(key: string, update: (current?: Row) => Collection | undefined) {
  const d = await database()
  await new Promise<void>((ok, fail) => {
    const tx = d.transaction('folders', 'readwrite')
    const table = tx.objectStore('folders')
    const req = table.get(key)
    let issue: unknown
    tx.onabort = () =>
      fail(
        issue ||
          (tx.error?.name === 'ConstraintError'
            ? new Error('You already have a collection with that name.')
            : tx.error || new Error('Couldn’t save your collection.')),
      )
    tx.oncomplete = () => ok()
    req.onsuccess = () => {
      try {
        const next = update(req.result)
        if (!next) return void table.delete(key)
        const name = next.name.trim()
        if (!name || name.length > 64) throw new Error('Choose a name up to 64 characters long.')
        table.put({
          ...next,
          id: key,
          name,
          normalized: name.normalize('NFKC').toLowerCase(),
          revision: (req.result?.revision ?? 0) + 1,
        })
      } catch (e) {
        issue = e
        tx.abort()
      }
    }
  })
}
function stillHere(current?: Collection): asserts current is Collection {
  if (!current) throw new Error('This collection was removed in another window.')
}

export function useCollections() {
  const [folders, set] = useState<Collection[]>([])
  const [problem, error] = useState('')
  const [ready, done] = useState(false)
  const latest = useRef(0)
  const channel = useRef<BroadcastChannel | null>(null)
  const reload = useCallback(async () => {
    const request = ++latest.current
    try {
      const all = await load()
      if (request === latest.current) {
        set(all)
        error('')
      }
    } catch (e) {
      if (request === latest.current) error('Local collections are unavailable. ' + message(e))
    } finally {
      if (request === latest.current) done(true)
    }
  }, [])
  useEffect(() => {
    void reload()
    try {
      channel.current = new BroadcastChannel(changes)
      channel.current.onmessage = reload
    } catch {
      /* Refresh on focus for browsers without cross-window messaging. */
    }
    window.addEventListener('focus', reload)
    return () => {
      ++latest.current
      window.removeEventListener('focus', reload)
      channel.current?.close()
      channel.current = null
    }
  }, [reload])
  async function commit(key: string, fn: Parameters<typeof mutate>[1]) {
    await mutate(key, fn)
    channel.current?.postMessage('refresh')
    await reload()
    return key
  }
  return {
    folders,
    problem,
    ready,
    create: (name: string, color: string, items: string[] = []) =>
      commit(id(), () => ({ id: '', name, color, items: [...new Set(items)], revision: 0 })),
    edit: (folder: Collection, name: string, color: string) =>
      commit(folder.id, row => {
        stillHere(row)
        if (row.name !== folder.name || row.color !== folder.color)
          throw new Error('Collection renamed elsewhere. Reopen to review it.')
        return { ...row, name, color }
      }),
    members: (key: string, items: string[], add: boolean) =>
      commit(key, row => {
        stillHere(row)
        const keys = new Set(row.items)
        for (const entry of items)
          if (add) keys.add(entry)
          else keys.delete(entry)
        return { ...row, items: [...keys] }
      }),
    remove: (folder: Collection) =>
      commit(folder.id, row => {
        stillHere(row)
        if (row.revision !== folder.revision)
          throw new Error('This collection changed. Reopen it before deleting.')
        return undefined
      }),
  }
}
export type Collections = ReturnType<typeof useCollections>
