// Check the finished archives with independent extracts. Never start the signed
// windowed app in CI. The test only starts the server inside a throwaway folder.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  existsSync,
  readFileSync,
  rmSync,
  statSync,
  lstatSync,
  readdirSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { verifyMacIdentity } from '../scripts/mac-signing.mjs'
const root = resolve('release')
const temp = mkdtempSync(join(tmpdir(), 'stillcut-archives-'))
const extract = (name, dir) => execFileSync('unzip', ['-q', join(root, name), '-d', join(temp, dir)])
async function verify(dir) {
  const files = new Map()
  for (const line of readFileSync(join(dir, 'SHA256SUMS'), 'utf8').trim().split('\n')) {
    assert.match(line, /^[a-f0-9]{64}  (?:Stillcut-[a-zA-Z0-9.-]+|latest\.json(?:\.sig)?)$/)
    const [digest, file] = line.split('  ')
    assert(!files.has(file), 'Duplicate archive ' + file)
    assert(lstatSync(join(dir, file)).isFile(), 'Expected a regular release file')
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(join(dir, file))) hash.update(chunk)
    assert.equal(hash.digest('hex'), digest, file)
    files.set(file, digest)
    console.log(file, statSync(join(dir, file)).size, 'bytes')
  }
  return files
}
try {
  const outer = await verify(root)
  const source = execFileSync('unzip', ['-Z1', join(root, 'Stillcut-source.zip')], { encoding: 'utf8' })
    .trim()
    .split('\n')
  assert(
    !source.some(f =>
      /(?:^|\/)(?:target|node_modules|\.env|\.data|gen|dist|\.git|\.DS_Store)(?:\/|$)|\.(?:zip|dmg|sqlite|pem|pfx|db|log|key)$/.test(
        f,
      ),
    ),
    'Only source files belong in the source archive',
  )
  const mcp = ['server', 'tools', 'schema', 'editing'].map(file => 'tools/mcp/' + file + '.mjs')
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  assert(!source.some(f => f.includes('/local-wallpapers/')))
  function verifyServerTools(path) {
    for (const file of mcp) assert.deepEqual(readFileSync(join(path, file)), readFileSync(file))
    assert(!existsSync(join(path, 'web', 'dist', 'local-wallpapers')))
    const page = name => readFileSync(join(path, 'web', 'dist', 'pages', name + '.html'), 'utf8')
    assert(page('download').includes(`/releases/download/v${version}/Stillcut-windows-x64.exe`))
    assert(page('docs-self-hosting').includes(`git clone --branch v${version} `))
  }
  for (const name of [
    'LICENSE',
    'NOTICE',
    'SECURITY.md',
    'desktop/updater.pub',
    'desktop/mac-release.sha256',
    'launch/render.mjs',
    'desktop/src/main.rs',
    'desktop/icons/icon.icns',
    'web/src/app.tsx',
    'web/public/third-party.txt',
    'server/src/main.rs',
    'tests/automatic.mjs',
    'docs/testing.md',
    'docs/self-hosting.md',
    'docs/mcp.md',
    'docs/replay.md',
    ...mcp,
    '.env.example',
    'scripts/release.mjs',
    'workshop/Studio.stories.tsx',
  ]) {
    assert(source.includes('Stillcut/' + name), name + ' missing')
  }
  extract('Stillcut-extension.zip', 'extension')
  const extension = JSON.parse(readFileSync(join(temp, 'extension', 'manifest.json'), 'utf8'))
  assert.equal(extension.manifest_version, 3)
  assert.equal(extension.version, version)
  extract('Stillcut-selfhost.zip', 'host')
  const host = join(temp, 'host', 'Stillcut')
  const downloads = join(host, 'release')
  const inner = await verify(downloads)
  assert(outer.delete('Stillcut-selfhost.zip'))
  assert.deepEqual(inner, outer, 'The bundle contains the exact downloadable artifacts except itself')
  assert.deepEqual(
    readdirSync(downloads)
      .filter(name => name !== '.gitkeep' && name !== 'SHA256SUMS')
      .sort(),
    [...inner.keys()].sort(),
  )
  if (process.env.STILLCUT_VERIFY_TREE === '1') {
    const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)
    const packaged = source.filter(name => !name.endsWith('/')).map(name => name.slice('Stillcut/'.length))
    assert.deepEqual(packaged.sort(), tracked.sort(), 'Source archive should exactly match the tracked files')
    extract('Stillcut-source.zip', 'source')
    for (const name of tracked) {
      const current = readFileSync(name)
      for (const path of [join(temp, 'source', 'Stillcut', name), join(host, name)]) {
        assert(
          lstatSync(path).isFile() && readFileSync(path).equals(current),
          'Different in archive: ' + name,
        )
      }
    }
    console.log('Both source trees match all', tracked.length, 'tracked files')
  }
  const extra = []
  if (existsSync(join(host, 'release', 'Stillcut-launch.mp4'))) extra.push('Stillcut-launch.mp4')
  for (const [arch, machine] of [
    ['x64', 0x8664],
    ['arm64', 0xaa64],
  ]) {
    const name = 'Stillcut-windows-' + arch + '.zip'
    if (!existsSync(join(host, 'release', name))) continue
    extra.push(name)
    extract(name, arch)
    const installer = name.replace('.zip', '.exe')
    assert(
      readFileSync(join(host, 'release', installer))
        .subarray(0, 2)
        .equals(Buffer.from('MZ')),
    )
    extra.push(installer)
    for (const filename of ['Stillcut.exe', 'WebView2Loader.dll']) {
      const bin = readFileSync(join(temp, arch, filename))
      const pe = bin.readUInt32LE(60)
      assert.equal(bin.readUInt16LE(0), 0x5a4d)
      assert.equal(bin.readUInt32LE(pe), 0x4550)
      assert.equal(bin.readUInt16LE(pe + 4), machine)
      assert.equal(bin.readUInt16LE(pe + 24), 0x20b)
      if (filename.endsWith('.exe')) {
        assert.equal(bin.readUInt16LE(pe + 24 + 68), 2, 'Expected a Windows GUI executable')
        assert(bin.includes('WebView2Loader.dll'))
      } else assert(bin.readUInt16LE(pe + 22) & 0x2000, 'Expected a dynamic-link library')
    }
    assert(existsSync(join(temp, arch, 'Read me.txt')))
    for (const name of ['WebView2-LICENSE.txt', 'WebView2-NOTICE.txt'])
      assert(existsSync(join(temp, arch, name)))
    console.log('Verified the portable app and matching WebView2 loader for Windows ' + arch)
  }
  if (existsSync(join(host, 'release', 'Stillcut-mac-x64.dmg'))) {
    extra.push('Stillcut-mac-x64.dmg')
    execFileSync('hdiutil', ['verify', '-quiet', join(host, 'release', 'Stillcut-mac-x64.dmg')])
  }
  const linux = []
  for (const [arch, cpu, machine] of [
    ['x64', 'amd64', 62],
    ['arm64', 'arm64', 183],
  ]) {
    const name = 'Stillcut-linux-' + arch + '.deb'
    const file = join(host, 'release', name)
    if (!existsSync(file)) continue
    extra.push(name)
    const component = key => execFileSync('ar', ['p', file, key], { maxBuffer: 64 << 20 })
    assert.equal(component('debian-binary').toString(), '2.0\n')
    const dir = join(temp, 'debian-' + arch)
    const control = execFileSync('tar', ['-xOzf', '-', './control'], {
      input: component('control.tar.gz'),
    }).toString()
    assert(
      control.includes('Architecture: ' + cpu + '\n') &&
        control.includes('libwebkit2gtk-4.1-0') &&
        control.includes('ffmpeg'),
    )
    mkdirSync(dir)
    execFileSync('tar', ['-xzf', '-', '-C', dir], { input: component('data.tar.gz') })
    const exe = join(dir, 'usr/bin/stillcut-desktop')
    const bin = readFileSync(exe)
    assert.equal(bin.readUInt16LE(18), machine)
    assert(bin.includes('libwebkit2gtk-4.1.so.0'))
    assert(bin.includes('__TAURI_BUNDLE_TYPE_VAR_DEB'))
    assert(!bin.includes('__TAURI_BUNDLE_TYPE_VAR_UNK'))
    assert(statSync(exe).mode & 0o100)
    assert(existsSync(join(dir, 'usr/share/icons/hicolor/512x512/apps/stillcut.png')))
    const app = readFileSync(join(dir, 'usr/share/applications/app.stillcut.desktop.desktop'), 'utf8')
    assert(app.includes('Actions=RecordingControls;StopRecording;'))
    assert(app.includes('Exec=stillcut-desktop --stop-recording'))
    assert.equal(app.match(/^Exec=stillcut-desktop$/gm)?.length, 2)
    const hashes = execFileSync('tar', ['-xOzf', '-', './md5sums'], {
      input: component('control.tar.gz'),
    }).toString()
    for (const line of hashes.trim().split('\n')) {
      const [sum, name] = line.split('  ')
      assert.equal(
        createHash('md5')
          .update(readFileSync(join(dir, name)))
          .digest('hex'),
        sum,
      )
    }
    console.log(
      'Verified Debian package, executable, dependencies, file integrity and application icons for',
      cpu,
    )
  }
  for (const [arch, machine] of [
    ['amd64', 62],
    ['arm64', 183],
  ]) {
    const filename = 'Stillcut-server-linux-' + arch + '.tar.gz'
    if (!existsSync(join(host, 'release', filename))) continue
    linux.push(filename)
    execFileSync('tar', ['-xzf', join(root, filename), '-C', temp])
    const dir = join(temp, 'stillcut-linux-' + arch)
    verifyServerTools(dir)
    const binary = readFileSync(join(dir, 'stillcut'))
    assert.equal(binary.readUInt32BE(0), 0x7f454c46)
    assert.equal(binary.readUInt16LE(18), machine)
    assert.equal(binary[4], 2)
    const start = Number(binary.readBigUInt64LE(32)),
      stride = binary.readUInt16LE(54),
      n = binary.readUInt16LE(56)
    for (let p = 0; p < n; p++)
      assert.notEqual(
        binary.readUInt32LE(start + stride * p),
        3,
        'The Linux executable must not require a dynamic linker',
      )
    assert(statSync(join(dir, 'stillcut')).mode & 0o100)
    assert(existsSync(join(dir, 'web', 'dist', 'index.html')))
    console.log('Checked ELF architecture, file mode and static linking for', arch)
  }
  if (process.env.COMPOSE_BIN) {
    execFileSync(process.env.COMPOSE_BIN, ['-f', 'compose.yaml', 'config', '--quiet'], {
      cwd: host,
      env: {
        ...process.env,
        STILLCUT_DOMAIN: 'demo.example.org',
        STILLCUT_OPERATOR: 'Fixture',
        STILLCUT_CONTACT: 'owner@example.org',
        STILLCUT_UPLOAD_KEY: 'temporary-settings-for-check-only',
      },
    })
    console.log('Compose parses the packaged source and downloads.')
  }
  if (existsSync(join(root, 'Stillcut-server-mac-arm64.zip'))) {
    extract('Stillcut-server-mac-arm64.zip', 'server')
    const dir = join(temp, 'server', 'Stillcut Server')
    verifyServerTools(dir)
    const app = join(root, 'Stillcut.app')
    const dmg = join(root, 'Stillcut-mac-arm64.dmg')
    execFileSync('codesign', ['--verify', '--deep', '--strict', app])
    if (outer.has('Stillcut-update.json')) {
      const expected = verifyMacIdentity(app)
      for (const arch of ['arm64', 'x64']) {
        const archive = 'Stillcut-mac-' + arch + '.app.tar.gz'
        assert(outer.has(archive))
        const unpack = join(temp, 'updater-' + arch)
        mkdirSync(unpack)
        execFileSync('tar', ['-xzf', join(root, archive), '-C', unpack])
        const installed = join(unpack, 'Stillcut.app')
        assert.equal(verifyMacIdentity(installed), expected)
        const bin = 'Contents/MacOS/stillcut-desktop'
        execFileSync('lipo', [join(installed, bin), '-verify_arch', arch === 'x64' ? 'x86_64' : 'arm64'])
        if (arch === 'arm64') execFileSync('cmp', [join(installed, bin), join(app, bin)])
      }
      console.log('Both updater bundles match the pinned Mac app identity.')
    }
    execFileSync('hdiutil', ['verify', '-quiet', dmg])
    const plist = JSON.parse(
      execFileSync('plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents', 'Info.plist')]),
    )
    assert.equal(plist.CFBundleIdentifier, 'app.stillcut.desktop')
    assert.equal(plist.LSMinimumSystemVersion, '15.0')
    assert(
      plist.NSCameraUsageDescription &&
        plist.NSMicrophoneUsageDescription &&
        plist.NSAudioCaptureUsageDescription,
    )
    process.env.STILLCUT_BIN = join(dir, 'Start Stillcut.command')
    const { server, fixture } = await import('./instance.mjs')
    const s = await server({ STILLCUT_DOWNLOADS: join(host, 'release') })
    try {
      const get = path => fetch(s.origin + path)
      assert.equal(await (await get('/healthz')).text(), 'ok')
      const config = await (await get('/api/config')).json()
      assert.equal(config.product, 'Stillcut')
      assert.deepEqual(
        config.downloads.sort(),
        [
          ...linux,
          ...extra,
          'SHA256SUMS',
          'Stillcut-mac-arm64.dmg',
          'Stillcut-extension.zip',
          'Stillcut-source.zip',
          'Stillcut-server-mac-arm64.zip',
        ].sort(),
      )
      for (const file of config.downloads) {
        const r = await fetch(s.origin + '/downloads/' + file, { method: 'HEAD' })
        assert.equal(r.status, 200)
        // The bundled checksums omit the enclosing ZIP to avoid recursion.
        assert.equal(Number(r.headers.get('content-length')), statSync(join(downloads, file)).size)
      }
      assert.equal(
        await (await get('/downloads/SHA256SUMS')).text(),
        readFileSync(join(downloads, 'SHA256SUMS'), 'utf8'),
      )
      assert.equal((await get('/downloads/Stillcut-selfhost.zip')).status, 404)
      if (extra.includes('Stillcut-launch.mp4')) {
        const film = await fetch(s.origin + '/downloads/Stillcut-launch.mp4', {
          headers: { Range: 'bytes=0-63' },
        })
        assert.equal(film.status, 206)
        assert.equal(film.headers.get('content-type'), 'video/mp4')
        assert.match(film.headers.get('content-disposition'), /^inline/)
        assert.equal(Buffer.from(await film.arrayBuffer()).toString('ascii', 4, 8), 'ftyp')
      }
      for (const path of [
        '/',
        '/app',
        '/app?demo',
        '/download',
        '/privacy',
        '/terms',
        '/aup',
        '/help',
        '/report',
      ]) {
        const res = await get(path)
        assert.equal(res.status, 200, path)
        const html = await res.text()
        if (path === '/app' || path.startsWith('/app?')) {
          assert(html.includes('<title>Stillcut — Dashboard</title>'), path)
          assert(html.includes('name="robots" content="noindex,nofollow"'), path)
          assert(!html.includes('property="og:image"'), path)
        } else {
          assert(html.includes('property="og:image" content="' + s.origin + '/social.png"'), path)
        }
        assert(!html.includes('<!--stillcut-head-->'), path)
      }
      const card = Buffer.from(await (await get('/social.png')).arrayBuffer())
      assert.equal(card.readUInt32BE(16), 1200)
      assert.equal(card.readUInt32BE(20), 630)
      const init = await fetch(s.origin + '/api/library', {
        method: 'POST',
        headers: { 'x-stillcut': '1', 'content-type': 'application/json' },
        body: JSON.stringify({ device: 'Package check', accessKey: '' }),
      })
      assert.equal(init.status, 200)
      const headers = { 'x-stillcut': '1', cookie: init.headers.get('set-cookie').split(';')[0] }
      const res = await fetch(s.origin + '/api/uploads?kind=video&ttl=3600', {
        method: 'POST',
        headers,
        body: readFileSync(fixture(s.dir)),
      })
      assert.equal(res.status, 201)
      const item = await res.json()
      const html = await (await get('/s/' + item.id)).text()
      assert(html.includes(s.origin + '/m/' + item.id + '/clip.mp4'))
      const range = await fetch(s.origin + '/m/' + item.id + '/clip.mp4', {
        headers: { Range: 'bytes=0-63' },
      })
      assert.equal(range.status, 206)
      assert.equal((await range.arrayBuffer()).byteLength, 64)
      console.log(
        'Mac signature, disk image, public downloads, server launcher, routes, social card, H.264 link and byte ranges verified.',
      )
    } finally {
      await s.close()
    }
  }
} finally {
  rmSync(temp, { recursive: true, force: true })
}
