import {
  preflightFailure,
  failure,
  jsonText,
  type ExecuteRequest,
  type ExecutionResult,
  type HostResult,
  type RuntimeBindings,
} from '@creatorweave/quickjs-runtime'
import type { WorkerRequest, WorkerResponse } from '@/runtime/quickjs/protocol'

import { loadQuickJs } from '@/runtime/quickjs/assets'

/** One Worker per execution; terminating it cannot interrupt another caller. */
export async function executeCode(
  request: ExecuteRequest,
  bindings: RuntimeBindings,
  signal: AbortSignal
): Promise<ExecutionResult> {
  const invalid = preflightFailure(request.code, request.mode)
  if (invalid) return invalid
  if (signal.aborted)
    return { ok: false, error: { code: 'JS_CANCELED', message: 'Execution canceled' } }
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  const controller = new AbortController()
  return new Promise((resolve) => {
    let closed = false
    const finish = (result: ExecutionResult) => {
      if (closed) return
      closed = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      controller.abort()
      worker.terminate()
      resolve(result)
    }
    const abort = () =>
      finish({
        ok: false,
        error: {
          code: 'JS_CANCELED',
          message: 'Execution canceled; in-flight host operations may have side effects',
        },
      })
    const timeoutFailure = () =>
      finish({
        ok: false,
        error: {
          code: 'JS_TIMEOUT',
          message: 'Execution timed out; in-flight host operations may have side effects',
        },
      })
    // The deadline is a moving target: a host call that legitimately waits for a
    // subagent pushes it out, so a tools-only script keeps the short ceiling.
    let deadline = Date.now() + request.limits.timeoutMs + 5000
    let timer: ReturnType<typeof setTimeout> | undefined
    const arm = () => {
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(timeoutFailure, Math.max(0, deadline - Date.now()))
    }
    arm()
    bindings.extendTimeout = (ms) => {
      if (closed || !Number.isFinite(ms) || ms <= 0) return
      deadline = Math.max(deadline, Date.now() + ms)
      arm()
    }
    signal.addEventListener('abort', abort, { once: true })
    worker.onerror = (event) =>
      finish({ ok: false, error: { code: 'JS_WORKER_FAILED', message: event.message } })
    worker.onmessage = async (event: MessageEvent<WorkerResponse>) => {
      if (closed) return
      const message = event.data
      if (message.type === 'result') {
        finish(message.result)
        return
      }
      if (message.type === 'event') {
        try {
          if (!bindings.onEvent) throw new Error('Execution events unavailable')
          jsonText(message.value, request.limits.maxTransferBytes)
          bindings.onEvent(message.value)
        } catch (error) {
          finish({ ok: false, error: failure(error) })
        }
        return
      }
      let result: HostResult
      try {
        const { name, args, bytes } = message
        const binary = bindings.binaryFunctions
        const limit = request.limits.maxTransferBytes
        if (binary && Object.hasOwn(binary, name)) {
          jsonText(args, limit - (bytes?.byteLength ?? 0))
          const value = await binary[name]!(args, bytes, controller.signal)
          if (value instanceof Uint8Array) {
            if (value.byteLength > limit) throw new Error('Binary result exceeds transfer limit')
          } else jsonText(value, limit)
          result = { ok: true, value }
        } else {
          if (!Object.hasOwn(bindings.functions, name))
            throw new Error(`Unknown host function: ${name}`)
          const value = await bindings.functions[name]!(args, controller.signal)
          result = { ok: true, value: JSON.parse(jsonText(value, limit)) }
        }
      } catch (error) {
        result = { ok: false, error: failure(error) }
      }
      if (!closed)
        worker.postMessage({ type: 'reply', id: message.id, result } satisfies WorkerRequest)
    }
    try {
      jsonText(bindings.globals, request.limits.maxTransferBytes)
      void loadQuickJs()
        .then((wasm) => {
          if (!closed)
            worker.postMessage({
              type: 'execute',
              request,
              wasm,
              globals: bindings.globals,
              functions: Object.keys(bindings.functions),
              binaryFunctions: Object.keys(bindings.binaryFunctions ?? {}),
              events: !!bindings.onEvent,
            } satisfies WorkerRequest)
        })
        .catch((error) => finish({ ok: false, error: failure(error) }))
    } catch (error) {
      finish({ ok: false, error: failure(error) })
    }
  })
}
