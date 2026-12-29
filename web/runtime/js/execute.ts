import { prepareJavaScript, type JsEnvironment } from '@creatorweave/js-stdlib'
import {
  failure,
  type ExecuteRequest,
  type ExecutionResult,
  type RuntimeBindings,
} from '@creatorweave/quickjs-runtime'
import { loadStandardLibrary } from '@/runtime/quickjs/assets'
import { bytesToLatin1String } from '@/agent/tools/bash-worker/bridge-shared'
import { createWasmClient } from './wasm-client'

// Module reads can wait for a VFS provider. Bound that wait before a QuickJS
// worker exists, and pass only the remaining wall time to the worker.
async function prepareWithDeadline(
  request: ExecuteRequest & { mode: 'module' | 'module-body' },
  environment: JsEnvironment,
  bindings: RuntimeBindings,
  signal: AbortSignal
) {
  signal.throwIfAborted()
  const deadline = performance.now() + request.limits.timeoutMs
  const timeout = Object.assign(new Error('Execution timed out'), { code: 'JS_TIMEOUT' })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(timeout), request.limits.timeoutMs)
  const preparing = AbortSignal.any([signal, controller.signal])
  const interrupted = new Promise<never>((_, reject) => {
    preparing.addEventListener('abort', () => reject(preparing.reason), { once: true })
  })
  try {
    const program = await Promise.race([
      loadStandardLibrary().then((library) =>
        prepareJavaScript(library, request, bindings, environment, preparing)
      ),
      interrupted,
    ])
    const timeoutMs = Math.ceil(deadline - performance.now())
    if (timeoutMs <= 0) throw timeout
    program.request.limits = { ...request.limits, timeoutMs }
    return program
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

/** Both callers share the guest environment. Only the execution lane differs:
 * run_code starts a dedicated worker, js-exec is already in the shell worker. */
export async function executeJavaScript(
  request: ExecuteRequest & { mode: 'module' | 'module-body' },
  environment: JsEnvironment & { replay?: boolean },
  bindings: RuntimeBindings,
  signal: AbortSignal,
  execute: (
    request: ExecuteRequest,
    bindings: RuntimeBindings,
    signal: AbortSignal
  ) => Promise<ExecutionResult>
): Promise<ExecutionResult> {
  const wasm = createWasmClient(request.limits, {
    replay: environment.replay,
    write: (stream, bytes) => {
      bindings.onEvent?.(
        request.mode === 'module'
          ? { stream, binary: true, data: bytesToLatin1String(bytes) }
          : { type: 'text', text: new TextDecoder().decode(bytes) }
      )
    },
  })
  try {
    const program = await prepareWithDeadline(
      request,
      environment,
      { ...bindings, binaryFunctions: { ...bindings.binaryFunctions, jsWasm: wasm.invoke } },
      signal
    )
    // The original agent bindings retain access to the worker's moving deadline.
    bindings.extendTimeout = (ms) => program.bindings.extendTimeout?.(ms)
    return await execute(program.request, program.bindings, signal)
  } catch (error) {
    return {
      ok: false,
      error: signal.aborted
        ? { code: 'JS_CANCELED', message: 'Execution canceled' }
        : failure(error),
    }
  } finally {
    wasm.dispose()
  }
}
