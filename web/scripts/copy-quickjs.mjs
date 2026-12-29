import { createRequire } from 'node:module'
import { mkdir, copyFile, writeFile } from 'node:fs/promises'
import { buildStandardLibrary } from '@creatorweave/js-stdlib/build'
const require = createRequire(import.meta.url)
const runtimeRequire = createRequire(require.resolve('@creatorweave/quickjs-runtime/package.json'))
const target = new URL('../public/assets/quickjs/', import.meta.url)
await mkdir(target, { recursive: true })
await copyFile(runtimeRequire.resolve('quickjs-wasi/quickjs.wasm'), new URL('quickjs.wasm', target))
for (const name of ['encoding', 'url', 'headers']) {
  await copyFile(runtimeRequire.resolve(`quickjs-wasi/${name}.so`), new URL(`${name}.wasm`, target))
}
await writeFile(new URL('stdlib.js', target), await buildStandardLibrary())
