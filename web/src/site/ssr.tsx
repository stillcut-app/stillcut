import { prerender } from 'react-dom/static'
import { App } from '../app'
import { pages, pageTitle } from './catalog'
export async function renderPages() {
  const html: Record<string, { html: string; title: string; description: string }> = {}
  for (const [path, [, description]] of Object.entries(pages)) {
    const errors: unknown[] = []
    // Keep each document in a single HTML chunk. A streamed Suspense
    // boundary would require inline scripts disallowed by the server CSP.
    const { prelude } = await prerender(<App route={path} />, {
      progressiveChunkSize: 1048576,
      onError(err) {
        errors.push(err)
      },
    })
    const body = await new Response(prelude).text()
    if (errors.length) throw errors[0]
    if (!body.includes('<h1') || body.includes('<script'))
      throw new Error(
        'Incomplete page ' + path + ' ' + (body.match(/<script.{0,90}/)?.[0] || body.slice(0, 200)),
      )
    html[path] = { title: pageTitle(path), description, html: body }
  }
  return html
}
