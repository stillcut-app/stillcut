// Build complete, individually addressable documents. The Rust host fills in
// its canonical origin at startup. No development server runs in production.
import { readFile, mkdir, writeFile, unlink } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
const root = fileURLToPath(new URL('.', import.meta.url))
const dist = root + 'dist/'
const esc = value =>
  value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const manifest = JSON.parse(await readFile(dist + '.vite/manifest.json', 'utf8'))
const base = await readFile(dist + 'index.html', 'utf8')
if (!base.includes('<!--stillcut-head-->') || !base.includes('<div id="root"></div>'))
  throw Error('Missing document slots')
const server = await createServer({
  root,
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  appType: 'custom',
  logLevel: 'error',
})
try {
  const { renderPages } = await server.ssrLoadModule('/src/site/ssr.tsx')
  const pages = await renderPages()
  await mkdir(dist + 'pages', { recursive: true })
  for (const [path, page] of Object.entries(pages)) {
    const guide = path.startsWith('/docs') || ['/security', '/changelog'].includes(path)
    const pageModule = guide
      ? 'Guide'
      : path === '/help'
        ? 'Help'
        : path === '/report'
          ? 'Report'
          : ['/terms', '/aup', '/privacy'].includes(path)
            ? 'Policy'
            : 'Site'
    const deps = new Set(),
      styles = new Set()
    const visit = file => {
      const chunk = manifest[file]
      if (!chunk || deps.has(file)) return
      deps.add(file)
      for (const dep of chunk.imports || []) visit(dep)
      for (const css of chunk.css || []) if (!base.includes('/' + css)) styles.add(css)
    }
    for (const [file, { name }] of Object.entries(manifest)) {
      if (name === 'Site' || name === pageModule) visit(file)
    }
    if (!styles.size) throw Error('No site styles in the Vite manifest')
    const title = esc(page.title),
      description = esc(page.description),
      origin = 'https://stillcut.invalid'
    const seo = `<title>${title}</title>
   <meta name="description" content="${description}">
   <link rel="canonical" href="${origin}${path}">
   <meta property="og:url" content="${origin}${path}">
   <meta property="og:title" content="${title}">
   <meta property="og:description" content="${description}">
   <meta property="og:site_name" content="Stillcut">
   <meta property="og:type" content="website">
   <meta property="og:image" content="${origin}/social.png">
   <meta property="og:image:alt" content="Stillcut editor with timeline, text, zooms and clips">
   <meta property="og:image:type" content="image/png">
   <meta property="og:image:width" content="1200">
   <meta property="og:image:height" content="630">
   <meta name="twitter:image" content="${origin}/social.png">
   <meta name="twitter:card" content="summary_large_image">
   ${path === '/report' ? '<meta name="robots" content="noindex">' : ''}`
    // Start fetching this page's interaction code alongside its styles. The
    // recorder, media codecs and other routes stay lazy.
    const scripts = [...deps]
      .map(id => manifest[id].file)
      .filter(file => file.endsWith('.js') && !base.includes('/' + file))
    const lines = [
      ...[...styles].map(css => `<link rel="stylesheet" href="/${css}">`),
      ...scripts.map(file => `<link rel="modulepreload" crossorigin href="/${file}">`),
    ].join('\n')
    const file = path === '/' ? 'home' : path.slice(1).replaceAll('/', '-')
    const output = base
      .replace('<!--stillcut-head-->', seo)
      .replace('</head>', lines + '\n</head>')
      .replace('<div id="root"></div>', () => `<div id="root">${page.html}</div>`)
      .replace(/<noscript>[\s\S]*?<\/noscript>/, '')
    await writeFile(dist + 'pages/' + file + '.html', output)
  }
  await unlink(dist + '.vite/manifest.json')
  console.log('Built', Object.keys(pages).length, 'public pages.')
} finally {
  await server.close()
}
