#!/usr/bin/env node
// Local stdio only. Protocol messages are the sole output on stdout.
import { Issue, object } from './schema.mjs'
import { createTools, profile } from './tools.mjs'

const current = '2026-07-28'
const legacy = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const info = { name: 'stillcut', version: '1.0.1' }
const prefix = 'io.modelcontextprotocol/'
const capabilities = { tools: {} }
const instructions =
  'Use only the configured private projects. Never ask for a key or project text. Inspect, preview and present edits for approval before applying. Reload the cloud revision in Stillcut after a write.'
const active = new Map()
const rpcError = (code, message, data) => ({ error: { code, message, data } })
const invalid = rpcError(-32602, 'Invalid parameters')
let handshake,
  ready = false
const identifier = id => Number.isSafeInteger(id) || (typeof id === 'string' && id.length <= 256)
const clientInfo = v => object(v) && typeof v.name === 'string' && typeof v.version === 'string'

async function dispatch(app, method, params, signal) {
  if (!object(params) || (params._meta !== undefined && !object(params._meta))) return invalid
  const meta = params._meta ?? {}
  const version = meta[prefix + 'protocolVersion']
  const modern =
    version !== undefined || method === 'server/discover' || prefix + 'clientCapabilities' in meta
  const result = payload => ({ result: modern ? { resultType: 'complete', ...payload } : payload })
  if (modern) {
    const client = meta[prefix + 'clientInfo']
    if (
      typeof version !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(version) ||
      !object(meta[prefix + 'clientCapabilities']) ||
      (client !== undefined && !clientInfo(client))
    )
      return invalid
    if (version !== current)
      return rpcError(-32022, 'Unsupported protocol version', {
        supported: [current, ...legacy],
        requested: version,
      })
    if (method === 'server/discover')
      return result({
        supportedVersions: [current, ...legacy],
        capabilities,
        instructions,
        _meta: { [prefix + 'serverInfo']: info },
      })
  } else if (method === 'initialize') {
    if (
      handshake ||
      typeof params.protocolVersion !== 'string' ||
      !object(params.capabilities) ||
      !clientInfo(params.clientInfo)
    )
      return invalid
    handshake = legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0]
    return result({ protocolVersion: handshake, serverInfo: info, capabilities, instructions })
  } else if (!ready && method !== 'ping') return invalid
  if (method === 'ping') return result({})
  if (method === 'tools/list') return params.cursor === undefined ? result({ tools: app.tools }) : invalid
  if (method !== 'tools/call') return rpcError(-32601, 'Method not found')
  if (Object.keys(params).some(k => !['_meta', 'name', 'arguments'].includes(k))) return invalid
  const tool = app.tools.find(t => t.name === params.name)
  if (!tool) return rpcError(-32602, 'Unknown or disabled tool')
  try {
    const data = await app.run(tool, params.arguments === undefined ? {} : params.arguments, signal)
    return result({
      content: [{ type: 'text', text: JSON.stringify(data) }],
      ...((modern || handshake >= '2025-06-18') && { structuredContent: data }),
      isError: false,
    })
  } catch (error) {
    if (!(error instanceof Issue)) throw error
    return result({ content: [{ type: 'text', text: error.message }], isError: true })
  }
}

function send(id, message) {
  if (!process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...message }) + '\n')) process.stdin.pause()
}

function receive(app, bytes) {
  let message
  try {
    message = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    send(null, rpcError(-32700, 'Parse error'))
    return
  }
  if (!object(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    send(null, rpcError(-32600, 'Invalid request'))
    return
  }
  const { id, method, params = {} } = message
  if (id === undefined) {
    if (method === 'notifications/initialized' && handshake) ready = true
    if (method === 'notifications/cancelled') {
      const request = active.get(params?.requestId)
      if (request && request.method !== 'initialize') request.controller.abort()
    }
    return
  }
  if (!identifier(id) || active.has(id)) return send(null, rpcError(-32600, 'Invalid request ID'))
  if (active.size >= 8) return send(id, rpcError(-32603, 'Too many active requests'))
  const controller = new AbortController()
  active.set(id, { controller, method })
  void dispatch(app, method, params, controller.signal)
    .catch(() => rpcError(-32603, 'Internal error'))
    .then(response => {
      active.delete(id)
      if (!controller.signal.aborted) send(id, response)
    })
}

function serve(app) {
  // Keep the frame bound even if stdin contains no newline for a long time.
  const line = Buffer.alloc(65536)
  let used = 0,
    oversized = false
  process.stdout.on('error', () => process.exit(1))
  process.stdout.on('drain', () => process.stdin.resume())
  process.stdin.on('error', () => process.exit(1))
  process.stdin.on('data', chunk => {
    for (let start = 0; start < chunk.length;) {
      const newline = chunk.indexOf(10, start)
      const end = newline === -1 ? chunk.length : newline
      if (used + end - start > line.length) oversized = true
      if (!oversized) used += chunk.copy(line, used, start, end)
      if (newline === -1) return
      if (oversized) send(null, rpcError(-32600, 'Request exceeds 64 KiB'))
      else if (used) receive(app, line.subarray(0, used))
      start = end + 1
      used = 0
      oversized = false
    }
  })
}

try {
  if (process.argv.length !== 2)
    throw new Issue('Configure Stillcut MCP using the operator environment only.')
  serve(createTools(profile(process.env)))
} catch (error) {
  console.error(error instanceof Issue ? error.message : 'Could not load the Stillcut MCP profile.')
  process.exitCode = 1
}
