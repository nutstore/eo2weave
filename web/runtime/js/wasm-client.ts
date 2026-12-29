import type { BinaryFunction, ExecutionLimits } from '@creatorweave/quickjs-runtime'
import type { WasmRequest, WasmReply, WasmOutput } from './wasm-worker'
import type { WasiHost } from './wasm-wasi'

/** A native WASM loop cannot observe the QuickJS interrupt handler. Bound
 * cumulative time with outstanding requests in a separate, disposable worker. */
export function createWasmClient(limits: ExecutionLimits, host: WasiHost) {
  let worker: Worker | undefined
  let counter = 0
  let remaining = limits.cpuTimeMs
  let started = 0
  let timer: ReturnType<typeof setTimeout>
  let closed = false
  const pending = new Map<number, (response: WasmReply['result']) => void>()

  function dispose(message = 'WASM execution ended') {
    closed = true
    clearTimeout(timer)
    worker?.terminate()
    for (const finish of pending.values())
      finish({ ok: false, error: { code: 'WASM_STOPPED', message } })
    pending.clear()
  }

  const invoke: BinaryFunction = async (args, bytes, signal) => {
    signal.throwIfAborted()
    if (closed) throw new Error('WASM worker is closed')
    if (!worker) {
      worker = new Worker(new URL('./wasm-worker.ts', import.meta.url), { type: 'module' })
      worker.onerror = (event) => dispose(event.message)
      worker.onmessage = ({ data }: MessageEvent<WasmReply | WasmOutput>) => {
        if (closed) return
        if ('stream' in data) {
          try {
            host.write?.(data.stream, data.bytes)
          } catch (error) {
            dispose(error instanceof Error ? error.message : 'WASI output failed')
          }
          return
        }
        pending.get(data.id)?.(data.result)
        pending.delete(data.id)
        if (!pending.size) {
          clearTimeout(timer)
          remaining -= performance.now() - started
        }
      }
      signal.addEventListener('abort', () => dispose(), { once: true })
    }
    if (!pending.size) {
      started = performance.now()
      timer = setTimeout(() => dispose('WASM time limit exceeded'), remaining)
    }
    const id = ++counter
    const reply = new Promise<WasmReply['result']>((resolve) => pending.set(id, resolve))
    worker.postMessage({ id, args, bytes, limits, replay: host.replay } satisfies WasmRequest)
    const result = await reply
    if (!result.ok) throw Object.assign(new Error(result.error.message), result.error)
    return result.value
  }
  return { invoke, dispose }
}
