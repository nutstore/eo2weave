// Compiled to one self-contained script. All references here run in the guest.
import { Buffer } from 'buffer'
import path from 'path-browserify'
import { createFs, fileURLToPath } from './fs'
import { instantiate } from './wasm'
import { fetch } from './fetch'

declare const jsFetch: unknown
declare const jsFs: unknown

declare const jsWasm: unknown

declare const jsEnvironment: {
  cwd: string
  argv: string[]
  env: Record<string, string>
  stdin: string
  shell: boolean
}
declare function emitEvent(event: unknown): void
declare function text(value: string): void

const { cwd, argv, env, stdin, shell } = jsEnvironment
let input = Buffer.from(stdin, 'latin1')
let inputEncoding: BufferEncoding | undefined
function consumeInput() {
  const data = input
  input = Buffer.alloc(0)
  return data
}

function output(stream: 'stdout' | 'stderr') {
  return {
    write(value: string | Uint8Array) {
      const binary = typeof value !== 'string'
      if (shell) {
        emitEvent({ stream, binary, data: binary ? Buffer.from(value).toString('latin1') : value })
      } else {
        text(binary ? Buffer.from(value).toString('utf8') : value)
      }
      return true
    },
  }
}

let exitCode = 0
const proc = {
  argv,
  env,
  cwd: () => cwd,
  get exitCode() {
    return exitCode
  },
  set exitCode(code: number) {
    if (!Number.isInteger(code)) throw new TypeError('Expected an integer exit code')
    exitCode = code & 255
    if (shell) emitEvent({ exitCode })
  },
  exit(code = exitCode): never {
    proc.exitCode = code
    throw Object.assign(new Error('Process exited'), { code: 'JS_PROCESS_EXIT' })
  },
  stdout: output('stdout'),
  stderr: output('stderr'),
  stdin: {
    setEncoding(enc: BufferEncoding) {
      inputEncoding = enc
      return this
    },
    read() {
      if (!input.length) return null
      const data = consumeInput()
      return inputEncoding ? data.toString(inputEncoding) : data
    },
    async *[Symbol.asyncIterator]() {
      const chunk = this.read()
      if (chunk !== null) yield chunk
    },
  },
}

function inspect(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

function format(...args: unknown[]): string {
  if (typeof args[0] !== 'string' || args.length < 2) return args.map(inspect).join(' ')
  let at = 1
  const first = args[0].replace(/%[sdijoOf%]/g, (token) => {
    if (token === '%%') return '%'
    if (at >= args.length) return token
    const value = args[at++]
    switch (token) {
      case '%s':
        return String(value)
      case '%d':
        return String(Number(value))
      case '%i':
        return String(parseInt(String(value), 10))
      case '%f':
        return String(parseFloat(String(value)))
      case '%j':
        return JSON.stringify(value)
      default:
        return inspect(value)
    }
  })
  return [first, ...args.slice(at).map(inspect)].join(' ')
}

function pathToFileURL(filename: string) {
  const url = new URL('file:///')
  url.pathname = path.resolve(filename).replace(/%/g, '%25')
  return url
}

const promises = typeof jsFs === 'function' ? createFs(consumeInput) : undefined
Object.assign(globalThis, {
  Buffer,
  process: proc,
  jsBuiltins: {
    buffer: { Buffer },
    path,
    process: proc,
    ...(promises ? { fs: { promises }, 'fs/promises': promises } : {}),
    util: { TextEncoder, TextDecoder, format, inspect },
    url: { URL, URLSearchParams, pathToFileURL, fileURLToPath },
  },
})
if (typeof jsFetch === 'function') Object.assign(globalThis, { fetch })
if (typeof jsWasm === 'function') Object.assign(globalThis, { WebAssembly: { instantiate } })
if (shell) {
  const log = (...args: unknown[]) => {
    proc.stdout.write(format(...args) + '\n')
  }
  const error = (...args: unknown[]) => {
    proc.stderr.write(format(...args) + '\n')
  }
  Object.assign(globalThis, { console: { log, info: log, debug: log, error, warn: error } })
}
