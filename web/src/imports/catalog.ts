import {
  csvRows,
  fields,
  lookup,
  plain,
  readCues,
  readExtras,
  readSubtitles,
  titleOf,
  type Extras,
  type Fields,
  type Provider,
} from './sidecars'
import { archiveMediaLimit, ImportIssue, type Input, type Notice, type Selection } from './sources'

export type Entry = {
  file: Input
  name: string
  video: boolean
  provider: Provider
  title: string
  extras: Extras
  original?: true
}
export type Unrendered = {
  projects: { root: string; files: Input[] }[]
  remaining: number
}
export type Batch = {
  items: Entry[]
  notices: Notice[]
  unrendered?: Unrendered
}
type Pick = {
  file: Input
  path: string
  folder: string
  ext: string
  name: string
  stem: string
  cap?: string
}
const videoTypes = ['mp4', 'm4v', 'mov', 'webm']
const imageTypes = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic', 'avif']
const textTypes = ['vtt', 'srt', 'csv', 'tsv', 'txt', 'json']
export const accept = [...videoTypes, ...imageTypes, ...textTypes, 'zip'].map(ext => '.' + ext).join(',')
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().trim()
const key = (s: string) => normalize(s).replace(/[. _-]+/g, ' ')
const stripMedia = (s: string) => s.replace(/\.(mp4|m4v|mov|webm|png|jpe?g|webp|gif|heic|avif)$/i, '')
const loomId = (s: string) => s.match(/(?:^|[^a-f0-9])([a-f0-9]{32})(?![a-f0-9])/i)?.[1]
const pause = () => new Promise<void>(ok => setTimeout(ok, 0))
const capOutputs = ['output/result.mp4', 'content/output.mp4', 'output.mp4', 'result.mp4']

function resolve(file: Input): Pick | undefined {
  const path = (file.webkitRelativePath || file.name).replaceAll('\\', '/').replace(/^\.\//, '')
  const parts = path.split('/')
  if (
    parts.some(p => !p || p.startsWith('.') || p === '__MACOSX') ||
    /^(thumbs\.db|desktop\.ini)$/i.test(file.name)
  )
    return
  const name = parts.pop()!
  const dot = name.lastIndexOf('.')
  const folder = parts.join('/')
  const index = parts.findIndex(p => /\.cap$/i.test(p))
  return {
    file,
    path,
    folder,
    name,
    stem: dot === -1 ? name : name.slice(0, dot),
    ext: dot === -1 ? '' : name.slice(dot + 1).toLowerCase(),
    cap: index < 0 ? undefined : parts.slice(0, index + 1).join('/'),
  }
}

// Only a unique filename, ID or title can own a sidecar. Equal names in
// different folders can still be resolved against their own siblings.
class Matches {
  private all = new Map<string, Entry | null>()
  private local = new Map<string, Entry | null>()
  private paths = new Map<string, Entry | null>()
  path(entry: Entry, path: string) {
    const alias = normalize(path)
    this.paths.set(alias, this.paths.has(alias) ? null : entry)
  }
  add(entry: Entry, folder: string, name: string) {
    if (!name) return
    const alias = key(name)
    if (!alias) return
    const mark = (map: Map<string, Entry | null>, name: string) => {
      if (!map.has(name)) map.set(name, entry)
      else if (map.get(name) !== entry) map.set(name, null)
    }
    mark(this.all, alias)
    mark(this.local, folder + '\0' + alias)
  }
  find(folder: string, name: string) {
    const k = key(name)
    const local = folder + '\0' + k
    return this.local.has(local) ? this.local.get(local) : this.all.get(k)
  }
  metadata(folder: string, row: Fields) {
    const local = plain(
      lookup(row, 'filename', 'file', 'filepath', 'videofile', 'videofilename', 'sourcefile'),
      500,
    )
    const id = plain(lookup(row, 'videoid', 'recordingid', 'loomid', 'id'), 100)
    const url = lookup(row, 'videourl', 'videolink', 'loomurl', 'shareurl', 'url', 'link')
    const shareId =
      typeof url === 'string' && /^https?:\/\/(?:www\.)?loom\.com\/(?:share|embed)\//i.test(url)
        ? loomId(url)
        : undefined
    const parts = local.split(/[\\/]/)
    const file = parts.at(-1)
    if (file && parts.length > 1) {
      // Only compare labels among selected entries. Never resolve a path on
      // disk or allow a manifest in one archive to refer to another archive.
      if (parts.some(part => !part || part === '..')) return
      const path = parts.filter(p => p !== '.').join('/')
      for (const value of [folder + '/' + path, path, folder.split('/')[0] + '/' + path]) {
        const found = this.paths.get(normalize(value))
        if (found !== undefined) return found
      }
    }
    if (file) {
      const found = this.find(folder, stripMedia(file))
      if (found !== undefined) return found
    }
    return (
      (id && this.find(folder, id)) ||
      (shareId && this.find(folder, shareId)) ||
      this.find(folder, titleOf(row))
    )
  }
}

function sidecarTarget(item: Pick, matches: Matches) {
  const base = stripMedia(item.stem)
  const direct = matches.find(item.folder, base)
  if (direct !== undefined) return direct
  // Product.mp4.en-US.vtt, Product - captions.srt, Product.transcript.txt.
  const stem = stripMedia(
    base
      .replace(
        /[. _-]+(?:subtitles?|captions?|transcript|metadata|chapters?|[a-z]{2}(?:[-_][a-z]{2})?)$/i,
        '',
      )
      .replace(/[. _-]+(?:subtitles?|captions?|transcript)$/i, ''),
  )
  const id = loomId(stem)
  return matches.find(item.folder, stem) ?? (id ? matches.find(item.folder, id) : undefined)
}

export async function catalog(
  selection: Selection,
  provider: Provider,
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
): Promise<Batch> {
  const batch: Batch = { items: [], notices: [...selection.notices] }
  const budget = { remaining: 32 * 1024 * 1024 }
  // Match each ZIP in isolation. Reused names like "Meeting.mp4" and
  // "transcript.txt" are common across separate workspace exports.
  for (const files of [selection.files, ...selection.archives.map(a => a.files)]) {
    signal.throwIfAborted()
    if (files.length) await collect(files, provider, signal, progress, batch, budget)
  }
  if (batch.unrendered) batch.unrendered.remaining = budget.remaining
  return batch
}

async function collect(
  files: Input[],
  provider: Provider,
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
  batch: Batch,
  budget: { remaining: number },
) {
  const first = files[0]
  const prefix = 'archive' in first ? first.archive + ' · ' : ''
  const warn = (item: string, note: string) =>
    batch.notices.push({ name: prefix + (plain(item, 150) || 'File'), note })
  const matches = new Matches()
  const byCap = new Map<string, Entry>()
  const packages = new Map<string, Pick[]>()
  const detached = new Set<string>()
  const supplements: Pick[] = []
  const siblings = new Map<string, Entry | null>()
  const collected: Pick[] = []
  let nextYield = performance.now() + 30
  for (const file of files) {
    if (performance.now() >= nextYield) {
      await pause()
      signal.throwIfAborted()
      nextYield = performance.now() + 30
    }
    const item = resolve(file)
    if (!item) continue
    // A package can lose its .cap suffix when zipped from inside the
    // project. Protect its raw files even when no render exists.
    if (!item.cap && /^recording-meta\.json$/i.test(item.name)) detached.add(item.folder)
    collected.push(item)
  }
  function add(item: Pick, cap?: string) {
    const { file, name, stem, ext } = item
    const video = videoTypes.includes(ext)
    if (!file.size) {
      warn(name, 'This file is empty.')
      return
    }
    if ('archive' in file && file.size > archiveMediaLimit) {
      warn(name, 'Over 512 MiB. Extract this file first, then import it directly.')
      return
    }
    const title =
      plain(
        cap
          ?.split('/')
          .at(-1)
          ?.replace(/\.cap$/i, '') || stem,
      ) || 'Untitled'
    const entry: Entry = {
      file,
      name: plain(name, 200),
      title,
      provider: cap === undefined ? provider : 'cap',
      video,
      extras: {},
    }
    batch.items.push(entry)
    matches.path(entry, item.path)
    const folder = cap ?? item.folder
    if (cap !== undefined) byCap.set(cap, entry)
    else matches.add(entry, folder, stem)
    matches.add(entry, folder, title)
    const id = loomId(title) || loomId(stem)
    if (id) matches.add(entry, folder, id)
    if (video) siblings.set(folder, siblings.has(folder) ? null : entry)
  }

  for (const item of collected) {
    if (performance.now() >= nextYield) {
      await pause()
      signal.throwIfAborted()
      nextYield = performance.now() + 30
    }
    const { name, folder, ext } = item
    if (item.cap === undefined && detached.size) {
      // A folder selected from inside a Cap package can lose its .cap suffix.
      const parents = folder.split('/')
      while (parents.length && parents.at(-1)) {
        const path = parents.join('/')
        if (detached.has(path)) {
          item.cap = path
          break
        }
        parents.pop()
      }
      if (
        item.cap === undefined &&
        detached.has('') &&
        !folder &&
        /^(?:recording-meta|project-config)\.json$|^(?:output|result)\.mp4$/i.test(name)
      )
        item.cap = ''
    }
    if (item.cap !== undefined) {
      const current = packages.get(item.cap) || []
      current.push(item)
      packages.set(item.cap, current)
    } else if (
      /(?:^|\/)(?:content\/segments|segment-\d+)\//i.test(item.path) ||
      ((provider === 'cap' || detached.has('')) && /^(?:camera|display|screen|webcam)\.mp4$/i.test(name))
    )
      warn(name, 'Choose the rendered Cap export instead of a raw track.')
    else if (textTypes.includes(ext)) supplements.push(item)
    else if (videoTypes.includes(ext) || imageTypes.includes(ext)) add(item)
    else
      warn(
        name,
        ext === 'zip'
          ? 'Nested ZIPs are skipped. Select the inner ZIP separately.'
          : ext === 'cap'
            ? 'Choose a project folder or an exported video.'
            : 'Unsupported file type.',
      )
  }
  for (const [root, contents] of packages) {
    const relative = (item: Pick) => item.path.slice(root ? root.length + 1 : 0).toLowerCase()
    const output = capOutputs.map(p => contents.find(item => relative(item) === p)).find(Boolean)
    if (!output) {
      // Retain folder references only. No raw tracks or sidecars from this
      // project enter the normal list, matching pass or import queue.
      const reviewable =
        provider === 'cap' && root && contents.some(item => relative(item) === 'recording-meta.json')
      if (reviewable) {
        batch.unrendered ??= { projects: [], remaining: 0 }
        batch.unrendered.projects.push({ root, files: contents.map(item => item.file) })
      }
      warn(
        root.split('/').at(-1) || 'Cap project',
        reviewable
          ? 'No rendered video. Export in Cap to keep your edits or review unedited takes separately.'
          : 'No rendered video. Export an MP4 in Cap first.',
      )
      continue
    }
    add(output, root)
    for (const item of contents) {
      const path = relative(item)
      if (
        /^(?:recording-meta|project-config)\.json$/.test(path) ||
        /^(?:output\/)?[^/]+\.(?:srt|vtt)$/.test(path) ||
        /^output\/(?:transcript|captions|chapters|output|result)\.txt$/.test(path)
      )
        supplements.push(item)
      else if (/^(?:transcript|captions|chapters)\.txt$/.test(path))
        warn(item.name, 'Cap source text was skipped. Put a transcript of the finished cut in output/.')
    }
  }

  // Read identifying metadata before named sidecars, then prefer external
  // captions exported against the final cut over embedded project timing.
  const priority = (item: Pick) =>
    item.ext === 'csv' || item.ext === 'tsv' ? 0 : item.ext === 'json' ? 1 : item.ext === 'txt' ? 2 : 3
  supplements.sort((a, b) => priority(a) - priority(b))
  const external = new Set<Entry>()
  for (const [i, item] of supplements.entries()) {
    signal.throwIfAborted()
    if (i === 0 || performance.now() >= nextYield) {
      progress(i, supplements.length)
      await pause()
      nextYield = performance.now() + 30
    }
    const { file, name, ext, stem, folder, cap } = item
    const isCap = cap !== undefined
    const config = isCap && /^project-config\.json$/i.test(name)
    const generic = /^(?:captions?|subtitles?|transcript|metadata|chapters?)$/i.test(stem)
    const manifest =
      /^(?:[\w -]*?(?:metadata|videos?|recordings?|library|manifest|insights|exports?|loom|index|data|files?|items?|media|projects?))/i.test(
        stem,
      )
    const direct = isCap ? byCap.get(cap) : sidecarTarget(item, matches)
    let target = direct || (generic && direct !== null ? siblings.get(folder) : undefined)
    if (!target && !['csv', 'tsv'].includes(ext) && !(ext === 'json' && manifest && !isCap)) {
      warn(name, 'No unique matching recording.')
      continue
    }
    if (!file.size || file.size > 4 * 1024 * 1024 || file.size > budget.remaining) {
      warn(name, !file.size ? 'This file is empty.' : 'Metadata exceeds the per-file or batch limit.')
      continue
    }
    budget.remaining -= file.size
    let missed = 0,
      matched = 0
    function apply(entry: Entry | undefined | null, extra: Extras) {
      if (!entry || !Object.keys(extra).length) {
        missed++
        return
      }
      if (extra.cues?.length && !entry.video) {
        warn(name, 'Timed captions require a video.')
        delete extra.cues
      }
      if (extra.cues?.length && ['vtt', 'srt'].includes(ext)) {
        if (external.has(entry)) {
          warn(name, 'Already matched another subtitle file.')
          return
        }
        external.add(entry)
      }
      if (extra.title) {
        entry.title = extra.title
        matches.add(entry, folder, extra.title)
      }
      if (extra.tags && entry.extras.tags)
        extra.tags = [...new Set([...entry.extras.tags, ...extra.tags])].slice(0, 14)
      Object.assign(entry.extras, extra)
      matched++
    }
    try {
      const local = 'archive' in file ? await file.open(signal) : file
      const text = (await local.text()).replace(/^\ufeff/, '')
      signal.throwIfAborted()
      if (ext === 'csv' || ext === 'tsv') {
        for (const row of csvRows(text)) {
          const entry = matches.metadata(folder, row)
          if (entry) apply(entry, readExtras(row))
          else missed++
          if ((missed + matched) % 250 === 0 && performance.now() >= nextYield) {
            await pause()
            signal.throwIfAborted()
            nextYield = performance.now() + 30
          }
        }
      } else if (ext === 'json') {
        const raw: unknown = JSON.parse(text)
        const row = fields(raw)
        const list = isCap
          ? undefined
          : Array.isArray(raw)
            ? raw
            : lookup(row, 'videos', 'recordings', 'items', 'files', 'projects', 'media', 'data')
        if (Array.isArray(list)) {
          if (list.length > 50_000) {
            warn(name, 'Split this manifest into files of at most 50,000 rows.')
            continue
          }
          const cues = target ? readCues(list) : []
          if (cues.length) apply(target, { cues })
          else
            for (const value of list) {
              const record = fields(value)
              const entry = matches.metadata(folder, record)
              if (entry) apply(entry, readExtras(record))
              else missed++
              if ((missed + matched) % 250 === 0 && performance.now() >= nextYield) {
                await pause()
                signal.throwIfAborted()
                nextYield = performance.now() + 30
              }
            }
        } else {
          target = target || matches.metadata(folder, row)
          const extra = readExtras(row, config)
          if (isCap) {
            // Metadata inside a source package can describe trimmed takes.
            // Retain identifying fields, never a raw transcript or notes.
            delete extra.transcript
            delete extra.description
            delete extra.chapters
            if (!config) delete extra.cues
          }
          if (config && !extra.cues && fields(row.get('captions')).get('sourcetimed') === true)
            warn(name, 'Source-time captions were excluded. Export edited SRT or VTT from Cap.')
          if (!config || Object.keys(extra).length) apply(target, extra)
          else continue
        }
      } else if (ext === 'txt') {
        const transcript = plain(text, 500000, true)
        if (/chapters?$/i.test(stem)) apply(target, readExtras(new Map([['chapters', transcript]])))
        else if (transcript) apply(target, { transcript })
      } else {
        const { cues, skipped } = readSubtitles(text)
        if (cues.length) apply(target, { cues })
        if (skipped && cues.length) warn(name, 'Some subtitle cues have invalid timing.')
      }
      if (!matched)
        warn(name, missed ? 'No matching media or recognized metadata.' : 'No readable captions or metadata.')
      else if (missed) warn(name, missed + ' unmatched or unsupported ' + (missed === 1 ? 'row.' : 'rows.'))
    } catch (error) {
      signal.throwIfAborted()
      warn(name, error instanceof ImportIssue ? error.message : 'Could not read all the data in this file.')
    }
  }
  signal.throwIfAborted()
}
