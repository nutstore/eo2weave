import type {
  ExecuteRequest,
  ExecutionResult,
  HostResult,
  JsonValue,
} from '@creatorweave/quickjs-runtime'

export type WorkerRequest =
  | {
      type: 'execute'
      request: ExecuteRequest
      wasm: WebAssembly.Module
      globals: Record<string, JsonValue>
      functions: string[]
      binaryFunctions: string[]
      events: boolean
    }
  | { type: 'reply'; id: number; result: HostResult }

export type WorkerResponse =
  | { type: 'invoke'; id: number; name: string; args: JsonValue[]; bytes?: Uint8Array }
  | { type: 'event'; value: JsonValue }
  | { type: 'result'; result: ExecutionResult }
