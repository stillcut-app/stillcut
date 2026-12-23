import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const mode = process.argv[2] || 'start'
const dev = mode === 'dev'
const desktop = mode === 'desktop'
const ext = process.platform === 'win32' ? '.exe' : ''
const binary = resolve('target', dev ? 'debug' : 'release', 'stillcut' + ext)
const tools = new Set()
let closing = false
function close(code = 0) {
  if (closing) return
  closing = true
  process.exitCode = code
  for (const proc of tools) {
    try {
      if (process.platform === 'win32') proc.kill()
      else process.kill(-proc.pid, 'SIGTERM')
    } catch {
      /* already exited */
    }
  }
}
process.on('SIGINT', () => close())
process.on('SIGTERM', () => close())
function serve(cmd, args = [], options = {}) {
  const proc = spawn(cmd, args, { stdio: 'inherit', detached: process.platform !== 'win32', ...options })
  tools.add(proc)
  proc.on('error', e => {
    tools.delete(proc)
    console.error(e.message)
    close(1)
  })
  proc.on('exit', code => {
    tools.delete(proc)
    close(code || 0)
  })
  return proc
}
async function run(cmd, args) {
  const proc = spawn(cmd, args, { stdio: 'inherit' })
  const [code] = await once(proc, 'exit')
  if (code !== 0) throw new Error('Build failed. Check the output above.')
}
async function available(url, marker) {
  let r
  try {
    r = await fetch(url, { signal: AbortSignal.timeout(1800) })
  } catch {
    return false
  }
  if (!r.ok || !(await r.text()).includes(marker))
    throw new Error('Another service is already listening at ' + url)
  return true
}
async function waitReady(url, key) {
  for (let i = 0; i < 140 && !closing; i++) {
    if (await available(url, key)) return
    await delay(120)
  }
  if (!closing) throw new Error('Server did not start at ' + url)
}
try {
  if (!dev && !desktop) {
    if (!existsSync(binary)) throw new Error('Run npm run build first.')
    serve(binary, process.argv.slice(2))
  } else {
    if (dev) {
      const api = 'http://127.0.0.1:4123/api/config'
      if (!(await available(api, '"product":"Stillcut"'))) {
        await run('cargo', ['build', '--locked'])
        const dist = existsSync('web/dist/index.html') ? 'web/dist' : 'web'
        serve(binary, [], {
          env: {
            ...process.env,
            STILLCUT_WEB: dist,
            STILLCUT_BIND: '127.0.0.1:4123',
            STILLCUT_ORIGIN: 'http://127.0.0.1:4123',
          },
        })
        await waitReady(api, '"product":"Stillcut"')
      }
    }
    const ui = 'http://127.0.0.1:5135/'
    if (!closing && !(await available(ui, '<!--stillcut-head-->'))) {
      serve(process.execPath, ['node_modules/vite/bin/vite.js', 'web'])
      await waitReady(ui, '<!--stillcut-head-->')
    }
    if (!closing) console.log('Stillcut development app: ' + ui + 'app')
    if (!closing && desktop) {
      serve(process.execPath, [resolve('node_modules/@tauri-apps/cli/tauri.js'), 'dev'], { cwd: 'desktop' })
    }
  }
} catch (error) {
  console.error(error.message)
  close(1)
}
