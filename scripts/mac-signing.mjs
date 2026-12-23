// The updater signs the download. The bundle signature separately identifies
// the app to macOS. Never derive that identity from a particular executable.
import { execFileSync, spawnSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const pin = readFileSync(new URL('../desktop/mac-release.sha256', import.meta.url), 'utf8').trim()
const identifier = JSON.parse(readFileSync(new URL('../desktop/tauri.conf.json', import.meta.url))).identifier
const entitlements = 'desktop/Entitlements.plist'

function requirement(cert) {
  const normalize = value => value.replaceAll(':', '').toLowerCase()
  if (!/^[a-zA-Z0-9.-]+$/.test(identifier) || normalize(cert.fingerprint256) !== pin)
    throw new Error('The Mac release certificate differs from desktop/mac-release.sha256.')
  if (cert.ca || cert.keyUsage?.join() !== '1.3.6.1.5.5.7.3.3')
    throw new Error('Expected a code-signing-only leaf certificate.')
  // csreq uses the certificate fingerprint in its native H"…" syntax.
  return `identifier "${identifier}" and certificate leaf = H"${normalize(cert.fingerprint)}"`
}

function temporary(work) {
  const dir = mkdtempSync(join(tmpdir(), 'stillcut-sign-'))
  try {
    return work(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// Verify both the signed code and the embedded requirement used to recognize
// a future version. Checking the current signature alone misses a cdhash DR.
export function verifyMacIdentity(bundle) {
  return temporary(dir => {
    const prefix = join(dir, 'leaf')
    const detail = spawnSync('/usr/bin/codesign', ['-d', '-r-', '--extract-certificates=' + prefix, bundle], {
      encoding: 'utf8',
    })
    if (detail.status !== 0) throw new Error('Cannot read the Mac app signature.')
    const expected = requirement(new X509Certificate(readFileSync(prefix + '0')))
    if (!(detail.stdout + detail.stderr).split('\n').includes('designated => ' + expected))
      throw new Error('Mac bundle is missing the stable app and certificate requirement.')
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R=' + expected, bundle])
    return expected
  })
}

export function signMac(bundle, signedUpdate) {
  const input = process.env.STILLCUT_MAC_IDENTITY_DIR
  if (!input) {
    if (signedUpdate) throw new Error('Set STILLCUT_MAC_IDENTITY_DIR before packaging Mac updates.')
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--entitlements', entitlements, bundle])
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle])
    return
  }
  const dir = realpathSync(input)
  if (!isAbsolute(input) || !relative(realpathSync('.'), dir).startsWith('..' + sep))
    throw new Error('Store the Mac signing identity outside the checkout.')
  const key = join(dir, 'signing.key')
  const cert = join(dir, 'signing.crt')
  for (const path of [dir, key, cert]) {
    const info = lstatSync(path)
    if (
      (path === dir ? !info.isDirectory() : !info.isFile()) ||
      info.uid !== process.getuid() ||
      info.mode & 0o077
    )
      throw new Error('Use an owner-only Mac identity directory and files.')
  }
  const leaf = new X509Certificate(readFileSync(cert))
  const expected = requirement(leaf)
  if (Date.now() < Date.parse(leaf.validFrom) || Date.now() >= Date.parse(leaf.validTo))
    throw new Error('Mac signing certificate is outside its validity period.')
  // The same reviewed bundle can be staged before the other platforms
  // finish. Preserve its signing time when packaging that exact build.
  const epoch = process.env.SOURCE_DATE_EPOCH
  const time = epoch && new Date(Number(epoch) * 1000)
  if (time && !(time >= Date.parse(leaf.validFrom) && time <= Date.now()))
    throw new Error('SOURCE_DATE_EPOCH is outside the Mac signing window.')
  temporary(work => {
    const req = join(work, 'designated.req')
    execFileSync('/usr/bin/csreq', ['-r', '=' + expected, '-b', req])
    // No Keychain operations, trust overrides, online timestamp or inherited
    // updater credentials. Only pass the key path to the signing process.
    execFileSync(
      process.env.RCODESIGN_BIN || 'rcodesign',
      [
        'sign',
        '--pem-file',
        cert,
        '--pem-file',
        key,
        '--code-requirements-file',
        req,
        '--entitlements-xml-file',
        resolve(entitlements),
        '--timestamp-url',
        'none',
        ...(time ? ['--signing-time', time.toISOString()] : []),
        resolve(bundle),
      ],
      { cwd: work, stdio: 'pipe', env: { PATH: process.env.PATH, HOME: work, TMPDIR: work } },
    )
  })
  verifyMacIdentity(bundle)
}
