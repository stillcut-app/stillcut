// Bundle the production engine into the isolated, synthetic Tauri smoke page.
// Run with STILLCUT_RENDER_FIXTURE set to a path in a temporary directory.
import { rolldown } from 'rolldown'
import { fileURLToPath } from 'node:url'

const file = process.env.STILLCUT_RENDER_FIXTURE
if (!file) throw new Error('Provide a temporary .js path in STILLCUT_RENDER_FIXTURE.')
const bundle = await rolldown({
  input: fileURLToPath(new URL('./engine-native.ts', import.meta.url)),
  platform: 'browser',
  // The actual app uses Vite's local hashed URLs. The native smoke page
  // needs a single self-contained module, including the backup WebP writer.
  moduleTypes: { '.wasm': 'dataurl' },
  external: ['node:module'],
})
try {
  await bundle.write({ file, format: 'es', codeSplitting: false, minify: true })
} finally {
  await bundle.close()
}
