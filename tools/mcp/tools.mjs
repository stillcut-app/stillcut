import { randomUUID } from 'node:crypto'
import { edits, inspect, prepare, summary } from './editing.mjs'
import {
  checkSnapshot,
  id,
  integer,
  Issue,
  object,
  requireThat,
  revision,
  shape,
  text,
  time,
  valid,
} from './schema.mjs'

// Configuration belongs to trusted operator environment variables. There
// is no tool to set the server, supply authentication or widen this scope.
export function profile(env) {
  const raw = env.STILLCUT_MCP_ORIGIN ?? ''
  const invalid = 'Set STILLCUT_MCP_ORIGIN to an HTTPS origin or an HTTP loopback origin.'
  requireThat(/^https?:\/\/[^/@?#\\\s]+\/?$/.test(raw), invalid)
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new Issue(invalid)
  }
  requireThat(
    url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname),
    invalid,
  )
  const projects = (env.STILLCUT_MCP_PROJECTS ?? '').split(',').map(p => p.trim())
  requireThat(
    projects.length <= 64 && new Set(projects).size === projects.length && projects.every(p => valid(id, p)),
    'Set STILLCUT_MCP_PROJECTS to 1–64 unique, comma-separated cloud project IDs.',
  )
  const key = env.STILLCUT_MCP_KEY ?? ''
  requireThat(/^sc_[A-Za-z0-9_-]{43}$/.test(key), 'Provide a projects-scope API key in STILLCUT_MCP_KEY.')
  const write = env.STILLCUT_MCP_WRITE ?? '0'
  requireThat(write === '0' || write === '1', 'STILLCUT_MCP_WRITE must be 0 or 1.')
  return { origin: url.origin, key, projects, write: write === '1' }
}

const conflict = 'The project revision changed. Inspect the latest project and review a new preview.'
const uncertain =
  'The write could not be confirmed. Inspect the current revision in Stillcut before trying again.'
const bad = 'Stillcut returned an incompatible private project.'
class MissingProject extends Issue {}
const cap = 2000000
async function decode(response) {
  requireThat(
    response.headers.get('content-type')?.split(';')[0] === 'application/json' && response.body,
    bad,
  )
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    requireThat(size <= cap, bad)
    chunks.push(chunk)
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
}

// Only two fixed API methods on one project route. In particular we never
// fetch the library index, original media, thumbnail route or a redirect.
async function request(config, projectId, signal, patch) {
  requireThat(config.projects.includes(projectId), 'Choose a project from stillcut_list_projects.')
  requireThat(!patch || config.write, 'This operator profile is read-only.')
  let response
  try {
    response = await fetch(config.origin + '/api/projects/' + projectId, {
      method: patch ? 'PATCH' : 'GET',
      headers: {
        authorization: 'Bearer ' + config.key,
        'x-stillcut': '1',
        ...(patch && { 'content-type': 'application/json' }),
      },
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      ...(patch && { body: JSON.stringify(patch) }),
    })
  } catch {
    throw new Issue(patch ? uncertain : 'Cannot reach the configured Stillcut server directly.')
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {})
    if (response.status === 401 || response.status === 403)
      throw new Issue('Check the Stillcut projects key, scope and expiration.')
    if (response.status === 404)
      throw new MissingProject('This cloud project is unavailable to the configured library.')
    if (response.status === 409) throw new Issue(conflict)
    if (response.status === 429) throw new Issue('Too many requests. Wait before trying again.')
    if (response.status === 400 || response.status === 413)
      throw new Issue('Stillcut rejected this project edit. Check the document and its size.')
    if (response.status === 507) throw new Issue('There is not enough space on the Stillcut server.')
    throw new Issue(patch ? uncertain : 'Could not load this cloud project.')
  }
  try {
    const media = await decode(response)
    requireThat(
      object(media) &&
        media.id === projectId &&
        valid(revision, media.revision) &&
        typeof media.video === 'boolean' &&
        valid(time, media.duration) &&
        [media.width, media.height].every(n => Number.isSafeInteger(n) && n > 0),
      bad,
    )
    if (patch) requireThat(media.revision === patch.revision + 1, uncertain)
    return media
  } catch {
    throw new Issue(patch ? uncertain : bad)
  }
}

const guard = { projectId: id, expectedRevision: revision }
const approval = {
  type: 'boolean',
  enum: [true],
  description: 'Only after the user approves this exact change.',
}
const token = text(36, '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$')
function tool(name, description, inputSchema, writes = false) {
  return {
    name: 'stillcut_' + name,
    description,
    inputSchema,
    annotations: {
      readOnlyHint: !writes,
      destructiveHint: writes,
      idempotentHint: !writes,
      openWorldHint: true,
    },
  }
}
const discovery = [
  tool(
    'list_projects',
    'List only cloud project IDs allowed by this operator profile, four at a time. No titles or media.',
    shape({}, { offset: integer(0, 63) }),
  ),
  tool(
    'inspect_project',
    'Inspect dimensions, revision, crop, counts and timings. No private text or media. Pages hold 24 items per track. Clip numbers start at one.',
    shape({ projectId: id }, { offset: integer(0, 4095) }),
  ),
  tool(
    'preview_edit',
    'Preview ordered edits without writing. Times use the current edited timeline in seconds. Crop, solid redact and zoom use 0–1 fractions of the uncropped source. Crop can only narrow. Mute applies to all clips unless clip is given. Trim keeps only the requested range, retiming effects. Present changes and counts to the user before requesting approval.',
    shape({ ...guard, edits }),
  ),
]
const writes = [
  tool(
    'apply_edit',
    'Commit a reviewed preview to this cloud revision only. Get explicit user approval first. Replaces editable settings and clears the stale thumbnail. Never changes the original or publishes.',
    shape({ ...guard, previewToken: token, confirm: approval }),
    true,
  ),
  tool(
    'undo_edit',
    'Restore the exact prior settings of a just-applied edit, including prior masks and thumbnail. Can reveal covered content. Require separate user approval and the unchanged new revision.',
    shape({ ...guard, undoToken: token, confirm: approval }),
    true,
  ),
]

// Handles are explicit, bounded and short lived. No cached project or
// receipt survives an MCP process exit. Never use a handle as authorization.
function handles(max, seconds) {
  const items = new Map()
  function remove(key) {
    clearTimeout(items.get(key)?.timer)
    items.delete(key)
  }
  return {
    add(media, data) {
      if (items.size === max) remove(items.keys().next().value)
      const key = randomUUID()
      const timer = setTimeout(() => remove(key), seconds * 1000).unref()
      items.set(key, { projectId: media.id, revision: media.revision, timer, data })
      return key
    },
    take(key, args) {
      const saved = items.get(key)
      requireThat(
        saved && saved.projectId === args.projectId && saved.revision === args.expectedRevision,
        'The receipt expired, was already used, or belongs to another project or revision.',
      )
      remove(key)
      return saved.data
    },
  }
}

export function createTools(config) {
  const tools = config.write ? [...discovery, ...writes] : discovery
  const previews = handles(16, 300),
    undo = handles(4, 600)
  const calls = []
  async function run(tool, args, signal) {
    const now = performance.now()
    while (calls.length && calls[0] <= now - 60000) calls.shift()
    requireThat(calls.length < 60, 'Too many calls. Wait a minute before trying again.')
    calls.push(now)
    requireThat(
      valid(tool.inputSchema, args),
      'Check argument names, ranges and required fields against this tool’s input schema.',
    )
    if (tool.name === 'stillcut_list_projects') {
      const offset = args.offset ?? 0
      const projects = []
      for (const projectId of config.projects.slice(offset, offset + 4)) {
        try {
          const { revision, video, width, height } = await request(config, projectId, signal)
          projects.push({ projectId, revision, media: video ? 'video' : 'image', width, height })
        } catch (error) {
          if (!(error instanceof MissingProject)) throw error
          projects.push({ projectId, unavailable: true })
        }
      }
      return {
        writeEnabled: config.write,
        projects,
        nextOffset: offset + 4 < config.projects.length ? offset + 4 : null,
      }
    }

    // Both the fresh read and the atomic server PATCH must agree. Neither
    // stale clients nor a simultaneous Studio save can be overwritten.
    const media = await request(config, args.projectId, signal)
    if (args.expectedRevision !== undefined) requireThat(media.revision === args.expectedRevision, conflict)
    checkSnapshot(media.snapshot, media)
    if (tool.name === 'stillcut_inspect_project') return inspect(media, args.offset)
    if (tool.name === 'stillcut_preview_edit') {
      const snapshot = prepare(media, args.edits)
      const { revision: _, ...after } = summary({ ...media, snapshot })
      return {
        applied: false,
        before: summary(media),
        edits: args.edits,
        after,
        writeEnabled: config.write,
        clearsThumbnail: !!media.snapshot.thumb,
        ...(config.write && { previewToken: previews.add(media, args.edits), expiresInSeconds: 300 }),
      }
    }
    const restore = tool.name === 'stillcut_undo_edit'
    const snapshot = restore
      ? undo.take(args.undoToken, args)
      : prepare(media, previews.take(args.previewToken, args))
    const result = await request(config, args.projectId, signal, { revision: media.revision, snapshot })
    try {
      checkSnapshot(result.snapshot, result)
    } catch {
      throw new Issue(uncertain)
    }
    return {
      applied: true,
      restored: restore,
      ...summary(result),
      ...(!restore && { undoToken: undo.add(result, media.snapshot), expiresInSeconds: 600 }),
    }
  }
  return { tools, run }
}
