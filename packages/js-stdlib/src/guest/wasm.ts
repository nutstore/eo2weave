// The browser owns the instance in a disposable worker. Export calls and
// memory copies are asynchronous so the host can interrupt a stuck module.
declare function jsWasm<T>(args: unknown[], data?: BufferSource): Promise<T>

type Descriptor = { name: string; kind: 'function' | 'memory' }
type ModuleInfo = { id: number; exports: Descriptor[] }

export async function instantiate(bytes: BufferSource, imports = {}) {
  if (Object.keys(imports).length) throw new Error('WASM imports are unavailable')
  const info = await jsWasm<ModuleInfo>(['instantiate'], bytes)
  const exports = Object.create(null)
  for (const { name, kind } of info.exports) {
    exports[name] =
      kind === 'function'
        ? (...args: number[]) => jsWasm(['call', info.id, name, ...args])
        : {
            read: (offset: number, length: number) =>
              jsWasm(['read', info.id, name, offset, length]),
            write: (offset: number, data: BufferSource) =>
              jsWasm(['write', info.id, name, offset], data),
          }
  }
  return { instance: { exports: Object.freeze(exports) } }
}
