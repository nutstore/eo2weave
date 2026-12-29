import { posix } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { DEFAULT_LIMITS, executeQuickJs } from '@creatorweave/quickjs-runtime'
import {
  prepareJavaScript,
  type JsEnvironment,
  type JsFileSystem,
  type StandardLibrary,
} from '../src'
import { loadQuickJs, loadStandardLibrary } from './assets'

let wasm: WebAssembly.Module
let library: StandardLibrary
beforeAll(async () => {
  wasm = await loadQuickJs()
  library = await loadStandardLibrary()
})

async function run(code: string, options: Partial<JsEnvironment> = {}) {
  const signal = new AbortController().signal
  const program = await prepareJavaScript(
    library,
    {
      code,
      filename: '/workspace/root/main.mjs',
      setup: '',
      mode: 'module-body',
      limits: DEFAULT_LIMITS,
    },
    { globals: {}, functions: {} },
    { cwd: '/workspace/root', ...options },
    signal
  )
  return executeQuickJs(wasm, program.request, program.bindings, signal)
}

describe('standard library', () => {
  it('counts user source before adding file metadata and the async wrapper', async () => {
    const code = 'import path from "node:path"; return path.basename(import.meta.filename)'
    expect(await run(code.padEnd(1024 * 1024))).toEqual({ ok: true, value: 'main.mjs' })
    await expect(run(code.padEnd(1024 * 1024 + 1))).rejects.toMatchObject({
      code: 'JS_PREFLIGHT_FAILED',
    })
  })

  it('initializes import.meta independently of local bindings', async () => {
    expect(await run('const Object = { url: import.meta.url }; return Object.url')).toEqual({
      ok: true,
      value: 'file:///workspace/root/main.mjs',
    })
  })

  it('supports default, named and bare imports, file URLs and binary encodings', async () => {
    expect(
      await run(`
      import { Buffer } from 'node:buffer'
      import path, { relative } from 'path'
      import { fileURLToPath, pathToFileURL } from 'node:url'
      import process from 'node:process'
      import { format } from 'node:util'
      const encoded = Buffer.from('文件🌿').toString('base64')
      const location = fileURLToPath(pathToFileURL('文 件.txt'))
      return [relative(process.cwd(), location), path.resolve('a', '../b'),
        Buffer.from(encoded, 'base64').toString(), format('%s %d', 'ok', 2), import.meta.url]
    `)
    ).toEqual({
      ok: true,
      value: [
        '文 件.txt',
        '/workspace/root/b',
        '文件🌿',
        'ok 2',
        'file:///workspace/root/main.mjs',
      ],
    })
  })

  it('loads an import graph once and dispatches file operations relative to cwd', async () => {
    const fs: JsFileSystem = {
      resolvePath: posix.resolve,
      readFile: vi.fn(async () => 'export const file = "note.txt"'),
      readFileBuffer: vi.fn(async () => Uint8Array.of(0, 255, 1)),
      writeFile: vi.fn(),
      appendFile: vi.fn(),
      rm: vi.fn(),
      mv: vi.fn(),
      mkdir: vi.fn(),
      readdir: vi.fn(),
      readdirWithFileTypes: async () => [
        { name: 'note.txt', isFile: true, isDirectory: false, isSymbolicLink: false },
      ],
      stat: async () => ({
        isFile: true,
        isDirectory: false,
        isSymbolicLink: false,
        mode: 420,
        size: 3,
        mtime: new Date(1000),
      }),
    }
    expect(
      await run(
        `
      import { promises as fs } from "node:fs"
      import { file } from './lib/config.js'
      const again = await import('./lib/../lib/config.js')
      const b = await fs.readFile(file)
      await fs.mkdir('out', { recursive: true })
      await fs.writeFile('out/test', b.subarray(1))
      await fs.rename('out/test','out/renamed')
      const [entry] = await fs.readdir('.', {withFileTypes: true})
      const stat = await fs.stat(entry.name)
      await fs.rm('out', { recursive: true, force: true })
      return [again.file, Buffer.isBuffer(b), entry.isFile(), stat.isFile(), stat.mtime.getTime()]
    `,
        { fs }
      )
    ).toEqual({ ok: true, value: ['note.txt', true, true, true, 1000] })
    expect(fs.readFile).toHaveBeenCalledTimes(1)
    expect(fs.readFile).toHaveBeenCalledWith('/workspace/root/lib/config.js')
    expect(fs.writeFile).toHaveBeenCalledWith(
      '/workspace/root/out/test',
      Uint8Array.of(255, 1),
      'binary'
    )
    expect(fs.mv).toHaveBeenCalledWith('/workspace/root/out/test', '/workspace/root/out/renamed')
    expect(fs.rm).toHaveBeenCalledWith('/workspace/root/out', { recursive: true, force: true })
  })

  it('keeps network access opt-in and uses the host policy for every request', async () => {
    expect(await run('return typeof fetch')).toEqual({ ok: true, value: 'undefined' })
    const authorizedFetch = vi.fn(async (url: string) => {
      if (!url.startsWith('https://allowed.example/')) throw new Error('Origin denied')
      return {
        status: 200,
        statusText: 'OK',
        url,
        headers: { 'content-type': 'application/octet-stream' },
        body: Uint8Array.of(0, 255, 128, 1),
      }
    })
    expect(
      await run(
        `
      const response = await fetch('https://allowed.example/data', {
        method: 'POST', headers: { 'X-Test': 'yes' }, body: Buffer.from([10, 255])
      })
      let message
      try { await fetch('https://other.example/') } catch(error) { message = error.message }
      return [response.ok, response.headers.get('Content-Type'), Buffer.from(await response.arrayBuffer()).toString('hex'), message]
    `,
        { authorizedFetch }
      )
    ).toEqual({ ok: true, value: [true, 'application/octet-stream', '00ff8001', 'Origin denied'] })
    expect(authorizedFetch).toHaveBeenCalledTimes(2)
    expect(authorizedFetch).toHaveBeenCalledWith(
      'https://allowed.example/data',
      expect.objectContaining({
        method: 'POST',
        headers: { 'x-test': 'yes' },
        body: Uint8Array.of(10, 255),
      })
    )
  })
})
