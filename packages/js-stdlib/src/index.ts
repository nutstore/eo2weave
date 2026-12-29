import type { ExecuteRequest, RuntimeBindings } from '@creatorweave/quickjs-runtime'
import { bindFileSystem, type JsFileSystem } from './filesystem'
import { prepareModules } from './modules'
import { bindFetch, type AuthorizedFetch } from './network'

export type { AuthorizedFetch } from './network'

export type { JsFileSystem } from './filesystem'

export interface JsEnvironment {
  cwd: string
  argv?: string[]
  env?: Record<string, string>
  /** Byte-preserving Latin-1 string, as in a just-bash pipeline. */
  stdin?: string
  fs?: JsFileSystem
  authorizedFetch?: AuthorizedFetch
}

export interface StandardLibrary {
  setup: string
  extensions: NonNullable<ExecuteRequest['extensions']>
}

/** Produce a serializable request and invocation-local host bindings for either executor. */
export async function prepareJavaScript(
  library: StandardLibrary,
  request: ExecuteRequest & { mode: 'module' | 'module-body' },
  bindings: RuntimeBindings,
  environment: JsEnvironment,
  signal: AbortSignal
) {
  const { cwd, fs, argv = [], env = {}, stdin = '' } = environment
  const program = await prepareModules(request, fs, signal)
  return {
    request: {
      ...request,
      ...program,
      extensions: library.extensions,
      setup: library.setup + '\n' + request.setup,
    },
    bindings: {
      ...bindings,
      globals: {
        ...bindings.globals,
        jsEnvironment: { cwd, argv, env, stdin, shell: request.mode === 'module' },
      },
      binaryFunctions: {
        ...bindings.binaryFunctions,
        ...(environment.authorizedFetch
          ? { jsFetch: bindFetch(environment.authorizedFetch, request.limits.maxTransferBytes) }
          : {}),
        ...(fs ? { jsFs: bindFileSystem(fs, cwd) } : {}),
      },
    } satisfies RuntimeBindings,
  }
}
