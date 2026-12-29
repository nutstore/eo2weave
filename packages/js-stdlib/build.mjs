import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { build } from 'esbuild'

// Only this entry runs inside QuickJS. The host adapters stay outside the bundle.
export async function buildStandardLibrary() {
  const result = await build({
    entryPoints: [join(dirname(fileURLToPath(import.meta.url)), 'src/guest/index.ts')],
    platform: 'browser',
    target: 'es2022',
    format: 'iife',
    bundle: true,
    minify: true,
    write: false,
  })
  return result.outputFiles[0].text
}
