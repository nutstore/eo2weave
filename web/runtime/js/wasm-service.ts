import type { BinaryFunction, ExecutionLimits } from '@creatorweave/quickjs-runtime'
import { instantiateWasm, type WasiHost } from './wasm-wasi'

/** Native validation happens first. Read just the table and memory limits,
 * which WebAssembly.Module.exports does not expose. Require bounded wasm32
 * resources before instantiating (including any start function). */
function declaredBytes(bytes: Uint8Array) {
  let pos = 8
  function uint() {
    let value = 0
    for (let shift = 0; shift <= 28 && pos < bytes.length; shift += 7) {
      const byte = bytes[pos++]
      value += (byte & 127) * 2 ** shift
      if ((byte & 128) === 0) return value
    }
    throw new Error('Invalid WASM section')
  }
  let budget = 0
  while (pos < bytes.length) {
    const section = bytes[pos++]
    const length = uint()
    const end = pos + length
    if (section === 4 || section === 5) {
      const count = uint()
      for (let i = 0; i < count; i++) {
        if (section === 4 && bytes[pos++] !== 0x70)
          throw new Error('Expected a WASM function table')
        if (uint() !== 1) throw new Error('WASM tables and memory must declare a wasm32 maximum')
        uint() // initial size
        budget += uint() * (section === 5 ? 65536 : 8)
      }
    }
    pos = end
  }
  return budget
}

/** All instances share the execution's memory and output budgets. */
export function createWasmService(limits: ExecutionLimits, host: WasiHost = {}): BinaryFunction {
  const instances: WebAssembly.Instance[] = []
  let available = limits.memoryBytes
  let outputBytes = 0
  let writes = 0
  const { write } = host
  const wasi: WasiHost = {
    replay: host.replay,
    write:
      write &&
      ((stream, bytes) => {
        outputBytes += bytes.byteLength
        if (outputBytes > limits.maxTransferBytes || ++writes > limits.maxHostCalls)
          throw new Error('WASI output limit exceeded')
        // Copy just the selected range before posting from WASM linear memory.
        write(stream, bytes.slice())
      }),
  }
  return async ([operation, id, name, ...args], bytes) => {
    if (operation === 'instantiate') {
      if (!bytes) throw new TypeError('Expected WASM bytes')
      const module = new WebAssembly.Module(bytes)
      const cost = declaredBytes(bytes) + bytes.byteLength
      if (cost > available) throw new Error('WASM memory limit exceeded')
      const instance = instantiateWasm(module, wasi)
      available -= cost
      const exports = WebAssembly.Module.exports(module)
        .filter((entry) => entry.kind === 'function' || entry.kind === 'memory')
        .map(({ name, kind }) => ({ name, kind }))
      return { id: instances.push(instance) - 1, exports }
    }
    if (typeof id !== 'number' || !Number.isInteger(id) || typeof name !== 'string')
      throw new TypeError('Invalid WASM export')
    const target = instances[id]?.exports[name]
    if (operation === 'call' && typeof target === 'function') {
      if (args.some((value) => typeof value !== 'number'))
        throw new TypeError('Expected numeric WASM arguments')
      const result = target(...args)
      if (result === undefined) return null
      if (typeof result !== 'number' || !Number.isFinite(result))
        throw new TypeError('Expected a numeric WASM result')
      return result
    }
    if (!(target instanceof WebAssembly.Memory)) throw new Error('Unknown WASM export')
    const [offset, length] = args
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)
      throw new RangeError('Invalid WASM offset')
    if (operation === 'write' && bytes) {
      new Uint8Array(target.buffer).set(bytes, offset)
      return null
    }
    if (
      operation === 'read' &&
      typeof length === 'number' &&
      Number.isSafeInteger(length) &&
      length >= 0 &&
      length <= limits.maxTransferBytes
    )
      return new Uint8Array(target.buffer, offset, length).slice()
    throw new RangeError('Invalid WASM memory operation')
  }
}
