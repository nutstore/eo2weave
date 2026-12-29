/** A WASI Preview 1 reactor can use these imports without leaving its Worker.
 * No inherited environment, file descriptors other than output, or network. */
export interface WasiHost {
  replay?: boolean
  write?(stream: 'stdout' | 'stderr', bytes: Uint8Array): void
}

const BADF = 8
const INVAL = 28

export function instantiateWasm(module: WebAssembly.Module, host: WasiHost) {
  const imports = WebAssembly.Module.imports(module)
  if (!imports.length) return new WebAssembly.Instance(module)

  // A memory.grow can replace the backing buffer between any two imports.
  let instance: WebAssembly.Instance | undefined = undefined
  function memory() {
    const value = instance?.exports.memory
    if (!(value instanceof WebAssembly.Memory)) throw new Error('WASI requires exported memory')
    return value.buffer
  }

  const wasi = {
    environ_sizes_get(count: number, size: number) {
      const view = new DataView(memory())
      view.setUint32(count, 0, true)
      view.setUint32(size, 0, true)
      return 0
    },
    environ_get: () => 0,
    clock_time_get(id: number, _precision: bigint, result: number) {
      if (id !== 0 && id !== 1) return INVAL
      const ns =
        id === 0 ? BigInt(Date.now()) * 1_000_000n : BigInt(Math.floor(performance.now() * 1e6))
      new DataView(memory()).setBigUint64(result, ns, true)
      return 0
    },
    random_get(pointer: number, length: number) {
      const data = new Uint8Array(memory(), pointer, length)
      // Web Crypto limits each request to 64 KiB.
      for (let offset = 0; offset < data.length; offset += 65536)
        crypto.getRandomValues(data.subarray(offset, offset + 65536))
      return 0
    },
    fd_write(fd: number, vectors: number, count: number, written: number) {
      if ((fd !== 1 && fd !== 2) || !host.write) return BADF
      if (count < 0) return INVAL
      const view = new DataView(memory())
      let total = 0
      for (let i = 0; i < count; i++) {
        const pointer = view.getUint32(vectors + i * 8, true)
        const size = view.getUint32(vectors + i * 8 + 4, true)
        if (size)
          host.write(fd === 1 ? 'stdout' : 'stderr', new Uint8Array(view.buffer, pointer, size))
        total += size
      }
      view.setUint32(written, total, true)
      return 0
    },
    proc_exit(exitCode: number): never {
      throw Object.assign(new Error('WASI process exited'), { code: 'WASI_EXIT', exitCode })
    },
  }

  for (const { module: namespace, name, kind } of imports) {
    if (namespace !== 'wasi_snapshot_preview1' || kind !== 'function' || !Object.hasOwn(wasi, name))
      throw new Error(`Unsupported WASM import: ${namespace}.${name} (${kind})`)
    if (host.replay && (name === 'random_get' || name === 'clock_time_get'))
      throw new Error(`WASI ${name} is disabled in replayable scripts`)
  }
  instance = new WebAssembly.Instance(module, { wasi_snapshot_preview1: wasi })
  return instance
}
