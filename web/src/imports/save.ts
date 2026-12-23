import { loadMedia } from '../engine/media'
import { createProject } from '../engine/model'
import { createWork, makeThumb, persist, type Work } from '../projects'
import type { Entry } from './catalog'
import { editableCaptions } from './sidecars'
import { ImportIssue } from './sources'

type Checking = { state: 'unpacking' | 'checking'; bytes: number }
export type Progress = Checking | { state: 'decoding' | 'saving' }
export type Result =
  { state: 'saved'; note?: string } | { state: 'duplicate' } | { state: 'failed'; note: string }
type Report = (value: Progress) => void
type Policy = { skipDuplicates: boolean; captions: boolean }
const chunkBytes = 4 * 1024 * 1024

// Keep a bounded working set even for multi-gigabyte recordings. The stable
// key represents the byte length and all fixed-size chunks, never the filename.
async function fingerprint(file: File, signal: AbortSignal, report: Report) {
  const sums = new Uint8Array(32 * Math.ceil(file.size / chunkBytes))
  let next = performance.now() + 120
  for (let offset = 0; offset < file.size; offset += chunkBytes) {
    signal.throwIfAborted()
    const bytes = await file.slice(offset, offset + chunkBytes).arrayBuffer()
    signal.throwIfAborted()
    sums.set(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (32 * offset) / chunkBytes)
    if (performance.now() >= next) {
      report({ state: 'checking', bytes: offset + bytes.byteLength })
      next = performance.now() + 120
    }
  }
  signal.throwIfAborted()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', sums))
  return 'v1-' + file.size + '-' + Array.from(digest, b => b.toString(16).padStart(2, '0')).join('')
}

// Do not pass an arbitrary File MIME, an SVG or a remote playlist to a
// browser media element. Decoding the complete source is still mandatory.
async function safeSource(file: File, video: boolean, original = false) {
  const ext = file.name.split('.').at(-1)?.toLowerCase()
  const bytes = new Uint8Array(await file.slice(0, 32).arrayBuffer())
  const code = (start: number, n: number) => String.fromCharCode(...bytes.slice(start, start + n))
  const iso = code(4, 4) === 'ftyp'
  if (original && !iso) throw new ImportIssue('This take is not a standalone MP4. Export it from Cap.')
  let type = ''
  if (video) {
    if (code(0, 4) === '\x1a\x45\xdf\xa3') type = 'video/webm'
    else if (iso || (ext === 'mov' && ['moov', 'mdat', 'wide', 'free'].includes(code(4, 4))))
      type = ext === 'mov' ? 'video/quicktime' : ext === 'm4v' ? 'video/x-m4v' : 'video/mp4'
  } else if (code(0, 8) === '\x89PNG\r\n\x1a\n') type = 'image/png'
  else if (code(0, 3) === '\xff\xd8\xff') type = 'image/jpeg'
  else if (code(0, 4) === 'RIFF' && code(8, 4) === 'WEBP') type = 'image/webp'
  else if (['GIF87a', 'GIF89a'].includes(code(0, 6))) type = 'image/gif'
  else if (iso && /^(avif|avis)$/.test(code(8, 4))) type = 'image/avif'
  else if (iso && /^(hei[cfms]|mif1|msf1)$/.test(code(8, 4))) type = 'image/heic'
  if (!type) throw new Error('Unsupported media signature')
  return file.slice(0, file.size, type)
}

export async function saveEntry(
  entry: Entry,
  known: Set<string>,
  options: Policy,
  report: Report,
  signal: AbortSignal,
): Promise<Result> {
  let saving = false
  try {
    signal.throwIfAborted()
    const { file: input, title, video, extras, provider, name } = entry
    let file: File
    if ('archive' in input) {
      report({ state: 'unpacking', bytes: 0 })
      file = await input.open(signal, bytes => report({ state: 'unpacking', bytes }))
    } else file = input
    signal.throwIfAborted()
    report({ state: 'checking', bytes: 0 })
    const source = await safeSource(file, video, entry.original)
    const importKey = await fingerprint(file, signal, report)
    signal.throwIfAborted()
    if (options.skipDuplicates && known.has(importKey)) return { state: 'duplicate' }
    report({ state: 'decoding' })
    const media = await loadMedia(source, video, signal)
    let work: Work
    let note: string | undefined
    try {
      work = await createWork(source, title, video, media.duration)
      const thumb = makeThumb(media.element)
      if (!thumb || !media.width || !media.height) throw new Error('Missing media preview')
      const created =
        extras.created ||
        (file.lastModified > 0 ? Math.min(file.lastModified / 1000, work.created) : work.created)
      const doc = createProject(media)
      if (extras.cues?.length && video) {
        work.transcript = extras.cues
          .filter(c => c.start < media.duration)
          .sort((a, b) => a.start - b.start)
          .slice(0, 4096)
          .map(c => ({ ...c, end: Math.min(c.end, media.duration) }))
      }
      if (extras.cues?.length && video && options.captions) {
        const { captions, changed } = editableCaptions(extras.cues, media.duration)
        doc.captions = captions
        if (changed) note = 'Check caption timing. Some cues needed trimming or could only be kept as text.'
      }
      const transcript =
        extras.transcript ||
        extras.cues
          ?.map(c => c.text)
          .join('\n')
          .slice(0, 500000)
      work.importKey = importKey
      work.importDetails = {
        provider,
        fileName: name,
        description: extras.description,
        transcript,
        chapters: extras.chapters,
      }
      Object.assign(work, {
        width: media.width,
        height: media.height,
        thumb,
        created,
        updated: extras.updated || created,
        tags: extras.tags || [],
        star: extras.star || false,
        doc,
      })
    } finally {
      media.dispose()
    }
    signal.throwIfAborted()
    report({ state: 'saving' })
    // A project already committing to IndexedDB must finish atomically. A
    // pending cancellation prevents the next file from being opened.
    saving = true
    await persist(work)
    known.add(importKey)
    return { state: 'saved', note }
  } catch (e) {
    signal.throwIfAborted()
    if (e instanceof ImportIssue) return { state: 'failed', note: e.message }
    if (e instanceof DOMException && e.name === 'QuotaExceededError')
      return { state: 'failed', note: 'Not enough local storage. Free some space and try again.' }
    return {
      state: 'failed',
      note: saving
        ? 'Could not save this project. Check local storage.'
        : 'Could not read this file. Try a playable MP4, WebM, JPG or PNG.',
    }
  }
}
