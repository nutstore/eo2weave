/**
 * bash-worker entry point — runs inside a Web Worker.
 *
 * Responsibilities:
 * 1. Receive `exec` requests, construct a Bash instance + WorkerVfsBridgeFs,
 *    run the command, and post the result back.
 * 2. Bridge VFS RPC: WorkerVfsBridgeFs calls invoke this worker's RPC channel,
 *    which posts `vfs` requests to main thread and awaits `vfs-result`.
 *
 * The browser build is loaded once per worker.
 */

/// <reference lib="webworker" />

import { WorkerVfsBridgeFs, type VfsRpcInvoker } from './worker-vfs-bridge'
import { createProxyCommand } from './proxy-command'
import { latin1StringToBytes, utf8Decode } from './bridge-shared'
import type { BashCommandResult } from '@/agent/bash-commands/registry'
import type {
  ToWorkerMessage,
  FromWorkerMessage,
  WorkerExecRequest,
  WorkerExecResponse,
  VfsRpcRequest,
  VfsRpcResponse,
} from './protocol'

// ---------------------------------------------------------------------------
// just-bash dynamic import (heavy module — loaded once)
// ---------------------------------------------------------------------------

let BashClass: typeof import('just-bash/browser').Bash | null = null
let loadError: string | null = null
let loadErrorTime = 0
const LOAD_ERROR_TTL = 30_000

async function loadBash(): Promise<void> {
  if (BashClass) return
  if (loadError && Date.now() - loadErrorTime < LOAD_ERROR_TTL) {
    throw new Error(loadError)
  }
  loadError = null
  try {
    BashClass = (await import('just-bash/browser')).Bash
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    loadError = `just-bash module not available: ${msg}`
    loadErrorTime = Date.now()
    throw new Error(loadError)
  }
}

// ---------------------------------------------------------------------------
// Pending VFS RPC requests — keyed by rpcId
// ---------------------------------------------------------------------------

const pendingVfsRpc = new Map<
  number,
  { resolve: (resp: VfsRpcResponse) => void; reject: (err: Error) => void }
>()

let rpcCounter = 0
const pendingCommandRpc = new Map<number, (result: BashCommandResult) => void>()

/** RPC invoker wired to postMessage + pending map. */
const rpcInvoker: VfsRpcInvoker = (request: VfsRpcRequest) => {
  // Assign the authoritative rpcId (single source of truth).
  // WorkerVfsBridgeFs passes rpcId: 0 as a placeholder.
  const rpcId = ++rpcCounter
  request.rpcId = rpcId
  const promise = new Promise<VfsRpcResponse>((resolve, reject) => {
    pendingVfsRpc.set(rpcId, { resolve, reject })
  })
  const msg: FromWorkerMessage = request
  postToMain(msg)
  return promise
}

// ---------------------------------------------------------------------------
// Message handling
// ---------------------------------------------------------------------------

self.onmessage = async (e: MessageEvent<ToWorkerMessage>) => {
  const msg = e.data
  if (!msg) return

  try {
    switch (msg.type) {
      case 'init':
        // No state to store — workspace/project/agent context lives on the
        // main thread (used by VFS RPC handler). Init is just a handshake.
        return

      case 'exec':
        await handleExec(msg)
        return

      case 'command-result': {
        const resolve = pendingCommandRpc.get(msg.rpcId)
        pendingCommandRpc.delete(msg.rpcId)
        resolve?.(msg.result)
        return
      }

      case 'vfs-result':
        handleVfsResult(msg)
        return
    }
  } catch (err) {
    console.error('[bash-worker] unhandled error:', err)
  }
}

async function handleExec(req: WorkerExecRequest): Promise<void> {
  const { requestId, command, cwd, rootNames, readOnly, restrictAgentCoreFiles } = req

  // Ensure just-bash is loaded
  try {
    await loadBash()
  } catch (err) {
    postExecError(requestId, (err as Error).message)
    return
  }

  if (!BashClass) {
    postExecError(requestId, 'just-bash failed to load')
    return
  }

  const bridgeFs = new WorkerVfsBridgeFs(
    rpcInvoker,
    rootNames,
    true, // hasAssets — main thread RPC handler decides availability
    true, // hasAgent
    { readOnly, restrictAgentCoreFiles }
  )

  const defaultCwd = rootNames.length > 0 ? `/workspace/${rootNames[0]}` : '/workspace'

  const customCommands = new Map<string, ReturnType<typeof createProxyCommand>>()
  for (const name of req.readOnly ? [] : (req.externalCommands ?? [])) {
    customCommands.set(
      name,
      createProxyCommand(name, (name, input) => {
        const rpcId = ++rpcCounter
        return new Promise((resolve) => {
          pendingCommandRpc.set(rpcId, resolve)
          postToMain({ type: 'command', requestId, rpcId, name, input })
        })
      })
    )
  }

  // This built-in uses the current shell's VFS and never proxies to an extension.
  customCommands.set('js-exec', {
    name: 'js-exec',
    async execute(args, context) {
      const { executeJsCommand } = await import('./js-exec')
      return executeJsCommand(args, context)
    },
  })

  const bash = new BashClass({
    fs: bridgeFs,
    customCommands: Array.from(customCommands.values()),
    cwd: cwd || defaultCwd,
    executionLimits: {
      maxCommandCount: 5000,
      maxLoopIterations: 10000,
      maxCallDepth: 50,
    },
  })

  const startTime = Date.now()

  try {
    const result = await bash.exec(command, { cwd: cwd || defaultCwd })
    const elapsedMs = Date.now() - startTime

    const outputKind = result.stdoutKind ?? (result.stdoutEncoding === 'binary' ? 'bytes' : 'text')

    const MAX_OUTPUT = 50_000
    let stdout = result.stdout || ''
    let stderr = result.stderr || ''
    let truncated = false

    if (outputKind === 'bytes') {
      stdout = utf8Decode(latin1StringToBytes(stdout))
    }

    if (stdout.length > MAX_OUTPUT) {
      stdout = stdout.slice(0, MAX_OUTPUT) + `\n... truncated (${stdout.length} total chars)`
      truncated = true
    }
    if (stderr.length > MAX_OUTPUT) {
      stderr = stderr.slice(0, MAX_OUTPUT) + `\n... truncated (${stderr.length} total chars)`
      truncated = true
    }

    const response: WorkerExecResponse = {
      type: 'exec-result',
      requestId,
      ok: true,
      stdout,
      stderr,
      exitCode: result.exitCode,
      truncated,
      stdoutKind: outputKind,
      elapsedMs,
    }
    postToMain(response)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const permissionDenied =
      message.startsWith('EACCES: delegated subagent') || message.startsWith('PERMISSION_DENIED')
    const response: WorkerExecResponse = {
      type: 'exec-result',
      requestId,
      ok: false,
      error: message,
      permissionDenied,
      elapsedMs: Date.now() - startTime,
    }
    postToMain(response)
  }
}

function handleVfsResult(resp: VfsRpcResponse): void {
  const pending = pendingVfsRpc.get(resp.rpcId)
  if (!pending) return
  pendingVfsRpc.delete(resp.rpcId)
  pending.resolve(resp)
}

function postExecError(requestId: number, error: string): void {
  const response: WorkerExecResponse = {
    type: 'exec-result',
    requestId,
    ok: false,
    error,
  }
  postToMain(response)
}

/** Type-safe postMessage helper. */
function postToMain(msg: FromWorkerMessage): void {
  ;(self as DedicatedWorkerGlobalScope).postMessage(msg)
}

// Signal readiness
postToMain({ type: 'exec-result', requestId: -1, ok: true, stdout: '__worker_ready__' })
