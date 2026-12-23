// Sign outside the repository. Never include a key in the staging tree.
// The desktop verifies the manifest separately before accepting package URLs.
import { readFileSync, writeFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export function signUpdates(staged) {
  const {
    version,
    plugins: { updater },
  } = JSON.parse(readFileSync('desktop/tauri.conf.json'))
  const endpoint = updater.endpoints[0]
  if (!/^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/releases\/latest\/download\/Stillcut-update\.json$/.test(endpoint))
    throw new Error('Expected the fixed release endpoint')
  const repo = endpoint.slice(0, -'/releases/latest/download/Stillcut-update.json'.length)
  const base = repo + '/releases/download/v' + version + '/'
  if (!/^\d+\.\d+\.\d+$/.test(version) || !updater.requireSignedVersion)
    throw new Error('Expected a stable, version-bound release')
  if (!process.env.TAURI_SIGNING_PRIVATE_KEY_PATH && !process.env.TAURI_SIGNING_PRIVATE_KEY)
    throw new Error('Set TAURI_SIGNING_PRIVATE_KEY_PATH to a signing key outside the checkout.')
  const result = [],
    platforms = {}
  const sign = file => {
    const full = join(staged, file)
    if (!statSync(full).isFile() || statSync(full).size <= 0)
      throw new Error('Missing update artifact ' + file)
    execFileSync(
      process.execPath,
      [resolve('node_modules/@tauri-apps/cli/tauri.js'), 'signer', 'sign', '--app-version', version, full],
      {
        stdio: ['ignore', 'ignore', 'inherit'],
        env: {
          ...process.env,
          CI: 'true',
          TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? '',
        },
      },
    )
    result.push(file + '.sig')
    return readFileSync(full + '.sig', 'utf8').trim()
  }
  for (const [arch, cpu] of [
    ['arm64', 'aarch64'],
    ['x64', 'x86_64'],
  ]) {
    for (const [os, name] of [
      ['darwin', 'mac-' + arch + '.app.tar.gz'],
      ['windows', 'windows-' + arch + '.exe'],
      ['linux', 'linux-' + arch + '.deb'],
    ]) {
      const file = 'Stillcut-' + name
      platforms[os + '-' + cpu] = { url: base + file, signature: sign(file) }
    }
  }
  const index = { version, pub_date: new Date().toISOString(), platforms }
  const manifest = (name, data) => {
    writeFileSync(join(staged, name), JSON.stringify(data, null, 2) + '\n')
    result.push(name)
    sign(name)
  }
  manifest('Stillcut-update.json', index)
  // Versions 1.0.0–1.0.1 pin both the feed and the package paths to
  // the previous owner. GitHub redirects those exact URLs after a transfer.
  // Keep the new client and forks entirely independent of that redirect.
  if (repo === 'https://github.com/stillcut-app/stillcut') {
    const legacy = structuredClone(index)
    for (const entry of Object.values(legacy.platforms)) {
      entry.url = 'https://github.com/huntiezz/stillcut' + entry.url.slice(repo.length)
    }
    manifest('latest.json', legacy)
  }
  return result
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('Pass the staging directory.')
  console.log('Prepared', signUpdates(resolve(process.argv[2])).join(', '))
}
