import { describe, expect, it } from 'vitest'
import { prepareJavaScript } from '@creatorweave/js-stdlib'
import { loadQuickJs, loadStandardLibrary } from '@creatorweave/js-stdlib/testing'
import { DEFAULT_LIMITS, executeQuickJs } from '@creatorweave/quickjs-runtime'
import { createWasmService } from '../wasm-service'

// (module (memory (export "memory") 1 2)
//   (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add))
const fixture =
  '0061736d0100000001070160027f7f017f03020100050401010102071002036164640000066d656d6f727902000a09010700200020016a0b'

describe('WASM in the JavaScript sandbox', () => {
  it('passes numeric exports and binary memory slices between isolated runtimes', async () => {
    const signal = new AbortController().signal
    const program = await prepareJavaScript(
      await loadStandardLibrary(),
      {
        filename: '/workspace/test.mjs',
        mode: 'module-body',
        limits: DEFAULT_LIMITS,
        setup: '',
        code: `
          const { instance } = await WebAssembly.instantiate(Buffer.from(source, 'hex'))
          const { add, memory } = instance.exports
          await memory.write(32, new TextEncoder().encode('草稿'))
          const text = new TextDecoder().decode(await memory.read(32, 6))
          return [text, await add(20,22)]
        `,
      },
      {
        globals: { source: fixture },
        functions: {},
        binaryFunctions: { jsWasm: createWasmService(DEFAULT_LIMITS) },
      },
      { cwd: '/workspace' },
      signal
    )
    expect(
      await executeQuickJs(await loadQuickJs(), program.request, program.bindings, signal)
    ).toEqual({ ok: true, value: ['草稿', 42] })
  })

  it('checks declared WASM resource limits before allocating memory', async () => {
    const invoke = createWasmService({ ...DEFAULT_LIMITS, memoryBytes: 65536 })
    await expect(
      invoke(['instantiate'], Buffer.from(fixture, 'hex'), new AbortController().signal)
    ).rejects.toThrow('WASM memory limit exceeded')
  })

  it('requires self-contained modules with bounded memory', async () => {
    const invoke = createWasmService(DEFAULT_LIMITS)
    const instantiate = (hex: string) =>
      invoke(['instantiate'], Buffer.from(hex, 'hex'), new AbortController().signal)
    // (module (import "env" "foo" (func)))
    await expect(
      instantiate('0061736d01000000010401600000020b0103656e7603666f6f0000')
    ).rejects.toThrow('WASM imports are unavailable')
    // (module (memory 1))
    await expect(instantiate('0061736d010000000503010001')).rejects.toThrow(
      'must declare a wasm32 maximum'
    )
  })
})
