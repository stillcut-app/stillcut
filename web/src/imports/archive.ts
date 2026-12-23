// This module is loaded only after an explicit ZIP selection. The custom
// entry uses native streams, without bundled workers, remote code or WASM.
import {
  BlobReader,
  ERR_AMBIGUOUS_ARCHIVE,
  ERR_ENCRYPTED_CENTRAL_DIRECTORY,
  ERR_UNSAFE_FILENAME,
  ZipReader,
  type Entry,
  type FileEntry,
} from '@zip.js/zip.js/lib/zip-core-custom.js'
import { archiveMediaLimit, ImportIssue, type Archive, type ArchiveMember } from './sources'

const unsafe = 'Skipped this ZIP because it contains an unsafe path or link.'
const locked = 'Encrypted ZIP. Unlock it on your device and choose the extracted files.'
const ambiguous = 'Conflicting ZIP entries. Choose a fresh export with unique file paths.'
const damaged = 'ZIP integrity check failed. Choose an intact copy of this file.'
const directoryLimit = 8 * 1024 ** 2

// zip.js reads directory metadata with random access, before yielding files.
// Bound that allocation as well as the actual data streams below.
class BoundedReader extends BlobReader {
  override readUint8Array(index: number, length: number) {
    if (!Number.isSafeInteger(length) || length < 0 || length > directoryLimit)
      throw new ImportIssue('ZIP directory too large. Choose a smaller archive.')
    return super.readUint8Array(index, length)
  }
}

function safePath(entry: Entry, seen: Set<string>) {
  const path = entry.filename.replace(/\/$/, '')
  const normalized = path.normalize('NFKC')
  const parts = normalized.split('/')
  const type = (entry.unixMode ?? 0) & 0o170000
  if (
    entry.symlink ||
    (type && type !== 0o100000 && type !== 0o040000) ||
    path.length > 1024 ||
    parts.length > 32 ||
    parts.length !== path.split('/').length ||
    /[\\:\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ufffd]/.test(normalized) ||
    parts.some(p => !p || p.length > 255 || p === '.' || p === '..' || /[. ]$/.test(p))
  )
    throw new ImportIssue(unsafe)
  const key = normalized.toLowerCase()
  if (seen.has(key)) throw new ImportIssue(ambiguous)
  seen.add(key)
  if (parts.some(p => p.startsWith('.') || p.toLowerCase() === '__macosx')) return
  if (entry.msdosAttributes?.hidden || entry.msdosAttributes?.system) return
  return path
}

async function extract(
  entry: FileEntry,
  name: string,
  lastModified: number,
  signal: AbortSignal,
  progress?: (bytes: number) => void,
) {
  signal.throwIfAborted()
  if (entry.uncompressedSize > archiveMediaLimit) throw new ImportIssue('Extract large files first.')
  if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8)
    throw new ImportIssue('Unsupported ZIP compression. Choose a stored or Deflate ZIP.')
  if (entry.compressionMethod === 8 && typeof DecompressionStream === 'undefined')
    throw new ImportIssue('This browser needs an extracted folder.')
  let written = 0
  let next = performance.now() + 100
  // Avoid a preallocated buffer based on an untrusted size. Response consumes
  // bytes with backpressure, while the transform enforces the declared bound.
  const output = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      signal.throwIfAborted()
      written += chunk.byteLength
      if (written > entry.uncompressedSize) throw new ImportIssue(damaged)
      controller.enqueue(chunk)
      if (progress && performance.now() >= next) {
        progress(written)
        next = performance.now() + 100
      }
    },
  })
  try {
    const [blob] = await Promise.all([
      new Response(output.readable).blob(),
      entry.getData(output.writable, { signal, checkCrc32: true, checkOverlappingEntry: true }),
    ])
    signal.throwIfAborted()
    if (blob.size !== entry.uncompressedSize || written !== blob.size) throw new ImportIssue(damaged)
    return new File([blob], name, { lastModified })
  } catch {
    await output.writable.abort().catch(() => {})
    signal.throwIfAborted()
    throw new ImportIssue(damaged)
  }
}

export async function inspect(
  file: File,
  label: string,
  budget: { remaining: number; slots: number },
  signal: AbortSignal,
  progress: (text: string) => void,
): Promise<Archive> {
  const reader = new ZipReader(new BoundedReader(file), {
    useWebWorkers: false,
    useCompressionStream: true,
    strictness: 'strict',
    filenameValidation: 'strict',
    maxAppendedDataSize: 0,
  })
  const files: ArchiveMember[] = []
  const seen = new Set<string>()
  // Model selecting a folder, including ZIPs with a Cap package at their root.
  const root = label.replace(/(?:\.cap)?\.zip$/i, '').replace(/^[. ]+/, '') || 'Archive'
  let expanded = 0,
    entries = 0,
    declared = 0,
    next = performance.now() + 35
  try {
    const listing = reader.getEntriesGenerator({
      signal,
      onprogress: (_, total) => {
        declared = total
      },
    })
    for await (const entry of listing) {
      signal.throwIfAborted()
      if (declared > budget.slots || ++entries > budget.slots)
        throw new ImportIssue('Choose ZIPs with at most 10,000 entries in total.')
      if (performance.now() >= next) {
        progress('Checking ' + label + ' · ' + entries.toLocaleString() + ' entries')
        await new Promise<void>(resolve => setTimeout(resolve, 0))
        signal.throwIfAborted()
        next = performance.now() + 35
      }
      const path = safePath(entry, seen)
      if (entry.encrypted || entry.extraFieldAES || entry.bitFlag?.strongEncryption)
        throw new ImportIssue(locked)
      const size = entry.uncompressedSize
      if (!Number.isSafeInteger(size) || size < 0 || (expanded += size) > budget.remaining)
        throw new ImportIssue('ZIP contents exceed 8 GiB. Choose a smaller archive.')
      if (entry.directory || !path) continue
      const name = path.split('/').at(-1)!
      const lastModified = entry.lastModDate?.getTime() || file.lastModified
      files.push({
        archive: label,
        webkitRelativePath: root + '/' + path,
        name,
        size,
        lastModified,
        open: (signal, progress) => extract(entry, name, lastModified, signal, progress),
      })
    }
    return {
      files,
      entries,
      expanded,
      size: file.size,
      close: async () => {
        // The summary only needs names and sizes, not handles to source archives.
        for (const member of files) member.open = closed
        await reader.close()
      },
    }
  } catch (error) {
    await reader.close()
    signal.throwIfAborted()
    if (error instanceof Error) {
      if (error.message === ERR_UNSAFE_FILENAME) throw new ImportIssue(unsafe)
      if (error.message === ERR_AMBIGUOUS_ARCHIVE) throw new ImportIssue(ambiguous)
      if (error.message === ERR_ENCRYPTED_CENTRAL_DIRECTORY) throw new ImportIssue(locked)
    }
    throw error
  }
}

async function closed(): Promise<never> {
  throw new ImportIssue('Select this ZIP again to reopen it.')
}
