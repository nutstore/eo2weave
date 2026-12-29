/// <reference lib="webworker" />
import {
  executeQuickJs,
  failure,
  type HostResult,
  type JsonValue,
} from '@creatorweave/quickjs-runtime'
import type { WorkerRequest, WorkerResponse } from '@/runtime/quickjs/protocol'

declare const self: DedicatedWorkerGlobalScope
let started = false
let nextId = 0
const pending = new Map<number, (result: HostResult) => void>()
const send = (message: WorkerResponse) => self.postMessage(message)

function invoke(name: string, args: JsonValue[], bytes?: Uint8Array) {
  return new Promise<JsonValue | Uint8Array>((resolve, reject) => {
    const id = ++nextId
    pending.set(id, (result) =>
      result.ok
        ? resolve(result.value)
        : reject(Object.assign(new Error(result.error.message), result.error))
    )
    send({ type: 'invoke', id, name, args, bytes })
  })
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const message = event.data
  if (message.type === 'reply') {
    pending.get(message.id)?.(message.result)
    pending.delete(message.id)
    return
  }
  if (started) return
  started = true
  try {
    const functions = Object.fromEntries(
      message.functions.map((name) => [
        name,
        async (args: JsonValue[]) => {
          const value = await invoke(name, args)
          if (value instanceof Uint8Array) throw new TypeError('Expected JSON reply')
          return value
        },
      ])
    )
    const binaryFunctions = Object.fromEntries(
      message.binaryFunctions.map((name) => [
        name,
        (args: JsonValue[], bytes?: Uint8Array) => invoke(name, args, bytes),
      ])
    )
    const result = await executeQuickJs(
      message.wasm,
      message.request,
      {
        globals: message.globals,
        functions,
        binaryFunctions,
        ...(message.events
          ? { onEvent: (value: JsonValue) => send({ type: 'event', value }) }
          : {}),
      },
      new AbortController().signal
    )
    send({ type: 'result', result })
  } catch (error) {
    send({ type: 'result', result: { ok: false, error: failure(error) } })
  } finally {
    pending.clear()
  }
}
