import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  DEFAULT_LIMITS,
  executeQuickJs,
  prepareSource,
  withQuickJsSession,
  type ExecuteRequest,
  type RuntimeBindings,
} from '../src'

let wasm: WebAssembly.Module
beforeAll(async () => {
  const require = createRequire(import.meta.url)
  wasm = await WebAssembly.compile(await readFile(require.resolve('quickjs-wasi/quickjs.wasm')))
})

function run(
  code: string,
  options: Partial<ExecuteRequest> = {},
  bindings: Partial<RuntimeBindings> = {}
) {
  return executeQuickJs(
    wasm,
    { code, filename: '/app/main.mjs', setup: '', limits: DEFAULT_LIMITS, ...options },
    { globals: {}, functions: {}, ...bindings },
    new AbortController().signal
  )
}

describe('opt-in module execution', () => {
  const modules = {
    example: 'export default 40',
    '/app/lib/add.mjs': 'export { increment } from "../inc.mjs"',
    '/app/inc.mjs': 'export const increment = value => value + 1',
  }

  it('compiles a plain return as a module, even without imports', () => {
    const prepared = prepareSource('return 42', 'module-body')
    expect(prepared.source).toContain('export default await')
  })

  it.each([
    'if (true) { import value from "example" }',
    'function f() { import "example" }',
    'export default 1',
  ])('rejects misplaced declarations before module loading: %s', (code) => {
    expect(prepareSource(code, 'module-body').diagnostic).toMatchObject({ line: 1 })
  })

  it('runs modules with top-level await, relative re-exports and side effects exactly once', async () => {
    const values: unknown[] = []
    const result = await run(
      `
      import number from 'example'
      import { increment } from './lib/add.mjs'
      const other = await import('./inc.mjs')
      emitEvent([increment === other.increment, await Promise.resolve(increment(number))])
      export default function unused() {}
    `,
      { mode: 'module', modules },
      { onEvent: (value) => values.push(value) }
    )
    expect(result).toEqual({ ok: true, value: null })
    expect(values).toEqual([[true, 41]])
  })

  it('invokes globals installed by modules through the JSON session API', async () => {
    const result = await withQuickJsSession(
      wasm,
      { filename: '/app/logic.mjs', setup: '', mode: 'module', modules, limits: DEFAULT_LIMITS },
      { globals: {}, functions: {} },
      new AbortController().signal,
      async (session) => {
        await session.evaluate('import n from "example"; globalThis.add = x => n + x')
        expect(await session.call('add', [1])).toBe(41)
        return session.call('add', [2], { timeoutMs: 1000 })
      }
    )
    expect(result).toEqual({ ok: true, value: 42 })
  })

  it('retains the async return contract alongside real import declarations', async () => {
    expect(
      await run(
        `
      const literal = 'import x from "unknown"'
      import number from 'example'
      return { literal, value: await double(number) }
    `,
        { mode: 'module-body', modules },
        {
          functions: { double: async ([value]) => Number(value) * 2 },
        }
      )
    ).toEqual({ ok: true, value: { literal: 'import x from "unknown"', value: 80 } })
  })

  it('limits the loader to supplied modules and leaves default sessions unchanged', async () => {
    expect(await run('import "node:fs"', { mode: 'module', modules })).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('node:fs') },
    })
    expect(await run('return await import("example")', { modules })).toMatchObject({
      ok: false,
      error: { code: 'JS_PREFLIGHT_FAILED' },
    })
  })
})

describe('binary bindings', () => {
  it('copies the exact byte view and shares the host budget with JSON calls', async () => {
    const bytes = new Uint8Array(1024 * 1024).map((_, i) => i & 255)
    const bindings: Partial<RuntimeBindings> = {
      binaryFunctions: {
        read: async () => bytes,
        write: async ([path], data) => [path, data!.length, data![0], data!.at(-1)!],
      },
    }
    const code = `const b = await read([]); return await write(["copy"], b.subarray(1, -1))`
    expect(await run(code, {}, bindings)).toEqual({
      ok: true,
      value: ['copy', bytes.length - 2, 1, 254],
    })
    expect(
      await run(code, { limits: { ...DEFAULT_LIMITS, maxHostCalls: 1 } }, bindings)
    ).toMatchObject({ ok: false, error: { message: 'Host call limit exceeded' } })
  })

  it('bounds both directions and never serializes bytes as ordinary JSON', async () => {
    const options = { limits: { ...DEFAULT_LIMITS, maxTransferBytes: 512 } }
    const bindings = { binaryFunctions: { read: async () => new Uint8Array(1024) } }
    for (const code of ['await read([])', 'await read([], new Uint8Array(1024))'])
      expect(await run(code, options, bindings)).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining('transfer limit') },
      })
    expect(await run('return new Uint8Array(10)', {}, bindings)).toMatchObject({ ok: false })
  })

  it('rejects oversized replies even when the diagnostic exceeds the payload budget', async () => {
    const options = { limits: { ...DEFAULT_LIMITS, maxTransferBytes: 32 } }
    const bindings = { functions: { load: async () => 'a'.repeat(128) } }
    expect(await run('return await load()', options, bindings)).toMatchObject({
      ok: false,
      error: { code: 'JS_TRANSFER_LIMIT' },
    })
  })
})
