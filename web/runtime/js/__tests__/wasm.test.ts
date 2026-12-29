import { describe, expect, it } from 'vitest'
import { prepareJavaScript } from '@creatorweave/js-stdlib'
import { loadQuickJs, loadStandardLibrary } from '@creatorweave/js-stdlib/testing'
import { DEFAULT_LIMITS, executeQuickJs } from '@creatorweave/quickjs-runtime'
import { createWasmService } from '../wasm-service'
import { instantiateWasm } from '../wasm-wasi'

// (module (memory (export "memory") 1 2)
//   (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add))
const fixture =
  '0061736d0100000001070160027f7f017f03020100050401010102071002036164640000066d656d6f727902000a09010700200020016a0b'

// Re-export one WASI function as "run" alongside a bounded memory. All
// section sizes and indices in this small fixture fit in one LEB128 byte.
const i32 = 0x7f
const i64 = 0x7e
function wasiModule(name: string, params: number[], results = [i32]) {
  const section = (id: number, data: number[]) => [id, data.length, ...data]
  const label = (s: string) => [s.length, ...new TextEncoder().encode(s)]
  return Uint8Array.from([
    ...Buffer.from('0061736d01000000', 'hex'),
    ...section(1, [1, 0x60, params.length, ...params, results.length, ...results]),
    ...section(2, [1, ...label('wasi_snapshot_preview1'), ...label(name), 0, 0]),
    ...section(5, [1, 1, 2, 3]),
    ...section(7, [2, ...label('run'), 0, 0, ...label('memory'), 2, 0]),
  ])
}

async function runGuest(mode: 'module' | 'module-body', source: string, code: string) {
  const signal = new AbortController().signal
  const events: unknown[] = []
  const program = await prepareJavaScript(
    await loadStandardLibrary(),
    {
      filename: '/skills/user/demo/scripts/main.mjs',
      mode,
      limits: DEFAULT_LIMITS,
      setup: '',
      code,
    },
    {
      globals: { source },
      functions: {},
      binaryFunctions: { jsWasm: createWasmService(DEFAULT_LIMITS) },
      onEvent: (event) => events.push(event),
    },
    { cwd: '/workspace' },
    signal
  )
  const result = await executeQuickJs(
    await loadQuickJs(),
    program.request,
    program.bindings,
    signal
  )
  return { result, events }
}

describe('WASM in the JavaScript sandbox', () => {
  it('passes numeric exports and binary memory slices between isolated runtimes', async () => {
    const { result } = await runGuest(
      'module-body',
      fixture,
      `
      const { instance } = await WebAssembly.instantiate(Buffer.from(source, 'hex'))
      const { add, memory } = instance.exports
      await memory.write(32, new TextEncoder().encode('草稿'))
      const text = new TextDecoder().decode(await memory.read(32, 6))
      return [text, await add(20,22)]
    `
    )
    expect(result).toEqual({ ok: true, value: ['草稿', 42] })
  })

  it('checks declared WASM resource limits before allocating memory', async () => {
    const invoke = createWasmService({ ...DEFAULT_LIMITS, memoryBytes: 65536 })
    await expect(
      invoke(['instantiate'], Buffer.from(fixture, 'hex'), new AbortController().signal)
    ).rejects.toThrow('WASM memory limit exceeded')
  })

  it('rejects unknown imports, WASI filesystem calls and unbounded memory', async () => {
    const invoke = createWasmService(DEFAULT_LIMITS)
    const instantiate = (hex: string) =>
      invoke(['instantiate'], Buffer.from(hex, 'hex'), new AbortController().signal)
    // (module (import "env" "foo" (func)))
    await expect(
      instantiate('0061736d01000000010401600000020b0103656e7603666f6f0000')
    ).rejects.toThrow('Unsupported WASM import: env.foo')
    await expect(
      invoke(['instantiate'], wasiModule('path_open', []), new AbortController().signal)
    ).rejects.toThrow('Unsupported WASM import: wasi_snapshot_preview1.path_open')
    // (module (memory 1))
    await expect(instantiate('0061736d010000000503010001')).rejects.toThrow(
      'must declare a wasm32 maximum'
    )
  })

  it('provides WASI clocks, random bytes and an empty environment in module memory', () => {
    const load = (name: string, params: number[]) => {
      const module = new WebAssembly.Module(wasiModule(name, params))
      const { run, memory } = instantiateWasm(module, {}).exports
      return {
        run: run as (...args: (number | bigint)[]) => number,
        memory: memory as WebAssembly.Memory,
      }
    }
    const clock = load('clock_time_get', [i32, i64, i32])
    const time = new DataView(clock.memory.buffer)
    const before = Date.now()
    expect(clock.run(0, 1n, 0)).toBe(0)
    expect(Number(time.getBigUint64(0, true) / 1_000_000n)).toBeGreaterThanOrEqual(before)
    expect(clock.run(1, 1n, 0)).toBe(0)
    expect(time.getBigUint64(0, true)).toBeLessThan(BigInt(before) * 1_000_000n)

    const random = load('random_get', [i32, i32])
    random.memory.grow(1)
    expect(random.run(65536, 65536 + 32)).toBe(0)
    expect(new Uint8Array(random.memory.buffer, 131072, 32).some(Boolean)).toBe(true)

    const env = load('environ_sizes_get', [i32, i32])
    const counts = new Uint32Array(env.memory.buffer, 0, 2).fill(42)
    expect(env.run(0, 4)).toBe(0)
    expect(Array.from(counts)).toEqual([0, 0])
  })

  it.each(['clock_time_get', 'random_get'])('blocks WASI %s in replayable runs', async (name) => {
    const invoke = createWasmService(DEFAULT_LIMITS, { replay: true })
    await expect(
      invoke(['instantiate'], wasiModule(name, [i32, i32]), new AbortController().signal)
    ).rejects.toThrow('disabled in replayable scripts')
  })

  it('routes bounded WASI writes to stdout and stderr', async () => {
    const output: [string, string][] = []
    const invoke = createWasmService(
      { ...DEFAULT_LIMITS, maxTransferBytes: 6 },
      { write: (stream, bytes) => output.push([stream, new TextDecoder().decode(bytes)]) }
    )
    const signal = new AbortController().signal
    await invoke(['instantiate'], wasiModule('fd_write', [i32, i32, i32, i32]), signal)
    const bytes = new Uint8Array([8, 0, 0, 0, 3, 0, 0, 0, 97, 98, 99])
    await invoke(['write', 0, 'memory', 0], bytes, signal)
    const write = (fd: number) => invoke(['call', 0, 'run', fd, 0, 1, 12], undefined, signal)
    expect(await write(1)).toBe(0)
    expect(await write(2)).toBe(0)
    expect(await write(3)).toBe(8)
    expect(output).toEqual([
      ['stdout', 'abc'],
      ['stderr', 'abc'],
    ])
    await expect(write(1)).rejects.toThrow('WASI output limit exceeded')
  })

  it('propagates proc_exit through the JS process API and stops the entry script', async () => {
    const source = Buffer.from(wasiModule('proc_exit', [i32], [])).toString('hex')
    const { result, events } = await runGuest(
      'module',
      source,
      `
      const { instance } = await WebAssembly.instantiate(Buffer.from(source, 'hex'))
      await instance.exports.run(17)
      console.log('unreachable')
    `
    )
    expect(result).toMatchObject({ ok: false, error: { code: 'JS_PROCESS_EXIT' } })
    expect(events).toEqual([{ exitCode: 17 }])
  })
})
