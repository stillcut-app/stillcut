// A native dpkg-deb build on Linux, or the same three standard members via
// macOS libarchive. No host paths, ownership or extended attributes in the .deb.
import { chmodSync, copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'

export function packageDeb({ arch, work, staged }) {
  const x64 = arch === 'x64'
  const cpu = x64 ? 'x86_64' : 'aarch64'
  const architecture = x64 ? 'amd64' : 'arm64'
  const binary = resolve('desktop/target/' + cpu + '-unknown-linux-gnu/release/stillcut-desktop')
  const bin = readFileSync(binary)
  // Match the bundle marker set by Tauri's bundler. This makes the official
  // updater use dpkg for a Debian build, including our cross-built packages.
  const marker = Buffer.from('__TAURI_BUNDLE_TYPE_VAR_UNK')
  const offset = bin.indexOf(marker)
  if (offset < 0 || offset !== bin.lastIndexOf(marker))
    throw new Error('Missing or ambiguous Tauri bundle type')
  bin.write('DEB', offset + marker.length - 3, 'ascii')
  if (bin.readUInt32BE(0) !== 0x7f454c46 || bin[4] !== 2 || bin.readUInt16LE(18) !== (x64 ? 62 : 183))
    throw new Error('Unexpected ELF in ' + binary)
  const { version } = JSON.parse(readFileSync('desktop/tauri.conf.json'))
  const pkg = 'Stillcut-linux-' + arch + '.deb'
  const dest = join(staged, pkg)
  const tree = join(work, 'deb-' + architecture)
  const data = join(tree, 'root')
  const control = process.platform === 'linux' ? join(data, 'DEBIAN') : join(tree, 'control')
  const entries = []
  let size = 0
  function add(name, src, mode = 0o644) {
    const target = join(data, name)
    mkdirSync(dirname(target), { recursive: true, mode: 0o755 })
    if (typeof src === 'string') copyFileSync(src, target)
    else writeFileSync(target, src)
    chmodSync(target, mode)
    size += Math.ceil(statSync(target).size / 1024)
    entries.push(createHash('md5').update(readFileSync(target)).digest('hex') + '  ' + name)
  }
  mkdirSync(control, { recursive: true })
  add('usr/bin/stillcut-desktop', bin, 0o755)
  add('usr/share/doc/stillcut/copyright', 'web/dist/third-party.txt')
  add('usr/share/doc/stillcut/LICENSE', 'LICENSE')
  add('usr/share/doc/stillcut/NOTICE', 'NOTICE')
  add('usr/share/doc/stillcut/desktop.md', 'docs/desktop.md')
  add(
    'usr/share/applications/app.stillcut.desktop.desktop',
    Buffer.from(`[Desktop Entry]
Type=Application
Name=Stillcut
GenericName=Screen recorder
Comment=Capture a screenshot or video and edit it locally
Exec=stillcut-desktop
Icon=stillcut
Terminal=false
StartupNotify=true
Categories=Graphics;AudioVideo;Recorder;
Keywords=capture;screenshot;video;recording;editor;
Actions=RecordingControls;StopRecording;

[Desktop Action RecordingControls]
Name=Show recording controls
Exec=stillcut-desktop

[Desktop Action StopRecording]
Name=Stop recording
Exec=stillcut-desktop --stop-recording
`),
  )
  for (const [px, source] of [
    [32, '32x32'],
    [64, '64x64'],
    [128, '128x128'],
    [256, '128x128@2x'],
    [512, 'icon'],
  ]) {
    const img = readFileSync('desktop/icons/' + source + '.png')
    if (img.readUInt32BE(16) !== px || img.readUInt32BE(20) !== px)
      throw new Error('Unexpected icon size ' + px)
    add('usr/share/icons/hicolor/' + px + 'x' + px + '/apps/stillcut.png', img)
  }
  writeFileSync(join(control, 'md5sums'), entries.join('\n') + '\n')
  const depends = [
    'libc6 (>= 2.36)',
    'libgcc-s1',
    'libgtk-3-0',
    'libglib2.0-0',
    'libwebkit2gtk-4.1-0',
    'libgdk-pixbuf-2.0-0',
    'libcairo2',
    'libdbus-1-3',
    'libjavascriptcoregtk-4.1-0',
    'libsoup-3.0-0',
    'libayatana-appindicator3-1',
    'librsvg2-2',
    'libxdo3',
    'libx11-6',
    'libxcb1',
    'libxcb-randr0',
    'libxcb-shm0',
    'libpipewire-0.3-0',
    'ffmpeg',
    'gstreamer1.0-libav',
    'gstreamer1.0-plugins-good',
    'gstreamer1.0-plugins-bad',
  ]
  writeFileSync(
    join(control, 'control'),
    `Package: stillcut
Version: ${version}
Architecture: ${architecture}
Maintainer: Stillcut local build <build@localhost>
Section: graphics
Priority: optional
Depends: ${depends.join(', ')}
Recommends: pkexec, tesseract-ocr
Installed-Size: ${size}
Description: Record and edit your screen on this device
 Capture screenshots, video and sound. Crop, annotate and export locally.
 Connect to a self-hosted Stillcut server for share links and chat previews.
`,
  )
  const run = (binary, args) =>
    execFileSync(binary, args, {
      cwd: tree,
      stdio: 'inherit',
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    })
  if (process.platform === 'linux') {
    run('dpkg-deb', ['--root-owner-group', '-Zgzip', '--build', data, dest])
  } else {
    writeFileSync(join(tree, 'debian-binary'), '2.0\n')
    for (const [member, folder] of [
      ['control.tar.gz', control],
      ['data.tar.gz', data],
    ])
      run('bsdtar', [
        '--uid',
        '0',
        '--gid',
        '0',
        '--uname',
        'root',
        '--gname',
        'root',
        '--format=ustar',
        '--no-xattrs',
        '-czf',
        member,
        '-C',
        folder,
        '.',
      ])
    run('bsdtar', [
      '-cf',
      dest,
      '--format=ar',
      '--uid',
      '0',
      '--gid',
      '0',
      'debian-binary',
      'control.tar.gz',
      'data.tar.gz',
    ])
  }
  return pkg
}
