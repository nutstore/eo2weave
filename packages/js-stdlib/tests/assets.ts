import { buildStandardLibrary } from '../build.mjs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const runtimeRequire = createRequire(require.resolve('@creatorweave/quickjs-runtime/package.json'))
async function compile(file: string) {
  return WebAssembly.compile(await readFile(runtimeRequire.resolve('quickjs-wasi/' + file)))
}

let library: ReturnType<typeof buildLibrary> | undefined
async function buildLibrary() {
  return {
    setup: await buildStandardLibrary(),
    extensions: await Promise.all(
      ['encoding', 'url', 'headers'].map(async (name) => ({
        name,
        wasm: await compile(name + '.so'),
      }))
    ),
  }
}

export function loadStandardLibrary() {
  return (library ??= buildLibrary())
}

export function loadQuickJs() {
  return compile('quickjs.wasm')
}
