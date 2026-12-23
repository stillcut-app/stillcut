// Offline checks for drift between the packaged contract and the Rust router.
// No server, credentials, generated web files or remote references are needed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const spec = JSON.parse(source('web/public/openapi.json'))
const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, op]) => ({ path, method, op })),
)

function resolve(value) {
  if (!value.$ref) return value
  assert.match(value.$ref, /^#\/components\/[\w-]+\/[\w-]+$/)
  const [, , section, name] = value.$ref.split('/')
  const component = spec.components[section]?.[name]
  assert.ok(component, 'Unresolved ' + value.$ref)
  return component
}

test('OpenAPI references and required properties resolve locally', () => {
  assert.match(spec.openapi, /^3\.1\./)
  function visit(value) {
    if (!value || typeof value !== 'object') return
    resolve(value)
    if (Array.isArray(value.required)) {
      for (const name of value.required) assert.ok(value.properties?.[name], 'Missing property ' + name)
    }
    if (value.pattern) new RegExp(value.pattern, 'u')
    Object.values(value).forEach(visit)
  }
  visit(spec)
})

test('Documented methods cover the explicit Rust API, link and download routes', () => {
  const rust = source('server/src/main.rs')
  const routes = new Set()
  // Match literal Axum .route("…", get(…).post(…)) declarations across lines.
  // The same path may be registered on two routers with different methods.
  for (const [, path, handlers] of rust.matchAll(/\.route\(\s*"([^"]+)"\s*,\s*([\s\S]*?\))\s*,?\s*\)/g)) {
    if (!/^\/(?:api\/|healthz$|s\/|m\/|downloads\/)/.test(path)) continue
    for (const [, method] of handlers.matchAll(/\b(get|head|post|patch|put|delete)\s*\(/g)) {
      routes.add(method + ' ' + path)
    }
  }
  const described = new Set()
  for (const { path, method } of operations) {
    // Axum automatically handles HEAD for GET routes.
    if (method === 'head' && routes.has('get ' + path) && !routes.has('head ' + path)) continue
    described.add(method + ' ' + path)
  }
  assert.deepEqual(described, routes)
})

test('Operations have distinct IDs, declared inputs, matching path parameters and response codes', () => {
  const ids = new Set()
  const tags = new Set(spec.tags.map(tag => tag.name))
  for (const { path, method, op } of operations) {
    assert.ok(op.operationId && !ids.has(op.operationId), method + ' ' + path)
    ids.add(op.operationId)
    for (const tag of op.tags) assert.ok(tags.has(tag), tag)
    for (const option of op.security ?? []) {
      for (const key of Object.keys(option)) assert.ok(spec.components.securitySchemes[key], key)
    }
    const params = (op.parameters ?? []).map(resolve)
    assert.equal(new Set(params.map(p => p.in + ':' + p.name)).size, params.length, path)
    const segments = [...path.matchAll(/\{([^}]+)\}/g)].map(([, name]) => name)
    const inputs = params.filter(p => p.in === 'path')
    assert.ok(
      inputs.every(p => p.required),
      path,
    )
    assert.deepEqual(inputs.map(p => p.name).sort(), segments.sort(), path)
    assert.ok(
      Object.keys(op.responses).some(status => /^2\d\d$/.test(status)),
      path,
    )
    if (method === 'head') {
      assert.ok(
        Object.values(op.responses).every(response => !resolve(response).content),
        path,
      )
    } else if (method !== 'get') {
      assert.ok(
        params.some(
          p => p.in === 'header' && p.name === 'x-stillcut' && p.required && p.schema.const === '1',
        ),
        path,
      )
      assert.ok(op.responses[403] && op.responses[429], path)
    }
  }
})

test('Server processing is session-only and discoverable before sending data', () => {
  const config = spec.paths['/api/config'].get.responses[200].content['application/json']
  const schema = resolve(config.schema)
  assert.deepEqual(Object.keys(config.example).sort(), [...schema.required].sort())
  const features = resolve(schema.properties.features)
  for (const name of ['plan', 'transcript']) {
    assert.ok(features.required.includes(name))
    assert.ok(features.properties[name].enum.includes(config.example.features[name]))
  }
  const transcribe = spec.paths['/api/projects/{id}/transcript'].post
  const plan = spec.paths['/api/assist/plan'].post
  for (const op of [transcribe, plan]) {
    assert.deepEqual(op.security, [{ session: [] }, { loopbackSession: [] }])
    assert.ok(op.responses[401] && op.responses[503])
    const { schema, example } = op.responses[200].content['application/json']
    assert.ok(example.length >= schema.minItems && example.length <= schema.maxItems)
    const item = resolve(schema.items)
    for (const value of example) assert.deepEqual(Object.keys(value).sort(), [...item.required].sort())
  }
  assert.ok(transcribe.responses[504])
  const request = resolve(plan.requestBody.content['application/json'].schema)
  assert.deepEqual(request.required, ['cues'])
  assert.equal(request.properties.cues.maxItems, 3000)
  assert.equal(request.properties.instruction.maxLength, 900)
})
