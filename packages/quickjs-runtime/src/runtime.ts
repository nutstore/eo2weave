import { QuickJS, EvalFlags, type Deferred } from 'quickjs-wasi'
import { diagnosticMessage, preflightFailure, prepareSource } from './preflight'
import { createModuleLoader } from './modules'
import {
  failure,
  jsonText,
  type ExecuteRequest,
  type ExecutionResult,
  type HostResult,
  type RuntimeBindings,
  type RuntimeFailure,
  type JsonValue,
} from './types'

export interface QuickJsSession {
  /** JSON-only evaluations share globals, closures and resource budgets. Await every call. */
  evaluate(code: string, filename?: string): Promise<JsonValue>
  /** A call timeout cancels the entire session; the interrupted VM cannot be reused. */
  call(name: string, args?: JsonValue[], options?: { timeoutMs: number }): Promise<JsonValue>
  readonly signal: AbortSignal
}

function serializeReply(result: HostResult, limit: number): string {
  try {
    return jsonText(result, limit)
  } catch (error) {
    // Only a runtime-owned diagnostic may exceed a tiny payload budget. Never
    // retry serialization of the failed host value or leave its Promise pending.
    const reason =
      error instanceof Error && error.message.startsWith('Expected ')
        ? { code: 'JS_EXECUTION_FAILED', message: error.message }
        : { code: 'JS_TRANSFER_LIMIT', message: 'Host result exceeds transfer limit' }
    return JSON.stringify({ ok: false, error: reason })
  }
}

/** Own a VM for the duration of a host callback; always dispose it when the callback ends. */
export async function withQuickJsSession(
  wasm: WebAssembly.Module,
  request: Omit<ExecuteRequest, 'code'>,
  bindings: RuntimeBindings,
  signal: AbortSignal,
  use: (session: QuickJsSession) => Promise<JsonValue>
): Promise<ExecutionResult> {
  const { limits } = request
  for (const value of Object.values(limits))
    if (!Number.isSafeInteger(value) || value <= 0)
      throw new Error('Execution limits must be positive integers')
  if (signal.aborted)
    return { ok: false, error: { code: 'JS_CANCELED', message: 'Execution canceled' } }
  const deadline = Date.now() + limits.timeoutMs
  let remainingCpu = limits.cpuTimeMs
  let cpuDeadline = Infinity
  const guest = <T>(execute: () => T): T => {
    const start = Date.now()
    cpuDeadline = start + remainingCpu
    try {
      return execute()
    } finally {
      remainingCpu -= Date.now() - start
    }
  }
  const controller = new AbortController()
  let callDeadline = Infinity
  let callTimedOut = false
  const expireCall = () => {
    if (controller.signal.aborted) return
    callTimedOut = true
    controller.abort()
  }
  const onAbort = () => controller.abort()
  const timer = setTimeout(() => controller.abort(), limits.timeoutMs)
  signal.addEventListener('abort', onAbort, { once: true })
  const interruption = (): RuntimeFailure | null => {
    if (performance.now() >= callDeadline) expireCall()
    return Date.now() >= deadline
      ? { code: 'JS_TIMEOUT', message: 'Execution timed out' }
      : callTimedOut
        ? { code: 'JS_CALL_TIMEOUT', message: 'Guest call timed out; session canceled' }
        : controller.signal.aborted
          ? { code: 'JS_CANCELED', message: 'Execution canceled' }
          : remainingCpu <= 0
            ? { code: 'JS_CPU_LIMIT', message: 'CPU time limit exceeded' }
            : null
  }
  let closed = false
  let calls = 0
  const pending = new Set<Deferred>()
  let vm: QuickJS | null = null
  let activeEvaluation: Promise<JsonValue> | undefined
  try {
    vm = await QuickJS.create({
      wasm,
      extensions: request.extensions,
      moduleLoader:
        request.mode && request.mode !== 'body' ? createModuleLoader(request.modules) : undefined,
      memoryLimit: limits.memoryBytes,
      interruptHandler: () =>
        controller.signal.aborted ||
        Date.now() >= deadline ||
        Date.now() >= cpuDeadline ||
        performance.now() >= callDeadline,
    })
    const runtime = vm
    const set = (name: string, value: unknown) => {
      const handle = runtime.hostToHandle(value)
      try {
        runtime.setProp(runtime.global, name, handle)
      } finally {
        handle.dispose()
      }
    }
    const binary = bindings.binaryFunctions ?? {}
    for (const [name, value] of Object.entries(bindings.globals)) {
      if (
        name.startsWith('__qjs') ||
        (bindings.onEvent && name === 'emitEvent') ||
        Object.hasOwn(bindings.functions, name) ||
        Object.hasOwn(binary, name)
      )
        throw new Error(`Binding name collision: ${name}`)
      set(name, JSON.parse(jsonText(value, limits.maxTransferBytes)))
    }
    const bridge = runtime.newFunction('__qjsHost', (nameHandle, argsHandle, dataHandle) => {
      if (!nameHandle?.isString || !argsHandle?.isString) throw new TypeError('Invalid host call')
      const deferred = runtime.newPromise()
      pending.add(deferred)
      const name = nameHandle.toString()
      const args = argsHandle.toString()
      const settle = (result: HostResult) => {
        if (closed) return
        const handle =
          result.ok && Object.hasOwn(binary, name) && result.value instanceof Uint8Array
            ? runtime.newUint8Array(result.value)
            : runtime.newString(serializeReply(result, limits.maxTransferBytes))
        try {
          deferred.resolve(handle)
        } finally {
          handle.dispose()
          pending.delete(deferred)
          deferred.handle.dispose()
        }
      }
      void (async () => {
        if (closed || controller.signal.aborted) throw new Error('Execution canceled')
        if (++calls > limits.maxHostCalls || pending.size > limits.maxConcurrentCalls)
          throw new Error('Host call limit exceeded')
        const hasBinary = Object.hasOwn(binary, name)
        if (!hasBinary && !Object.hasOwn(bindings.functions, name))
          throw new Error(`Unknown host function: ${name}`)
        // Copy borrowed guest memory before yielding to the asynchronous host.
        let bytes: Uint8Array | undefined
        if (dataHandle && !dataHandle.isUndefined) {
          if (!hasBinary || !dataHandle.isArrayBuffer)
            throw new TypeError('Expected an ArrayBuffer')
          bytes = dataHandle.toUint8Array()
        }
        if (
          new TextEncoder().encode(args).byteLength + (bytes?.byteLength ?? 0) >
          limits.maxTransferBytes
        )
          throw new Error('Host argument transfer limit exceeded')
        const params = JSON.parse(args)
        if (!Array.isArray(params)) throw new TypeError('Host arguments must be an array')
        if (!hasBinary) return bindings.functions[name]!(params, controller.signal)
        const value = await binary[name]!(params, bytes, controller.signal)
        if (value instanceof Uint8Array && value.byteLength > limits.maxTransferBytes)
          throw new Error('Binary result exceeds transfer limit')
        return value
      })().then(
        (value) => settle({ ok: true, value }),
        (error) => settle({ ok: false, error: interruption() ?? failure(error) })
      )
      return deferred.handle
    })
    runtime.setProp(runtime.global, '__qjsHost', bridge)
    bridge.dispose()
    // Keep JSON separate from the optional byte payload. Reject cycles,
    // functions and non-finite numbers instead of silently changing them.
    guest(() =>
      runtime.evalCode(`
      globalThis.__qjsJson = value => JSON.stringify(value, function (key, item) {
        const original = this[key];
        if (original !== null && typeof original === 'object' && !Array.isArray(original) && Object.getPrototypeOf(original) !== Object.prototype && Object.getPrototypeOf(original) !== null) throw new TypeError('Expected plain JSON objects and arrays');
        if (item === undefined || typeof item === 'function' || typeof item === 'symbol' || typeof item === 'bigint' || (typeof item === 'number' && !Number.isFinite(item))) throw new TypeError('Expected lossless JSON data');
        return item;
      });
    `)
    ).dispose()
    if (bindings.onEvent) {
      const eventBridge = runtime.newFunction('__qjsEvent', (valueHandle) => {
        try {
          if (closed || controller.signal.aborted) throw new Error('Execution canceled')
          const value = JSON.parse(runtime.dump(valueHandle) as string)
          jsonText(value, limits.maxTransferBytes)
          bindings.onEvent!(value)
          return runtime.newString('{"ok":true}')
        } catch (error) {
          return runtime.newString(
            jsonText({ ok: false, error: failure(error) }, limits.maxTransferBytes)
          )
        }
      })
      runtime.setProp(runtime.global, '__qjsEvent', eventBridge)
      eventBridge.dispose()
      guest(() =>
        runtime.evalCode(`globalThis.emitEvent = value => {
        const reply = JSON.parse(__qjsEvent(__qjsJson(value)));
        if (!reply.ok) throw Object.assign(new Error(reply.error.message), reply.error);
      };`)
      ).dispose()
    }
    for (const name of [...Object.keys(bindings.functions), ...Object.keys(binary)]) {
      if (name.startsWith('__qjs') || (bindings.onEvent && name === 'emitEvent'))
        throw new Error(`Reserved binding: ${name}`)
      const hasBinary = Object.hasOwn(binary, name)
      if (hasBinary && Object.hasOwn(bindings.functions, name))
        throw new Error(`Binding name collision: ${name}`)
      guest(() =>
        runtime.evalCode(`globalThis[${JSON.stringify(name)}] = async (${hasBinary ? 'args, data' : '...args'}) => {
        ${
          hasBinary
            ? `if (ArrayBuffer.isView(data)) data = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
          ? data.buffer : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);`
            : ''
        }
        const raw = await __qjsHost(${JSON.stringify(name)}, __qjsJson(args)${hasBinary ? ', data' : ''});
        if (typeof raw !== 'string') return raw;
        const reply = JSON.parse(raw);
        if (!reply.ok) throw Object.assign(new Error(reply.error.message), reply.error);
        return reply.value;
      };`)
      ).dispose()
    }
    if (request.setup) guest(() => runtime.evalCode(request.setup, 'setup.js')).dispose()
    let evaluating = false
    const runEvaluation = async (
      code: string,
      filename = request.filename,
      mode = request.mode ?? 'body'
    ): Promise<JsonValue> => {
      if (closed) throw new Error('QuickJS session is closed')
      if (evaluating)
        throw new Error('Await the current QuickJS evaluation before starting another')
      const interrupted = interruption()
      if (interrupted) throw Object.assign(new Error(interrupted.message), interrupted)
      const { source, diagnostic } = prepareSource(code, mode, request.importMeta)
      if (diagnostic)
        throw Object.assign(new Error(diagnosticMessage(diagnostic)), {
          code: 'JS_PREFLIGHT_FAILED',
        })
      evaluating = true
      try {
        const result = guest(() =>
          runtime.evalCode(
            source,
            filename,
            mode === 'body' ? EvalFlags.TYPE_GLOBAL : EvalFlags.TYPE_MODULE
          )
        )
        try {
          for (;;) {
            // The outer catch reports the specific interruption reason.
            if (interruption()) throw new Error('Execution interrupted')
            guest(() => runtime.executePendingJobs())
            if (interruption()) throw new Error('Execution interrupted')
            if (result.promiseState !== 0) break
            await new Promise((resolve) => setTimeout(resolve, 0))
          }
          const settled = await runtime.resolvePromise(result)
          if ('error' in settled) {
            try {
              const message = settled.error.getProp('message')
              const code = settled.error.getProp('code')
              try {
                throw Object.assign(
                  new Error(String(runtime.dump(message) || runtime.dump(settled.error))),
                  {
                    code: String(runtime.dump(code) || 'JS_EXECUTION_FAILED'),
                  }
                )
              } finally {
                message.dispose()
                code.dispose()
              }
            } finally {
              settled.error.dispose()
            }
          }
          try {
            if (mode === 'module') return null
            const text =
              mode === 'module-body'
                ? settled.value.getProp('default').consume((value) => value.toString())
                : settled.value.toString()
            if (new TextEncoder().encode(text).byteLength > limits.maxTransferBytes)
              throw new Error('Return value exceeds transfer limit')
            return JSON.parse(text)
          } finally {
            settled.value.dispose()
          }
        } finally {
          result.dispose()
        }
      } finally {
        evaluating = false
      }
    }
    const evaluate: typeof runEvaluation = (code, filename, mode) => {
      if (activeEvaluation)
        return Promise.reject(
          new Error('Await the current QuickJS evaluation before starting another')
        )
      const operation = runEvaluation(code, filename, mode)
      activeEvaluation = operation
      // Attach both handlers immediately, including for accidentally unawaited evaluations.
      void operation.then(
        () => {
          if (activeEvaluation === operation) activeEvaluation = undefined
        },
        () => {
          if (activeEvaluation === operation) activeEvaluation = undefined
        }
      )
      return operation
    }
    const value = await use({
      evaluate,
      call: async (name, args = [], options) => {
        if (activeEvaluation)
          throw new Error('Await the current QuickJS evaluation before starting another')
        const code = `return await globalThis[${JSON.stringify(name)}](...JSON.parse(${JSON.stringify(jsonText(args, limits.maxTransferBytes))}))`
        // Calls always use an async body, even when a module installed the global.
        if (!options) return evaluate(code, request.filename, 'body')
        if (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 0)
          throw new RangeError('Call timeout must be finite and nonnegative')
        // Zero permits one immediate evaluation, but no asynchronous waiting.
        callDeadline = options.timeoutMs === 0 ? Infinity : performance.now() + options.timeoutMs
        const callTimer = setTimeout(
          expireCall,
          Math.ceil(Math.min(options.timeoutMs, limits.timeoutMs))
        )
        try {
          return await evaluate(code, request.filename, 'body')
        } finally {
          // Latch synchronous timeouts before clearing the per-call deadline.
          interruption()
          clearTimeout(callTimer)
          callDeadline = Infinity
        }
      },
      signal: controller.signal,
    })
    const interrupted = interruption()
    if (interrupted) return { ok: false, error: interrupted }
    return { ok: true, value: JSON.parse(jsonText(value, limits.maxTransferBytes)) }
  } catch (error) {
    return { ok: false, error: interruption() ?? failure(error) }
  } finally {
    closed = true
    clearTimeout(timer)
    controller.abort()
    // Let an unawaited evaluation observe cancellation before freeing its VM.
    await activeEvaluation?.catch(() => undefined)
    signal.removeEventListener('abort', onAbort)
    for (const deferred of pending) deferred.handle.dispose()
    pending.clear()
    vm?.dispose()
  }
}

/** Execute in a fresh VM using only caller-supplied WASM and explicit bindings. */
export async function executeQuickJs(
  wasm: WebAssembly.Module,
  request: ExecuteRequest,
  bindings: RuntimeBindings,
  signal: AbortSignal
): Promise<ExecutionResult> {
  const invalid = preflightFailure(request.code, request.mode)
  if (invalid) return invalid
  return withQuickJsSession(wasm, request, bindings, signal, (session) =>
    session.evaluate(request.code)
  )
}
