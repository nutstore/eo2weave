import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type {
  FromWorkerMessage,
  ToWorkerMessage,
  WorkerExecResponse,
  VfsRpcResponse,
} from '../bash-worker/protocol'
import { bytesToLatin1String, latin1StringToBytes } from '../bash-worker/bridge-shared'

vi.mock('@/runtime/quickjs/assets', () => import('@creatorweave/js-stdlib/testing'))

// Exercise the production worker entry and browser shell. Only the transport
// and the storage behind the VFS RPC channel are in memory.
const files = new Map<string, Uint8Array>()
const toBytes = (s: string) => new TextEncoder().encode(s)
let response: WorkerExecResponse
const worker = {
  onmessage: null as unknown as (event: { data: ToWorkerMessage }) => Promise<void>,
  postMessage(message: FromWorkerMessage) {
    if (message.type === 'exec-result') {
      response = message
      return
    }
    if (message.type !== 'vfs') throw new Error('Unexpected command proxy')
    const { path, method, rpcId } = message
    const reply: VfsRpcResponse = { type: 'vfs-result', ok: true, rpcId }
    const bytes = files.get(path)
    if (method === 'writeFile') {
      const data = message.content ?? ''
      files.set(path, message.encoding === 'binary' ? latin1StringToBytes(data) : toBytes(data))
    } else if (method === 'readFile' && bytes) reply.result = new TextDecoder().decode(bytes)
    else if (method === 'readFileBuffer' && bytes) reply.result = bytesToLatin1String(bytes)
    else {
      reply.ok = false
      reply.error = 'ENOENT: ' + path
    }
    void worker.onmessage({ data: reply })
  },
}

async function exec(command: string, readOnly = false) {
  await worker.onmessage({
    data: {
      type: 'exec',
      requestId: 1,
      command,
      readOnly,
      restrictAgentCoreFiles: true,
      rootNames: ['root'],
    },
  })
  return response
}

beforeAll(async () => {
  vi.stubGlobal('self', worker)
  await import('../bash-worker/worker')
})
afterAll(() => vi.unstubAllGlobals())

describe('js-exec in the browser Bash worker', () => {
  it('runs a skill module with argv, sibling imports, workspace files and UTF-8 pipelines', async () => {
    files.set(
      'vfs://skills/user/demo/scripts/main.mjs',
      toBytes(`#!/usr/bin/env node
      import { readFile, writeFile } from 'node:fs/promises'
      import path from 'node:path'
      import process from 'node:process'
      import { format } from './lib/format.js'
      const message = await readFile(0, 'utf8')
      const config = await readFile(new URL('./config.txt', import.meta.url), 'utf8')
      await writeFile(path.join(process.cwd(), process.argv[2]), format(config, message))
      console.log(process.argv[1])
    `)
    )
    files.set(
      'vfs://skills/user/demo/scripts/lib/format.js',
      toBytes('export const format = (a,b) => a + b')
    )
    files.set('vfs://skills/user/demo/scripts/config.txt', toBytes('结果='))
    expect(
      await exec(
        "printf '你好' | js-exec /skills/user/demo/scripts/main.mjs '草稿 1.txt' && cat '草稿 1.txt'"
      )
    ).toMatchObject({
      exitCode: 0,
      stderr: '',
      stdout: '/skills/user/demo/scripts/main.mjs\n结果=你好',
    })
  })

  it('keeps binary file bytes intact through the runtime and Bash redirection', async () => {
    const data = Uint8Array.from({ length: 1024 * 1024 }, (_, i) => i % 256)
    files.set('vfs://workspace/root/original.bin', data)
    const result = await exec(`js-exec -c 'import fs from "node:fs/promises";
      const b = await fs.readFile("original.bin")
      await fs.writeFile("/tmp/copy.bin", b)
      await fs.rename("/tmp/copy.bin", "copy.bin")
      process.stdout.write(b.subarray(0, 512))' > head.bin`)
    expect(result).toMatchObject({ exitCode: 0, stderr: '' })
    expect(Buffer.compare(data, files.get('vfs://workspace/root/copy.bin')!)).toBe(0)
    expect(files.get('vfs://workspace/root/head.bin')).toEqual(data.slice(0, 512))
  })

  it('handles shell streams, exit status and an isolated VM per invocation', async () => {
    expect(
      await exec(
        `export LABEL=ok; printf 'console.log(process.env.LABEL, process.argv[2])' | js-exec - 42`
      )
    ).toMatchObject({ exitCode: 0, stdout: 'ok 42\n', stderr: '' })
    expect(
      await exec(
        `printf '中文' | js-exec -c 'for await(const b of process.stdin) process.stdout.write(b)' | cat`
      )
    ).toMatchObject({ exitCode: 0, stdout: '中文', stderr: '' })
    expect(
      await exec(
        `js-exec -c 'globalThis.secret = 1; console.error("warning"); process.exitCode = 7'`
      )
    ).toMatchObject({ exitCode: 7, stderr: 'warning\n' })
    expect(
      await exec(
        `js-exec -m -c 'console.log(typeof secret, typeof tools, typeof agent, typeof fetch); process.exit(3)'`
      )
    ).toMatchObject({
      exitCode: 3,
      stdout: 'undefined undefined undefined undefined\n',
      stderr: '',
    })
  })

  it('keeps the shell read-only and enforces delegated agent restrictions', async () => {
    expect(
      await exec(
        `js-exec -c 'import fs from "node:fs/promises";await fs.writeFile("blocked","x")'`,
        true
      )
    ).toMatchObject({ exitCode: 1, stderr: expect.stringContaining('read-only') })
    expect(files.has('vfs://workspace/root/blocked')).toBe(false)
    expect(
      await exec(
        `js-exec -c 'import fs from "node:fs/promises";await fs.readFile("/agents/SOUL.md")'`
      )
    ).toMatchObject({ exitCode: 1, stderr: expect.stringContaining('delegated subagent') })
    expect(await exec(`js-exec -c 'console.log(42)'`, true)).toMatchObject({
      exitCode: 0,
      stdout: '42\n',
    })
  })
})
