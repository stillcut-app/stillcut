import { execFileSync } from 'node:child_process'
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scripts = dirname(fileURLToPath(import.meta.url))
const root = dirname(scripts)
const payload = [
  'Stillcut.exe',
  'WebView2Loader.dll',
  'WebView2-LICENSE.txt',
  'WebView2-NOTICE.txt',
  'Third-party notices.txt',
  'Read me.txt',
  'LICENSE',
  'NOTICE',
]

function checkPE(path, machine) {
  const header = Buffer.alloc(64)
  const file = openSync(path, 'r')
  try {
    if (
      readSync(file, header, 0, 64, 0) !== 64 ||
      header.readUInt16LE() !== 0x5a4d ||
      readSync(file, header, 0, 26, header.readUInt32LE(60)) !== 26 ||
      header.readUInt32LE() !== 0x4550 ||
      header.readUInt16LE(4) !== machine ||
      header.readUInt16LE(24) !== (machine === 0x14c ? 0x10b : 0x20b)
    )
      throw new Error('Unexpected PE format or architecture in ' + path)
  } finally {
    closeSync(file)
  }
}

function compiler() {
  const configured = process.env.MAKENSIS_BIN || 'makensis'
  const bin = /[\\/]/.test(configured) ? realpathSync(configured) : configured
  const env = { ...process.env }
  // Homebrew bottles unpacked outside the default prefix need their stubs and headers.
  const share = resolve(dirname(bin), '..', 'share', 'nsis')
  if (!env.NSISDIR && isAbsolute(bin) && existsSync(join(share, 'Stubs'))) env.NSISDIR = share
  const option = process.platform === 'win32' ? '/' : '-'
  const invoke = (options, cwd, script) =>
    execFileSync(
      bin,
      [...['NOCONFIG', 'V2', ...options].map(flag => option + flag), ...(script ? [script] : [])],
      { env, cwd, encoding: 'utf8', windowsHide: true },
    )
  let version
  try {
    version = invoke(['VERSION']).trim()
  } catch (error) {
    throw new Error('Install NSIS 3.13 or set MAKENSIS_BIN to the makensis executable.', { cause: error })
  }
  if (!/^v?3\.(?:1[3-9]|[2-9][0-9])(?:$|[. -])/.test(version))
    throw new Error('Use NSIS 3.13 or a newer 3.x release. Found ' + version)
  return invoke
}

// Modern UI expects a bottom-up, 24-bit wizard bitmap. Use the same local artwork
// as the app and leave no generated graphics in the portable folder or release.
function wizardBitmap() {
  const { Resvg } = createRequire(import.meta.url)('@resvg/resvg-js')
  const logo = readFileSync(join(root, 'web/public/stillcut.svg'), 'utf8')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="164" height="314">
    <defs><linearGradient id="sky" x2=".35" y2="1">
      <stop stop-color="#f8fbff"/><stop offset="1" stop-color="#d7efff"/>
    </linearGradient></defs>
    <rect width="164" height="314" fill="url(#sky)"/>
    <path d="M0 271 Q47 269 164 203V314H0Z" fill="#9adfff"/>
    <path d="M0 248 Q97 295 164 261V314H0Z" fill="#55bdff"/>
    <path d="M0 310 Q95 303 164 235V314H0Z" fill="#247aff"/>
    ${logo.replace('<svg ', '<svg x="41" y="95" width="82" height="82" ')}
  </svg>`
  const { pixels, width, height } = new Resvg(svg, { font: { loadSystemFonts: false } }).render()
  const bitmap = Buffer.alloc(54 + width * height * 3)
  bitmap.write('BM')
  bitmap.writeUInt32LE(bitmap.length, 2)
  bitmap.writeUInt32LE(54, 10)
  bitmap.writeUInt32LE(40, 14)
  bitmap.writeUInt32LE(width, 18)
  bitmap.writeUInt32LE(height, 22)
  bitmap.writeUInt16LE(1, 26)
  bitmap.writeUInt16LE(24, 28)
  for (let y = height - 1, i = 54; y >= 0; y--) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4
      bitmap[i++] = pixels[p + 2]
      bitmap[i++] = pixels[p + 1]
      bitmap[i++] = pixels[p]
    }
  }
  return bitmap
}

// Called only after release.mjs has verified the Microsoft loader and packaged
// this exact directory as the portable ZIP, including LICENSE and NOTICE.
export function packageWindowsInstaller({ dir, staged, arch }) {
  if (arch !== 'x64' && arch !== 'arm64') throw new Error('Unsupported Windows architecture')
  const names = readdirSync(dir)
  if (names.length !== payload.length || names.some(name => !payload.includes(name)))
    throw new Error('Unexpected Windows payload. Review the installer and uninstaller file list.')
  let size = 0
  for (const name of names) {
    const path = join(dir, name)
    const info = lstatSync(path)
    if (!info.isFile() || !info.size) throw new Error('Invalid Windows package input ' + name)
    if (/\.(exe|dll)$/i.test(name)) checkPE(path, arch === 'x64' ? 0x8664 : 0xaa64)
    size += info.size
  }
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const numbers = /^(\d+)\.(\d+)\.(\d+)(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.exec(version)?.slice(1)
  if (!numbers || numbers.some(value => Number(value) > 65535))
    throw new Error('Invalid Windows product version ' + version)
  const make = compiler()
  const name = `Stillcut-windows-${arch}.exe`
  const temp = mkdtempSync(resolve(staged, '.nsis-'))
  try {
    const output = join(temp, name)
    const bitmap = join(temp, 'stillcut.bmp')
    writeFileSync(bitmap, wizardBitmap())
    make(
      [
        'WX',
        'NOCD',
        'DARCH=' + arch,
        'DAPP_VERSION=' + version,
        'DFILE_VERSION=' + numbers.join('.') + '.0',
        'DSIZE_KIB=' + Math.ceil(size / 1024),
        'DICON_FILE=' + join(root, 'desktop/icons/icon.ico'),
        'DWIZARD_BITMAP=' + bitmap,
        'DOUTPUT=' + output,
      ],
      dir,
      join(scripts, 'windows.nsi'),
    )
    // Both installers use NSIS's 32-bit bootstrap. The app and loader are native.
    checkPE(output, 0x14c)
    renameSync(output, join(staged, name))
    return name
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
