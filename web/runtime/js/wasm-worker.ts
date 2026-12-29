/// <reference lib="webworker" />
import {
  failure,
  type HostResult,
  type JsonValue,
  type ExecutionLimits,
} from '@creatorweave/quickjs-runtime'
import { createWasmService } from './wasm-service'

export type WasmRequest = {
  id: number
  args: JsonValue[]
  bytes?: Uint8Array
  limits: ExecutionLimits
  replay?: boolean
}
export type WasmReply = { id: number; result: HostResult }
export type WasmOutput = { stream: 'stdout' | 'stderr'; bytes: Uint8Array }

declare const self: DedicatedWorkerGlobalScope
const controller = new AbortController()
let service: ReturnType<typeof createWasmService> | undefined
self.onmessage = async ({ data }: MessageEvent<WasmRequest>) => {
  const { id, args, bytes, limits } = data
  service ??= createWasmService(limits, {
    replay: data.replay,
    write: (stream, bytes) => self.postMessage({ stream, bytes } satisfies WasmOutput),
  })
  let result: HostResult
  try {
    result = { ok: true, value: await service(args, bytes, controller.signal) }
  } catch (error) {
    result = { ok: false, error: failure(error) }
  }
  self.postMessage({ id, result } satisfies WasmReply)
}
