// Runtime dependency attributions for the bundled browser, server and desktop build.
// Include target-specific dependencies in cross-platform distributions.
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'

// Some workspace packages omit the repository-level license from their crates.
// The published version and revision must match before we use an offline copy.
const records = JSON.parse(readFileSync('docs/licenses/sources.json', 'utf8'))
let supplemented = 0
function supplements(name, dir) {
  const group = records.groups.find(g => Object.hasOwn(g.packages, name))
  if (!group) return []
  const revision = JSON.parse(readFileSync(join(dir, '.cargo_vcs_info.json'), 'utf8')).git?.sha1
  if (revision !== group.packages[name]) throw new Error('Review upstream license revision for ' + name)
  supplemented++
  return group.files.map((file, i) => {
    const { source, sha256 } = records.files[file]
    // Handle checkouts with automatic CRLF conversion.
    const text = readFileSync(join('docs/licenses', file), 'utf8').replace(/\r\n/g, '\n')
    if (!text.trim() || createHash('sha256').update(text).digest('hex') !== sha256)
      throw new Error('Verify the upstream text and checksum of docs/licenses/' + file)
    return {
      file,
      text,
      source: source.replace('{revision}', revision),
      credit: i === 0 ? group.credit : undefined,
    }
  })
}
const index = [],
  texts = new Map(),
  without = []
const add = (name, license, url, dir, archive) => {
  const candidates = readdirSync(dir, { withFileTypes: true })
    .filter(
      f =>
        f.isFile() &&
        /^(?:license|licence|copying|notice|copyright|unlicense|authors)(?:$|[-_.])/i.test(f.name),
    )
    .map(f => f.name)
    .sort()
    .map(file => ({ file, text: readFileSync(join(dir, file), 'utf8') }))
    .filter(({ text }) => text.trim())
  if (!candidates.length) candidates.push(...supplements(name, dir))
  if (name.startsWith('qrcode-generator ') && !candidates.length) {
    const file = 'qrcode-generator-2.0.4-MIT'
    const text = readFileSync(join('docs/licenses', file), 'utf8')
    const credit = readFileSync(join(dir, 'dist/qrcode.mjs'), 'utf8').split(/\r?\n\r?\n/)[0]
    const author = 'Copyright (c) 2009 Kazuhiko Arase'
    if (
      name !== 'qrcode-generator 2.0.4' ||
      !credit.includes(author) ||
      !credit.includes('Licensed under the MIT license') ||
      !text.includes(author) ||
      !text.includes('Permission is hereby granted')
    )
      throw new Error('Review the QR Code Generator attribution and MIT license')
    candidates.push({ file, text, credit, source: 'https://opensource.org/license/mit/' })
  }
  // The JS wrappers' root licenses do not cover the compiled codecs.
  if (name.startsWith('libopus-wasm ')) {
    const file = 'libopus-1.6.1-COPYING'
    const text = readFileSync(join('docs/licenses', file), 'utf8').replace(/\r\n/g, '\n')
    if (
      name !== 'libopus-wasm 0.4.1' ||
      !readFileSync(join(dir, 'dist/generated/libopus.generated.mjs')).includes('libopus 1.6.1') ||
      createHash('sha256').update(text).digest('hex') !==
        '01e1167d54a096d123cf6dfbbeb19587278845c6481d2d66d545669846079551'
    )
      throw new Error('Review the Opus distribution and its upstream license')
    candidates.push({ file, text, source: 'https://downloads.xiph.org/releases/opus/opus-1.6.1.tar.gz' })
  }
  if (name.startsWith('@jsquash/webp ')) {
    const file = 'codec/LICENSE.codec.md'
    candidates.push({
      file,
      text: readFileSync(join(dir, file), 'utf8'),
      source: 'https://developers.google.com/speed/webp',
    })
  }
  const ids = []
  for (const { file, text, source, credit } of candidates) {
    // Preserve the first complete text, sharing a section for copies that differ
    // only in spacing or line wrapping. Keep every attribution and source.
    const body = text.replace(/\r\n/g, '\n').trim()
    const key = body.replace(/[ \t\n]+/g, ' ')
    if (!texts.has(key)) texts.set(key, { id: texts.size + 1, packages: [], notes: new Set(), body })
    const t = texts.get(key)
    t.packages.push(name + ' · ' + file)
    if (credit) t.notes.add(credit)
    if (source) t.notes.add(source)
    if (!ids.includes(t.id)) ids.push(t.id)
  }
  if (!ids.length) without.push(name)
  index.push(
    [
      name + ' — ' + license,
      url,
      archive && 'Source archive ' + archive,
      ids.length && 'License files ' + ids.join(', '),
    ]
      .filter(Boolean)
      .join('\n'),
  )
}
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
const compiler = lock.packages['node_modules/typescript']
const mediaNotice = readFileSync('node_modules/mediabunny/src/index.ts', 'utf8')
  .match(/^\/\*![\s\S]*?\*\//)?.[0]
  .replace(/\r\n/g, '\n')
if (!mediaNotice?.includes('Mozilla Public')) throw new Error('Review the Mediabunny source header')
for (const [dir, info] of Object.entries(lock.packages)) {
  if (!dir || info.dev || info.devOptional || (info.optional && !existsSync(dir))) continue
  const name = dir.split('node_modules/').at(-1)
  // npm marks the host tsc executable optional, even when only the development
  // compiler depends on it. It is absent from both the runtime and our archives.
  if (
    info.optional &&
    (compiler?.dev || compiler?.devOptional) &&
    compiler.optionalDependencies?.[name] === info.version
  )
    continue
  add(
    name + ' ' + info.version,
    info.license || 'See upstream',
    'https://www.npmjs.com/package/' + name + '/v/' + info.version,
    dir,
    info.license?.includes('MPL-2.0') ||
      ['@zip.js/zip.js', '@jsquash/webp', 'libopus-wasm', 'qrcode-generator'].includes(name)
      ? 'https://registry.npmjs.org/' + name + '/-/' + name.split('/').at(-1) + '-' + info.version + '.tgz'
      : undefined,
  )
}
const registry = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'registry', 'src')
const roots = readdirSync(registry).map(n => join(registry, n))
const crates = new Set()
const archiveCrates = new Set(['libsqlite3-sys', 'screencapturekit', 'xcap', 'image', 'png', 'zune-jpeg'])
let sqliteVersion
const targets = process.argv.slice(2)
for (const target of targets)
  if (
    !/^[a-z0-9_]+-(apple-darwin|pc-windows-gnu(?:llvm)?|pc-windows-msvc|unknown-linux-(gnu|musl))$/.test(
      target,
    )
  )
    throw new Error('Pass a supported Rust target triple to notices')
for (const project of ['server', 'desktop']) {
  const tree = ['', ...targets.filter(t => (project === 'desktop') !== t.endsWith('musl'))]
    .map(target =>
      execFileSync(
        'cargo',
        [
          'tree',
          '--locked',
          '--offline',
          '--prefix',
          'none',
          '--edges',
          'normal',
          '--format',
          '{p} | {l} | {r}',
          ...(target ? ['--target', target] : []),
        ],
        { cwd: project, encoding: 'utf8', maxBuffer: 8 << 20 },
      ),
    )
    .join('\n')
  for (const line of tree.split('\n')) {
    const match = line.match(/^([\w-]+) v(\S+) \| ([^|]*) \| /)
    if (!match) continue
    const [, name, version, license] = match,
      slug = name + '-' + version
    if (crates.has(slug)) continue
    crates.add(slug)
    const folder = roots.map(r => join(r, slug)).find(p => existsSync(p))
    if (!folder) throw new Error('Missing local Cargo source for ' + slug)
    if (name === 'libsqlite3-sys') {
      sqliteVersion = readFileSync(join(folder, 'sqlite3', 'sqlite3.h'), 'utf8').match(
        /^#define SQLITE_VERSION\s+"([\d.]+)"/m,
      )?.[1]
      if (!sqliteVersion) throw new Error('Review the bundled SQLite version in ' + slug)
    }
    add(
      name + ' ' + version,
      license || 'See upstream',
      'https://crates.io/crates/' + name + '/' + version,
      folder,
      license.includes('MPL-2.0') || archiveCrates.has(name)
        ? 'https://static.crates.io/crates/' + name + '/' + slug + '.crate'
        : undefined,
    )
  }
}
const intro = `Stillcut · Third-party software and artwork
============================================
This file covers runtime packages for the web app, Rust server and desktop builds for ${[process.platform + ' ' + process.arch, ...targets].join(', ')}. Some projects distribute multiple license options. Upstream project links identify the exact dependency versions and their source. Development tools and external services have their own licensing.

The sample image and Dolomites background are by Karsten Winegeart on Unsplash.
https://unsplash.com/photos/wooden-huts-in-dolomites-meadow-kqwRj8HLTes
https://unsplash.com/license

The KDE Plasma collection includes Altai by Alesya Khoteeva, Honeywave by Ken Vermette and Ice Cold by Santiago Cézar. Unmodified full wallpapers and previews from Plasma Workspace Wallpapers v6.2.0. Licensed separately under CC BY-SA 4.0.
https://invent.kde.org/plasma/plasma-workspace-wallpapers/-/tree/v6.2.0
https://creativecommons.org/licenses/by-sa/4.0/

Mediabunny
${mediaNotice}

Stillcut uses the unmodified Mediabunny package. Its npm archive contains the TypeScript source in package/src. The package entries for Mediabunny and all MPL-2.0 Rust crates link directly to their versioned source archives. These components are available under the Mozilla Public License 2.0.
https://www.mozilla.org/MPL/2.0/

The server uses SQLite${sqliteVersion ? ' ' + sqliteVersion : ''}, distributed with libsqlite3-sys. The SQLite project describes its code as dedicated to the public domain. The Rust bindings have their own license.
https://sqlite.org/copyright.html

FFmpeg and ffprobe are external programs. The Docker build installs Debian trixie packages. The desktop and native server archives leave installation to the operator. When redistributing an image, check its installed versions, linked libraries, license notices and corresponding source. Debian's package pages track updates.
https://ffmpeg.org/legal.html
https://packages.debian.org/source/trixie/ffmpeg
https://packages.debian.org/source/trixie/x264

The Windows builds ship the Microsoft WebView2 Loader from SDK 1.0.3800.47. The loader's associated license and notices accompany the Windows executables. The separate runtime is provided by Microsoft.
https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47

Packages
========`
const licenses = [...texts.values()].map(({ body, id, packages, notes }) =>
  ['License file ' + id, '='.repeat(64), ...packages, ...notes, '', body].join('\n'),
)
if (without.length)
  throw new Error('Missing license files. Check the upstream releases for ' + without.join(', '))
writeFileSync('web/public/third-party.txt', [intro, ...index.sort(), ...licenses].join('\n\n') + '\n')
console.log(index.length, 'package entries and', texts.size, 'unique license files.')
console.log(supplemented, 'packages use revision-checked notices from docs/licenses.')
