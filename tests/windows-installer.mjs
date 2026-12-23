// Compare the actual release files on macOS, Linux or Windows. This never runs
// installation code, opens a desktop app or writes to an installation folder.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { openSync, readSync, closeSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(process.argv[2] || 'release')
const seven = process.env.SEVEN_ZIP_BIN || (process.platform === 'win32' ? '7z' : '7zz')
const payload = [
  'LICENSE',
  'NOTICE',
  'Read me.txt',
  'Stillcut.exe',
  'Third-party notices.txt',
  'WebView2-LICENSE.txt',
  'WebView2-NOTICE.txt',
  'WebView2Loader.dll',
]

function entries(file, type) {
  const listing = execFileSync(seven, ['l', '-slt', '-ba', '-t' + type, file], { encoding: 'utf8' })
  return [...listing.matchAll(/^Path = (.+)$/gm)].map(([, path]) => path.replaceAll('\\', '/'))
}

function checkPE(bytes, machine) {
  assert.equal(bytes.readUInt16LE(), 0x5a4d)
  const offset = bytes.readUInt32LE(60)
  assert.equal(bytes.readUInt32LE(offset), 0x4550)
  assert.equal(bytes.readUInt16LE(offset + 4), machine)
  assert.equal(bytes.readUInt16LE(offset + 24), machine === 0x14c ? 0x10b : 0x20b)
}

function checkBootstrap(bytes, arch) {
  checkPE(bytes, 0x14c)
  assert(bytes.includes(Buffer.from('Stillcut Setup (' + arch + ')', 'utf16le')), 'Wrong setup identity')
  assert.match(bytes.toString('latin1'), /<requestedExecutionLevel\b[^>]*\blevel="asInvoker"/)
}

async function hashEntry(file, type, path, machine, bootstrap) {
  const child = spawn(seven, ['x', '-so', '-spd', '-t' + type, file, path], {
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  })
  const status = once(child, 'close')
  const hash = createHash('sha256')
  const header = Buffer.alloc(bootstrap ? 1 << 20 : 4096)
  let bytes = 0
  for await (const chunk of child.stdout) {
    if (bytes < header.length) chunk.copy(header, bytes)
    bytes += chunk.length
    hash.update(chunk)
  }
  assert.equal((await status)[0], 0, 'Unable to read ' + path)
  assert(bytes > 0, 'Empty ' + path)
  if (machine) checkPE(header, machine)
  if (bootstrap) checkBootstrap(header, bootstrap)
  return hash.digest('hex')
}

for (const arch of process.argv[3] ? [process.argv[3]] : ['x64', 'arm64']) {
  assert(['x64', 'arm64'].includes(arch))
  const machine = arch === 'x64' ? 0x8664 : 0xaa64
  const base = join(root, 'Stillcut-windows-' + arch)
  const setup = base + '.exe'
  const zip = base + '.zip'
  const fd = openSync(setup, 'r')
  try {
    const header = Buffer.alloc(1 << 20)
    readSync(fd, header)
    checkBootstrap(header, arch)
  } finally {
    closeSync(fd)
  }
  const files = entries(setup, 'Nsis').filter(
    path => !/^\$PLUGINSDIR\/(modern-wizard\.bmp|nsDialogs\.dll|System\.dll)$/.test(path),
  )
  const names = files.map(path => path.split('/').pop())
  assert.deepEqual(names.sort(), [...payload, 'Uninstall.exe'].sort(), arch + ' installer')
  assert.deepEqual(entries(zip, 'zip').sort(), [...payload].sort(), arch + ' ZIP')
  const entry = name => files.find(path => path.split('/').pop() === name)
  for (const name of payload) {
    const actual = await hashEntry(setup, 'Nsis', entry(name), /\.(dll|exe)$/i.test(name) && machine)
    assert.equal(actual, await hashEntry(zip, 'zip', name), arch + ' ' + name)
  }
  await hashEntry(setup, 'Nsis', entry('Uninstall.exe'), undefined, arch)
  console.log(arch + ' installer and uninstaller headers verified. All portable files match byte for byte.')
}
