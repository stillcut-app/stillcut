// A loopback-only S3 wire fixture. This checks the client and storage contract,
// without retaining any API credentials or communicating with a cloud account.
import { createServer } from 'node:http'
import { once } from 'node:events'
export async function bucket() {
  const keys = new Map(),
    seen = [],
    unexpected = []
  let fail = false
  const mock = createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    const key = u.pathname,
      method = req.method
    const signed = u.searchParams.get('X-Amz-SignedHeaders') || ''
    const respond = (code, body) => {
      res.statusCode = code
      res.end(body)
    }
    if (req.headers.origin) {
      res.setHeader('Access-Control-Allow-Origin', req.headers.origin)
      res.setHeader('Access-Control-Allow-Methods', 'PUT,GET,HEAD,OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    }
    if (method === 'OPTIONS') return respond(204)
    if (
      !u.searchParams.get('X-Amz-Signature') ||
      !key.startsWith('/captures/stillcut/v1/') ||
      req.headers.cookie ||
      req.headers.authorization ||
      req.headers['x-stillcut-device']
    ) {
      unexpected.push(method + ' ' + key)
      return respond(403)
    }
    seen.push([method, key, signed])
    if (fail) return respond(503)
    if (method === 'PUT') {
      if (
        !signed.includes('content-length') ||
        !signed.includes('content-type') ||
        req.headers['content-type'] !== 'application/octet-stream'
      )
        return respond(400)
      const chunks = []
      for await (const data of req) chunks.push(data)
      keys.set(key, Buffer.concat(chunks))
      return respond(200)
    }
    if (method === 'DELETE') {
      keys.delete(key)
      return respond(204)
    }
    let bytes = keys.get(key)
    if (!bytes) return respond(404)
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '')
    if (range) {
      const start = +range[1],
        end = range[2] ? Math.min(+range[2], bytes.length - 1) : bytes.length - 1
      if (start >= bytes.length) {
        res.setHeader('Content-Range', 'bytes */' + bytes.length)
        return respond(416)
      }
      res.setHeader('Content-Range', `bytes ${start}-${end}/${bytes.length}`)
      bytes = bytes.subarray(start, end + 1)
    }
    res.setHeader('Content-Length', bytes.length)
    res.setHeader('Accept-Ranges', 'bytes')
    respond(range ? 206 : 200, method === 'HEAD' ? undefined : bytes)
  })
  mock.listen(0, '127.0.0.1')
  await once(mock, 'listening')
  const endpoint = 'http://127.0.0.1:' + mock.address().port
  return {
    keys,
    unexpected,
    seen,
    endpoint,
    offline: value => {
      fail = value
    },
    config: {
      STILLCUT_S3_BUCKET: 'captures',
      STILLCUT_S3_ENDPOINT: endpoint,
      STILLCUT_S3_ACCESS_KEY_ID: 'fixture-access',
      STILLCUT_S3_SECRET_ACCESS_KEY: 'fixture-placeholder',
      STILLCUT_S3_REGION: 'auto',
    },
    close() {
      mock.closeAllConnections()
      mock.close()
    },
  }
}
