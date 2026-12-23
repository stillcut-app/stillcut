import { plain } from './sidecars'

export type ArchiveMember = {
  archive: string
  name: string
  webkitRelativePath: string
  size: number
  lastModified: number
  open: (signal: AbortSignal, progress?: (bytes: number) => void) => Promise<File>
}
export type Input = File | ArchiveMember
export type Notice = { name: string; note: string }
export type Archive = {
  files: ArchiveMember[]
  entries: number
  expanded: number
  size: number
  close: () => Promise<void>
}
export type Selection = { files: File[]; archives: Archive[]; notices: Notice[] }
export const initialSelection = (): Selection => ({ files: [], archives: [], notices: [] })
export const archiveMediaLimit = 512 * 1024 ** 2
const archiveLimit = 8 * 1024 ** 3
const entryLimit = 10_000
export class ImportIssue extends Error {}

export function release(input: Selection, keep?: Selection) {
  for (const zip of input.archives) {
    if (!keep?.archives.includes(zip)) void zip.close().catch(() => {})
  }
}

// Keep member identities stable through “Add files”. A cancellation only
// releases newly selected archives and preserves the previous review.
export async function extend(
  prior: Selection,
  additions: File[],
  signal: AbortSignal,
  progress: (text: string) => void,
): Promise<Selection> {
  const next = {
    files: [...prior.files],
    archives: [...prior.archives],
    notices: [...prior.notices],
  }
  let bytes = prior.archives.reduce((sum, a) => sum + a.size, 0)
  let remaining = archiveLimit - prior.archives.reduce((sum, a) => sum + a.expanded, 0)
  let slots = entryLimit - prior.archives.reduce((sum, a) => sum + a.entries, 0)
  try {
    for (const file of additions) {
      signal.throwIfAborted()
      if (!/\.zip$/i.test(file.name)) {
        next.files.push(file)
        continue
      }
      const name = plain(file.name, 150) || 'ZIP'
      // Selecting a folder isn't permission to open every archive in it.
      if (file.webkitRelativePath) {
        next.notices.push({ name, note: 'Select this ZIP directly to include its contents.' })
        continue
      }
      try {
        if (file.size + bytes > archiveLimit)
          throw new ImportIssue('Choose up to 8 GiB of ZIP files at once.')
        if (!slots) throw new ImportIssue('Choose ZIPs with at most 10,000 entries in total.')
        progress('Opening ' + name)
        const { inspect } = await import('./archive')
        signal.throwIfAborted()
        const zip = await inspect(file, name, { remaining, slots }, signal, progress)
        next.archives.push(zip)
        slots -= zip.entries
        bytes += zip.size
        remaining -= zip.expanded
        if (!zip.files.length) next.notices.push({ name, note: 'This ZIP contains no visible files.' })
      } catch (error) {
        signal.throwIfAborted()
        next.notices.push({
          name,
          note:
            error instanceof ImportIssue
              ? error.message
              : 'Couldn’t open this ZIP. Try the extracted folder.',
        })
      }
    }
    return next
  } catch (error) {
    release(next, prior)
    throw error
  }
}
