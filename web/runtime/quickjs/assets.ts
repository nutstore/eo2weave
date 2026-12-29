import type { StandardLibrary } from '@creatorweave/js-stdlib'

async function asset(name: string) {
  const response = await fetch(`/assets/quickjs/${name}`)
  if (!response.ok) throw new Error(`QuickJS asset ${name} unavailable: ${response.status}`)
  return response
}

async function compile(name: string) {
  return WebAssembly.compile(await (await asset(name + '.wasm')).arrayBuffer())
}

let modulePromise: Promise<WebAssembly.Module> | undefined
export function loadQuickJs() {
  modulePromise ??= compile('quickjs').catch((error) => {
    modulePromise = undefined
    throw error
  })
  return modulePromise
}

let libraryPromise: Promise<StandardLibrary> | undefined
export function loadStandardLibrary() {
  libraryPromise ??= Promise.all([
    asset('stdlib.js').then((response) => response.text()),
    Promise.all(
      ['encoding', 'url', 'headers'].map(async (name) => ({ name, wasm: await compile(name) }))
    ),
  ])
    .then(([setup, extensions]) => ({ setup, extensions }))
    .catch((error) => {
      libraryPromise = undefined
      throw error
    })
  return libraryPromise
}
