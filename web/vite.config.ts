import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
const proxy = {
  target: 'http://127.0.0.1:4123',
  changeOrigin: true,
  configure(s: any) {
    s.on('proxyReq', (p: any) => {
      if (p.getHeader('origin')) p.setHeader('origin', 'http://127.0.0.1:4123')
    })
  },
}
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  plugins: [
    tailwindcss(),
    react(),
    {
      name: 'stillcut-offline',
      apply: 'build',
      writeBundle(options, bundle) {
        const path = resolve(options.dir!, 'sw.js')
        const assets = Object.keys(bundle)
          .filter(f => f.startsWith('assets/') && !f.endsWith('.map'))
          .sort()
          .map(f => '/' + f)
        const worker = readFileSync(path, 'utf8').replace('/*asset-manifest*/[]', JSON.stringify(assets))
        const digest = createHash('sha256').update(worker)
        // Public assets bypass Vite's file-name hashing. Refresh the installed
        // shell when one of the packaged wallpapers or icons changes too.
        for (const file of readdirSync(options.dir!).sort()) {
          if (/\.(?:html|svg|webp|webmanifest|png)$/.test(file))
            digest.update(file).update(readFileSync(resolve(options.dir!, file)))
        }
        const walls = resolve(options.dir!, 'wallpapers')
        for (const file of readdirSync(walls).sort())
          if (/\.(?:png|jpg)$/.test(file)) digest.update(file).update(readFileSync(resolve(walls, file)))
        const logos = resolve(options.dir!, 'browsers')
        for (const file of readdirSync(logos).sort())
          if (/\.(?:png|json)$/.test(file)) digest.update(file).update(readFileSync(resolve(logos, file)))
        const starters = resolve(options.dir!, 'starters')
        for (const file of readdirSync(starters).sort())
          if (file.endsWith('.webp')) digest.update(file).update(readFileSync(resolve(starters, file)))
        const version = digest.digest('hex').slice(0, 12)
        writeFileSync(path, worker.replace('__SHELL_ID__', version))
      },
    },
  ],
  server: {
    port: 5135,
    host: '127.0.0.1',
    strictPort: true,
    proxy: { '/api': proxy, '/m/': proxy, '/downloads/': proxy, '/s/': proxy, '/local-wallpapers/': proxy, '/browsers/':proxy },
    fs: {
      deny: ['.env', '.env.*', '*.{crt,pem,key}', '**/.git/**', '**/.data/**', '**/release/**'],
    },
  },
  build: { manifest: true, target: ['es2022', 'safari16.4'], sourcemap: false, assetsInlineLimit: 1400 },
})
