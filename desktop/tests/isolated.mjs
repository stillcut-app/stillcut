// Launch a debug build with a unique, non-persistent webview. A separate
// Rust entry point recognizes this exact identifier at compile and run time.
import { spawn, spawnSync } from 'node:child_process'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))

export async function isolated(prepare, timeoutMs = 30000, loopbackService) {
  if (loopbackService) assert.match(loopbackService, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
  // FrontendDist tries URL parsing before treating a string as a directory.
  // A Windows drive prefix is a valid URL scheme. Build from a relative
  // directory on the same volume so WebView2 uses the embedded protocol.
  const fixtures = join(process.cwd(), 'target')
  mkdirSync(fixtures, { recursive: true })
  const frontend = mkdtempSync(join(fixtures, 'stillcut-bridge-'))
  // Keep the synthetic inputs and streamed outputs under the OS temp root,
  // separate from both the app bundle and the ephemeral webview profile.
  const folder = mkdtempSync(join(tmpdir(), 'stillcut-source-'))
  const identifier = 'app.stillcut.bridge' + randomBytes(12).toString('hex')
  const home = homedir()
  const mac = process.platform === 'darwin',
    win = process.platform === 'win32'
  const cache = mac
    ? join(home, 'Library/Caches')
    : win
      ? process.env.LOCALAPPDATA
      : process.env.XDG_CACHE_HOME || join(home, '.cache')
  const settings = mac
    ? join(home, 'Library/Application Support')
    : win
      ? process.env.APPDATA
      : process.env.XDG_CONFIG_HOME || join(home, '.config')
  const projects = mac ? settings : win ? cache : process.env.XDG_DATA_HOME || join(home, '.local/share')
  const appDirs = [...new Set([cache, settings, projects])].map(dir => join(dir, identifier))
  for (const dir of appDirs) assert(!existsSync(dir))
  const page = join(frontend, 'page')
  const work = join(cache, identifier, 'work')
  const cookie = 'stillcut=' + randomBytes(32).toString('base64url')
  const binary = join(
    process.env.CARGO_TARGET_DIR || 'target',
    'debug',
    win ? 'stillcut-desktop.exe' : 'stillcut-desktop',
  )
  const backup = join(dirname(binary), identifier)
  let app,
    timeout,
    server,
    cancel,
    building = false
  try {
    const handler = await prepare({
      folder,
      page,
      work,
      cookie,
      projectFiles: join(projects, identifier, 'projects'),
    })
    let finish
    const result = new Promise(resolve => {
      finish = resolve
    })
    // Let the cleanup below stop only our child and restore the developer's
    // debug binary when a running check is interrupted.
    cancel = signal => finish({ ok: false, error: 'Desktop check interrupted by ' + signal })
    process.once('SIGINT', cancel)
    process.once('SIGTERM', cancel)
    const progress = []
    server = createServer(async (req, res) => {
      try {
        // For the full desktop round trip, forward API calls and the actual
        // media stream to the disposable Rust service. Keep test messages local.
        if (loopbackService && req.url != '/api/result' && req.url != '/api/progress') {
          assert.match(req.url, /^\/(?:api|m|s)\//)
          if (req.url.startsWith('/api/')) assert.equal(req.headers['x-stillcut'], '1')
          const upstream = request(
            loopbackService + req.url,
            {
              method: req.method,
              headers: { ...req.headers, host: new URL(loopbackService).host },
            },
            response => {
              res.writeHead(response.statusCode, response.headers)
              response.pipe(res)
            },
          )
          upstream.on('error', error => {
            if (!res.headersSent) res.writeHead(502)
            res.end('{}')
            finish({ ok: false, error: String(error) })
          })
          req.pipe(upstream)
          return
        }
        assert.equal(req.headers['x-stillcut'], '1')
        const chunks = []
        for await (const part of req) chunks.push(part)
        const raw = Buffer.concat(chunks)
        if (req.method === 'POST' && req.url === '/api/result') {
          const report = JSON.parse(raw.toString())
          if (!report.ok) {
            const sizes = path =>
              existsSync(path) ? readdirSync(path).map(name => statSync(join(path, name)).size) : []
            report.stagedBytes = sizes(work)
            report.projectBytes = sizes(join(projects, identifier, 'projects'))
          }
          res.end('{}')
          finish(report)
          return
        }
        if (req.method === 'POST' && req.url === '/api/progress') {
          const detail = JSON.parse(raw.toString())
          progress.push(detail)
          res.end('{}')
          return
        }
        await handler({ req, res, raw, origin })
      } catch (error) {
        if (!res.headersSent) res.writeHead(400)
        res.end('{}')
        finish({ ok: false, error: String(error) })
      }
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = 'http://127.0.0.1:' + server.address().port
    const {
      app: {
        windows: [window],
      },
    } = JSON.parse(readFileSync('tauri.conf.json', 'utf8'))
    const config = {
      identifier,
      build: { frontendDist: relative(process.cwd(), page).split(sep).join('/') },
      app: {
        windows: [
          {
            ...window,
            // A person editing a project is in the foreground. Give the
            // permanently hidden test WebView that scheduling policy on macOS.
            // Keep the installed app's power-saving behavior unchanged.
            backgroundThrottling:
              mac && !process.env.STILLCUT_SMOKE_INACTIVE ? 'disabled' : window.backgroundThrottling,
            visible: false,
            focus: false,
            incognito: true,
            skipTaskbar: true,
          },
        ],
        security: {
          capabilities: [
            {
              identifier: 'smoke',
              description: 'Listen for local app events',
              windows: ['main'],
              permissions: ['core:event:allow-listen', 'core:event:allow-unlisten'],
            },
          ],
        },
      },
    }
    const env = {
      ...process.env,
      CARGO_PROFILE_DEV_DEBUG_ASSERTIONS: 'true',
      STILLCUT_SMOKE_ID: identifier,
      STILLCUT_DESKTOP_ORIGIN: origin,
      TAURI_CONFIG: JSON.stringify(config),
    }
    if (existsSync(binary)) renameSync(binary, backup)
    building = true
    const build = spawnSync('cargo', ['build', '--locked', '--features', 'custom-protocol'], {
      env,
      stdio: 'inherit',
    })
    assert.equal(build.status, 0, 'Tauri fixture failed to build')
    app = spawn(binary, [], { env, stdio: 'inherit', windowsHide: true })
    app.once('error', error => finish({ ok: false, error: String(error) }))
    app.once('exit', code => finish({ ok: false, error: 'app exited early ' + code }))
    timeout = setTimeout(
      () => finish({ ok: false, error: 'timeout waiting for the fixture page', progress }),
      timeoutMs,
    )
    const report = await result
    console.log(report)
    assert(report.ok)
    return report
  } finally {
    clearTimeout(timeout)
    if (app?.pid && app.exitCode === null && app.signalCode === null) {
      const ended = once(app, 'exit')
      if (app.kill('SIGTERM')) {
        const stop = setTimeout(() => app.kill('SIGKILL'), 3000)
        try {
          await ended
        } finally {
          clearTimeout(stop)
        }
      }
    }
    if (cancel) {
      process.off('SIGINT', cancel)
      process.off('SIGTERM', cancel)
    }
    server?.close()
    server?.closeAllConnections()
    if (building) {
      rmSync(binary, { force: true })
      if (existsSync(backup)) renameSync(backup, binary)
    }
    // WebView2 may retain its exclusive profile lock briefly after the
    // parent process exits. Only touch this run’s random fixture directories.
    const cleanup = { recursive: true, force: true, maxRetries: 16, retryDelay: 75 }
    for (const dir of appDirs) rmSync(dir, cleanup)
    rmSync(folder, cleanup)
    rmSync(frontend, cleanup)
  }
}
