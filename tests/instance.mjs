import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

export const bin = resolve(
  process.env.STILLCUT_BIN || 'target/debug/stillcut' + (process.platform === 'win32' ? '.exe' : ''),
)
export async function server(options = {}, needDist = true) {
  const dir = mkdtempSync(join(tmpdir(), 'stillcut-test-'))
  const reservation = createServer()
  reservation.listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const host = '127.0.0.1:' + reservation.address().port
  const origin = 'http://' + host
  reservation.close()
  await once(reservation, 'close')
  const env = {
    ...process.env,
    STILLCUT_WEB_ORIGIN: '',
    STILLCUT_S3_BUCKET: '',
    STILLCUT_S3_ACCESS_KEY_ID: '',
    STILLCUT_S3_SECRET_ACCESS_KEY: '',
    STILLCUT_R2_ACCOUNT_ID: '',
    STILLCUT_S3_ENDPOINT: '',
    STILLCUT_TRANSCRIBE: '',
    STILLCUT_EDIT_PROVIDER: '',
    STILLCUT_OPENAI_API_KEY: '',
    STILLCUT_DOWNLOADS: dir,
    STILLCUT_BIND: host,
    STILLCUT_ORIGIN: origin,
    STILLCUT_DATA: dir,
    STILLCUT_WEB: needDist ? 'web/dist' : 'web',
    STILLCUT_UPLOAD_KEY: '',
    STILLCUT_MAX_SECONDS: '60',
    STILLCUT_UPLOAD_MB: '32',
    ...(typeof options === 'function' ? options(origin) : options),
  }
  if (!existsSync(bin)) throw new Error('Build the Rust server first: ' + bin)
  const child = spawn(bin, [], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  child.stdout.on('data', v => (log += v))
  child.stderr.on('data', v => (log += v))
  function cli(...args) {
    return execFileSync(bin, args, { encoding: 'utf8', env })
  }
  async function close() {
    if (child.exitCode == null && child.signalCode == null) {
      const ended = once(child, 'exit')
      child.kill('SIGTERM')
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000)
      await ended
      clearTimeout(timer)
    }
    rmSync(dir, { recursive: true, force: true })
  }
  for (let i = 0; i < 100; i++) {
    if (log.includes('Stillcut ready')) return { dir, origin, close, cli, log: () => log, env }
    if (child.exitCode != null) break
    await delay(50)
  }
  await close()
  throw new Error('Failed to start Stillcut. ' + log)
}
export function fixture(dir, type = 'mp4', audio = 1, seconds = 1.6) {
  const file = join(dir, 'fixture-' + audio + '.' + type)
  const opts = ['-threads', '2', '-filter_threads', '1', '-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=24']
  for (let i = 0; i < audio; i++)
    opts.push('-f', 'lavfi', '-i', 'sine=frequency=' + (500 + i * 250) + ':sample_rate=48000')
  opts.push('-map', '0:v:0')
  for (let i = 0; i < audio; i++) opts.push('-map', i + 1 + ':a:0')
  const webm = type === 'webm'
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    ...opts,
    '-threads',
    '2',
    '-c:v',
    webm ? 'libvpx' : 'libx264',
    '-c:a',
    webm ? 'libopus' : 'aac',
    '-metadata',
    'title=DO NOT LEAK',
    '-t',
    String(seconds),
    file,
  ])
  return file
}
