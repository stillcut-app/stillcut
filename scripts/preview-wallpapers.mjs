// Opt in with `node scripts/preview-wallpapers.mjs` for the loopback preview.
// Only --classics can contact Apple, via the verified debug desktop helper.
// Apple artwork stays in this Mac's ignored .data tree. Never stage it in web/dist.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

const classics = process.argv.length === 3 && process.argv[2] === '--classics'
if (process.platform !== 'darwin' || (process.argv.length !== 2 && !classics))
  throw new Error('Run node scripts/preview-wallpapers.mjs [--classics] on macOS.')

const repo = dirname(import.meta.dirname)
const stock = '/System/Library/Desktop Pictures'
const sips = '/usr/bin/sips'
const favorites = ['Big Sur Graphic', 'Ventura Graphic', 'Monterey Graphic', 'Catalina']
const titles = [
  'Sonoma',
  'Radial Sky Blue',
  'Mac Purple',
  'iMac Green',
  'Mac Yellow',
  'iMac Pink',
  'Mac Blue',
  'iMac Blue',
  'iMac Orange',
  'iMac Silver',
  'Mac Pink',
  'iMac Purple',
  'iMac Yellow',
]
// As on desktop, the full data:image/jpeg;base64 URL must fit 1,400,000 characters.
const maxBytes = 1_049_970
const fullEdge = 2560
const thumbEdge = 208

function trusted(path, directory) {
  const stat = lstatSync(path)
  if (stat.uid !== 0 || stat.mode & 0o022 || !(directory ? stat.isDirectory() : stat.isFile()))
    throw new Error(`Expected an unmodified system path at ${path}`)
  return stat
}

for (const path of ['/', '/usr', '/usr/bin', '/System', '/System/Library', stock]) trusted(path, true)
trusted(sips, false)
const item = title => ({ id: title.toLowerCase().replaceAll(' ', '-'), title, system: 'macOS' })
const sources = titles.flatMap(title => {
  const path = join(stock, title + '.heic')
  // The set of preinstalled colours varies by model and system version.
  if (!lstatSync(path, { throwIfNoEntry: false })) return []
  const stat = trusted(path, false)
  if (!stat.size || stat.size > 64 << 20) throw new Error(`Unexpected size for ${title}`)
  return {
    path,
    mtime: stat.mtimeMs,
    info: item(title),
  }
})

// Check each existing directory before descending. Neither inputs nor outputs
// accept symlinks, environment overrides or caller-supplied paths.
function local(path, directory = false) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat && !directory) return
  const valid = directory ? stat?.isDirectory() : stat?.isFile() && stat.nlink === 1
  if (!valid || stat.uid !== process.getuid() || stat.mode & 0o022)
    throw new Error(`Unsafe local preview path at ${path}`)
  return stat
}

function folder(parent, name) {
  const path = join(parent, name)
  if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { mode: 0o700 })
  local(path, true)
  return path
}

const preview = folder(folder(repo, '.data'), 'preview-release')
const output = folder(folder(preview, 'web'), 'local-wallpapers')
const catalog = join(output, 'catalog.json')
local(catalog)

function desktopHelper() {
  let dir = repo
  for (const part of ['desktop', 'target', 'debug']) {
    dir = join(dir, part)
    if (!lstatSync(dir, { throwIfNoEntry: false }))
      throw new Error(
        'Build the debug desktop helper with cargo build --locked --manifest-path desktop/Cargo.toml.',
      )
    local(dir, true)
  }
  const tool = join(dir, 'stillcut-desktop')
  const stat = lstatSync(tool, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.uid !== process.getuid() || stat.mode & 0o022 || !(stat.mode & 0o100))
    throw new Error(
      'Build the debug desktop helper with cargo build --locked --manifest-path desktop/Cargo.toml.',
    )
  return (...args) => {
    try {
      return execFileSync(tool, ['--preview-wallpapers', ...args], {
        timeout: 240_000,
        maxBuffer: 1_400_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      throw new Error(error.stderr?.toString().trim() || 'The desktop wallpaper helper did not complete.')
    }
  }
}

function run(...args) {
  return execFileSync(sips, args, { encoding: 'utf8', timeout: 45_000, stdio: ['ignore', 'pipe', 'pipe'] })
}

function validJPEG(path, edge, minTime) {
  const stat = local(path)
  if (!stat || stat.mtimeMs < minTime || stat.size < 4 || stat.size > maxBytes) return false
  try {
    const meta = run('-g', 'format', '-g', 'pixelWidth', '-g', 'pixelHeight', path)
    const width = Number(meta.match(/pixelWidth:\s*(\d+)/)?.[1])
    const height = Number(meta.match(/pixelHeight:\s*(\d+)/)?.[1])
    return /format:\s*jpeg\b/i.test(meta) && width > 0 && height > 0 && Math.max(width, height) <= edge
  } catch {
    return false
  }
}

// Work outside the served tree and replace each complete JPEG atomically.
// Decode only one HEIC at a time, then derive its thumbnail from that same frame.
const temp = mkdtempSync(join(preview, '.wallpapers-'))
function render(source, dest, edge) {
  const tmp = join(temp, 'frame.jpg')
  for (const [size, quality] of [
    [edge, 87],
    [edge, 79],
    [1920, 79],
    [1440, 76],
    [960, 72],
  ]) {
    if (size > edge) continue
    run(
      '-Z',
      String(size),
      '-s',
      'format',
      'jpeg',
      '-s',
      'formatOptions',
      String(quality),
      source,
      '--out',
      tmp,
    )
    chmodSync(tmp, 0o600)
    if (validJPEG(tmp, edge, 0)) {
      renameSync(tmp, dest)
      return
    }
    rmSync(tmp)
  }
  throw new Error(`Could not fit ${dest} in the local preview image limit.`)
}

// Keep a private receipt outside the served tree. Ordinary offline refreshes
// retain verified classics, and repeated opt-ins reuse them without a request.
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
function classic(info, helper, index) {
  const full = join(output, info.id + '.jpg')
  const thumb = join(output, info.id + '-thumb.jpg')
  const receipt = join(preview, '.stock-' + info.id + '.sha256')
  const saved = local(receipt)
  const cached =
    validJPEG(full, fullEdge, 0) &&
    saved?.size === 64 &&
    sha256(readFileSync(full)) === readFileSync(receipt, 'utf8')
  if (!cached) {
    if (!helper) return false
    const match = index.find(row => row?.title === info.title && row.system === 'macOS')
    if (!match || !/^[a-zA-Z0-9_-]{22}$/.test(match.id))
      throw new Error('Unavailable in the Apple catalogue on this Mac.')
    if (match.downloadBytes)
      console.log(`Requesting ${info.title} from Apple (${Math.ceil(match.downloadBytes / 1e6)} MB)…`)
    let bytes = helper(match.downloadBytes ? 'download' : 'full', match.id)
    const frame = join(temp, info.id + '.jpg')
    writeFileSync(frame, bytes, { mode: 0o600, flag: 'wx' })
    // The local HTTP loader reserves a few more bytes than the native
    // base64 limit. Fit an image that lands in that small gap before caching.
    if (bytes.length > maxBytes && bytes.length <= 1_049_982) {
      render(frame, frame, fullEdge)
      bytes = readFileSync(frame)
    }
    if (!validJPEG(frame, fullEdge, 0)) throw new Error('Unexpected image from the desktop helper.')
    const pin = join(temp, info.id + '.sha256')
    writeFileSync(pin, sha256(bytes), { mode: 0o600, flag: 'wx' })
    renameSync(frame, full)
    renameSync(pin, receipt)
  }
  const currentThumb = validJPEG(thumb, thumbEdge, local(full).mtimeMs)
  if (!cached || !currentThumb) render(full, thumb, thumbEdge)
  console.log(`${info.title} · ${cached ? 'verified cache' : 'verified original'}`)
  return true
}

try {
  const helper = classics ? desktopHelper() : null
  const index = helper ? JSON.parse(helper('list').toString('utf8')) : []
  if (!Array.isArray(index)) throw new Error('Unexpected desktop wallpaper catalogue.')
  for (const { path, mtime, info } of sources) {
    const full = join(output, info.id + '.jpg')
    const thumb = join(output, info.id + '-thumb.jpg')
    if (!validJPEG(full, fullEdge, mtime)) {
      if (!/format:\s*hei[cf]\b/i.test(run('-g', 'format', path)))
        throw new Error(`Expected an Apple HEIC image for ${info.title}`)
      render(path, full, fullEdge)
    }
    if (!validJPEG(thumb, thumbEdge, local(full).mtimeMs)) render(full, thumb, thumbEdge)
  }
  const entries = sources.map(({ info }) => info)
  for (const title of favorites) {
    const info = item(title)
    try {
      if (classic(info, helper, index)) entries.push(info)
    } catch (error) {
      process.exitCode = 1
      console.error(`${title} · ${error.message}`)
    }
  }
  if (!entries.length) throw new Error('No matching Apple wallpapers were available on this Mac.')
  const staged = join(temp, 'catalog.json')
  writeFileSync(staged, JSON.stringify(entries) + '\n', { mode: 0o600, flag: 'wx' })
  renameSync(staged, catalog)
  console.log(`Prepared ${entries.length} Apple wallpapers for this Mac's local preview only.`)
} finally {
  rmSync(temp, { recursive: true, force: true })
}
