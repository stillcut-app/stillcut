// Package only the listed sources and freshly compiled artifacts. This script
// never copies local settings, captures, the project database or a node_modules tree.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  globSync,
  readFileSync,
  cpSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  lstatSync,
  rmSync,
  renameSync,
  symlinkSync,
  createReadStream,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { packageDeb } from './debian.mjs'
import { packageWindowsInstaller } from './windows.mjs'
import { signUpdates } from './updates.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
process.chdir(root)
const mac = process.argv.includes('--mac')
const intel = process.argv.includes('--intel')
if (intel && !mac) throw new Error('Use --intel with --mac to prepare both disk images.')
if (mac && (process.platform !== 'darwin' || process.arch !== 'arm64'))
  throw new Error('The local Apple silicon packages must be built on an arm64 Mac.')
const repoFiles = [
  'README.md',
  'LICENSE',
  'NOTICE',
  'SECURITY.md',
  'CONTRIBUTING.md',
  '.github',
  'Preview.command',
  'Cargo.toml',
  'Cargo.lock',
  'package.json',
  'package-lock.json',
  'Caddyfile',
  'Dockerfile',
  'compose.yaml',
  '.env.example',
  '.gitignore',
  '.gitattributes',
  '.dockerignore',
  '.prettierrc.json',
  '.storybook',
  'scripts',
  'desktop',
  'docs',
  'extension',
  'server',
  'web',
  'tests',
  'tools/mcp',
  'workshop',
  'launch',
  'release/.gitkeep',
]
const excluded = new Set([
  '.data',
  '.work',
  '.git',
  'node_modules',
  '.cache',
  '.DS_Store',
  'target',
  'dist',
  'gen',
  '.env',
  'test-results',
  'coverage',
  'build',
  'bin',
  'private',
  'local-wallpapers',
])
const output = resolve('release')
mkdirSync(output, { recursive: true })
const work = mkdtempSync(join(tmpdir(), 'stillcut-release-'))
const staged = mkdtempSync(join(output, '.build-'))
const files = []
const cmd = (app, args, cwd = root) =>
  execFileSync(app, args, { cwd, stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE: '1' } })
function copy(from, to) {
  mkdirSync(dirname(to), { recursive: true })
  cpSync(from, to, {
    recursive: true,
    preserveTimestamps: true,
    filter: path => {
      const f = basename(path)
      if (
        excluded.has(f) ||
        (f.startsWith('.env.') && f !== '.env.example') ||
        /\.(?:zip|tar|dmg|key|pem|p12|pfx|db|sqlite|sqlite3|log|bak)$/i.test(f)
      )
        return false
      if (lstatSync(path).isSymbolicLink()) throw new Error('Unexpected symlink in package inputs: ' + path)
      return true
    },
  })
}
function pack(dir, file, entry = '.') {
  const contents = join(dir, entry)
  for (const name of ['LICENSE', 'NOTICE']) {
    if (!existsSync(join(contents, name))) copyFileSync(name, join(contents, name))
  }
  const dest = join(staged, file)
  cmd('zip', ['-q', '-r', '-X', '-6', dest, entry], dir)
  cmd('unzip', ['-tqq', dest])
  files.push(file)
}
async function digest(file) {
  const h = createHash('sha256')
  for await (const data of createReadStream(file)) h.update(data)
  return h.digest('hex')
}
function verifyPE(file, machine) {
  const data = readFileSync(file)
  const start = data.readUInt32LE(60)
  if (
    data.toString('ascii', 0, 2) !== 'MZ' ||
    data.readUInt32LE(start) !== 0x4550 ||
    data.readUInt16LE(start + 4) !== machine ||
    data.readUInt16LE(start + 24) !== 0x20b
  )
    throw new Error('Unexpected PE format or architecture in ' + file)
  return data
}
function packageWindows(cpu, arch, machine) {
  const build = resolve('desktop/target/' + cpu + '-pc-windows-gnullvm/release')
  const bin = join(build, 'stillcut-desktop.exe')
  const mod = verifyPE(bin, machine)
  if (!mod.includes('WebView2Loader.dll'))
    throw new Error('Expected to bundle a WebView2 loader for this binary.')
  const matches = globSync('build/webview2-com-sys*/**/out/' + arch + '/WebView2Loader.dll', { cwd: build })
  if (!matches.length) throw new Error('Cannot locate WebView2Loader.dll for ' + arch)
  const loader = join(build, matches[0])
  const primary = verifyPE(loader, machine)
  // The unmodified Microsoft SDK license and notice below match these DLLs.
  const expected =
    arch === 'arm64'
      ? 'a0de1844933a10c898f833771a85f0ab9a0e3c745d4715f63d2d9730f9416025'
      : '86545b66cdb0603bc26b626fb9ad610cb6e71f28d468f5ea66df23b03dda96d5'
  if (createHash('sha256').update(primary).digest('hex') !== expected)
    throw new Error('WebView2 loader changed. Update the SDK notices before packaging.')
  for (const match of matches.slice(1)) {
    if (!primary.equals(readFileSync(join(build, match))))
      throw new Error('Ambiguous WebView2 versions. Use a clean build directory.')
  }
  const dir = join(work, 'windows-' + arch)
  mkdirSync(dir)
  copyFileSync(bin, join(dir, 'Stillcut.exe'))
  copyFileSync(loader, join(dir, 'WebView2Loader.dll'))
  for (const name of ['WebView2-LICENSE.txt', 'WebView2-NOTICE.txt'])
    copyFileSync('desktop/licenses/' + name, join(dir, name))
  copyFileSync('web/dist/third-party.txt', join(dir, 'Third-party notices.txt'))
  writeFileSync(
    join(dir, 'Read me.txt'),
    `Stillcut for Windows (${arch})

Run the per-user installer or extract the entire portable folder before starting Stillcut.exe. Keep WebView2Loader.dll next to the executable. The in-app updater installs a managed copy. Windows installers and binaries have no Authenticode certificate.

Use the Microsoft Edge WebView2 Evergreen Runtime for your device.
https://developer.microsoft.com/microsoft-edge/webview2/

To set up screen recording, open Record > Recording options > Screen recorder setup. Choose Download and use for a verified private copy of FFmpeg, or select an existing trusted ffmpeg.exe. Use a current Windows build with libx264, AAC, DirectShow and gdigrab. Window capture needs FFmpeg 7.0 or newer.
https://ffmpeg.org/download.html

Open Settings > Server to set the address of your Stillcut installation. Automatic upload is off by default. Ctrl+Shift+2 takes an area screenshot. Ctrl+Shift+6 starts or stops recording.

WebView2Loader.dll is Microsoft's WebView2 SDK loader, included unmodified. Microsoft Edge WebView2 Runtime is distributed by Microsoft separately.
`.replaceAll('\n', '\r\n'),
  )
  pack(dir, 'Stillcut-windows-' + arch + '.zip')
  files.push(packageWindowsInstaller({ dir, staged, arch }))
}
function diskImage(arch, bundle, local) {
  const imageDir = join(work, 'disk-' + arch)
  mkdirSync(imageDir)
  cmd('ditto', [bundle, local])
  const executable = join(local, 'Contents/MacOS/stillcut-desktop')
  if (arch === 'x64') copyFileSync('desktop/target/x86_64-apple-darwin/release/stillcut-desktop', executable)
  cmd('lipo', [executable, '-verify_arch', arch === 'x64' ? 'x86_64' : 'arm64'])
  // Sign only the release copy. Leave the Tauri output available for notarization.
  cmd('codesign', ['--force', '--sign', '-', '--entitlements', 'desktop/Entitlements.plist', local])
  cmd('codesign', ['--verify', '--deep', '--strict', local])
  cmd('ditto', [local, join(imageDir, 'Stillcut.app')])
  symlinkSync('/Applications', join(imageDir, 'Applications'))
  for (const name of ['LICENSE', 'NOTICE']) copyFileSync(name, join(imageDir, name))
  copyFileSync('web/dist/third-party.txt', join(imageDir, 'Third-party notices.txt'))
  const dmg = 'Stillcut-mac-' + arch + '.dmg'
  cmd('hdiutil', [
    'create',
    '-quiet',
    '-volname',
    'Stillcut',
    '-fs',
    'HFS+',
    '-srcfolder',
    imageDir,
    '-format',
    'UDZO',
    join(staged, dmg),
  ])
  cmd('hdiutil', ['verify', '-quiet', join(staged, dmg)])
  files.push(dmg)
  if (process.argv.includes('--sign-updates')) {
    const archive = 'Stillcut-mac-' + arch + '.app.tar.gz'
    cmd('tar', ['-czf', join(staged, archive), 'Stillcut.app'], imageDir)
    files.push(archive)
  }
}
try {
  const source = join(work, 'Stillcut')
  for (const entry of repoFiles) copy(entry, join(source, entry))
  pack(work, 'Stillcut-source.zip', 'Stillcut')
  pack(join(source, 'extension'), 'Stillcut-extension.zip')
  if (process.env.STILLCUT_LAUNCH_VIDEO) {
    copyFileSync(process.env.STILLCUT_LAUNCH_VIDEO, join(staged, 'Stillcut-launch.mp4'))
    files.push('Stillcut-launch.mp4')
  }
  function includeServerFiles(directory) {
    copy('tools/mcp', join(directory, 'tools', 'mcp'))
    for (const name of ['LICENSE', 'NOTICE']) copyFileSync(name, join(directory, name))
    mkdirSync(join(directory, 'release'))
    for (const name of ['Stillcut-extension.zip', 'Stillcut-launch.mp4']) {
      if (files.includes(name)) copyFileSync(join(staged, name), join(directory, 'release', name))
    }
  }
  if (mac) {
    const app = 'Stillcut.app'
    const host = join(work, 'Stillcut Server')
    const bundle = resolve('desktop/target/release/bundle/macos', app)
    const bin = resolve('target/release/stillcut')
    for (const file of [
      bundle,
      bin,
      'web/dist/index.html',
      'web/dist/social.png',
      'web/dist/third-party.txt',
    ])
      if (!existsSync(file)) throw new Error('Required build output missing: ' + file)
    cmd('lipo', [bin, '-verify_arch', 'arm64'])
    cmd('lipo', [join(bundle, 'Contents/MacOS/stillcut-desktop'), '-verify_arch', 'arm64'])
    const local = join(staged, app)
    diskImage('arm64', bundle, local)
    if (intel) diskImage('x64', bundle, join(work, 'Stillcut.app'))
    mkdirSync(host)
    copyFileSync(bin, join(host, 'stillcut'))
    cpSync('web/dist', join(host, 'web', 'dist'), {
      recursive: true,
      filter: p => !['.DS_Store', 'local-wallpapers'].includes(basename(p)),
    })
    copy('docs', join(host, 'docs'))
    copy('README.md', join(host, 'README.md'))
    copy('Caddyfile', join(host, 'Caddyfile'))
    includeServerFiles(host)
    writeFileSync(
      join(host, 'Start Stillcut.command'),
      `#!/bin/sh
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
umask 077
exec ./stillcut serve
`,
      { mode: 0o755 },
    )
    pack(work, 'Stillcut-server-mac-arm64.zip', 'Stillcut Server')
  }
  if (process.argv.includes('--windows')) packageWindows('x86_64', 'x64', 0x8664)
  if (process.argv.includes('--windows-arm')) packageWindows('aarch64', 'arm64', 0xaa64)
  if (process.argv.includes('--deb')) files.push(packageDeb({ arch: 'x64', work, staged }))
  if (process.argv.includes('--deb-arm')) files.push(packageDeb({ arch: 'arm64', work, staged }))
  if (process.argv.includes('--linux')) {
    for (const [cpu, arch] of [
      ['x86_64', 'amd64'],
      ['aarch64', 'arm64'],
    ]) {
      const pkg = 'stillcut-linux-' + arch,
        dir = join(work, pkg)
      const filename = 'Stillcut-server-linux-' + arch + '.tar.gz'
      const binary = join('target', cpu + '-unknown-linux-musl', 'release', 'stillcut')
      if (!existsSync(binary)) throw new Error('Build the Linux server first: ' + binary)
      mkdirSync(dir)
      copyFileSync(binary, join(dir, 'stillcut'))
      cpSync('web/dist', join(dir, 'web', 'dist'), {
        recursive: true,
        filter: p => !['.DS_Store', 'local-wallpapers'].includes(basename(p)),
      })
      copy('docs', join(dir, 'docs'))
      copy('README.md', join(dir, 'README.md'))
      copy('Caddyfile', join(dir, 'Caddyfile'))
      includeServerFiles(dir)
      cmd('tar', ['-czf', join(staged, filename), pkg], work)
      files.push(filename)
    }
  }
  if (process.argv.includes('--sign-updates')) files.push(...signUpdates(staged))
  for (const name of files) copyFileSync(join(staged, name), join(source, 'release', name))
  async function checksums() {
    const list = []
    for (const name of files) list.push((await digest(join(staged, name))) + '  ' + name)
    return list.join('\n') + '\n'
  }
  writeFileSync(join(source, 'release', 'SHA256SUMS'), await checksums())
  pack(work, 'Stillcut-selfhost.zip', 'Stillcut')
  writeFileSync(join(staged, 'SHA256SUMS'), await checksums())
  for (const name of [...files, 'SHA256SUMS', ...(mac ? ['Stillcut.app'] : [])]) {
    const dest = join(output, name)
    // Keep an earlier app in staging until its replacement has moved.
    if (name.endsWith('.app') && existsSync(dest)) renameSync(dest, join(staged, 'previous.app'))
    try {
      renameSync(join(staged, name), dest)
    } catch (e) {
      if (name.endsWith('.app') && existsSync(join(staged, 'previous.app')))
        renameSync(join(staged, 'previous.app'), dest)
      throw e
    }
  }
  console.log('Prepared', files.join(', '))
} finally {
  rmSync(work, { force: true, recursive: true })
  rmSync(staged, { force: true, recursive: true })
}
