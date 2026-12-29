# JavaScript standard library for QuickJS

This package prepares ES modules for `@creatorweave/quickjs-runtime`.
It has no dependency on the web application. The host supplies the compiled
QuickJS engine, guest library, execution limits and any I/O capabilities.

## Host integration

Use `buildStandardLibrary()` from `@creatorweave/js-stdlib/build` at build
time. Serve its output as a script alongside the `encoding.so`, `url.so`
and `headers.so` extensions from the same quickjs-wasi version as the engine.
Compile each extension with the host's WebAssembly API and supply it as
`{ name, wasm }`, using the basename without the suffix. These assets may
be cached across invocations.

```ts
import { prepareJavaScript } from '@creatorweave/js-stdlib'
import { DEFAULT_LIMITS, executeQuickJs } from '@creatorweave/quickjs-runtime'

const program = await prepareJavaScript(
  { setup: guestLibrarySource, extensions },
  {
    mode: 'module-body',
    filename: '/workspace/main.mjs',
    code: `import path from 'node:path'
      return path.resolve('out', 'result.json')`,
    setup: '',
    limits: DEFAULT_LIMITS,
  },
  { globals: {}, functions: {} },
  { cwd: '/workspace' },
  signal,
)
const result = await executeQuickJs(engine, program.request, program.bindings, signal)
// { ok: true, value: '/workspace/out/result.json' }
```

Use an absolute POSIX filename. Both modes use ES module syntax even when
there are no imports. `module-body` accepts a top-level JSON return.
In this mode the host can define `text` and `console` in its setup script.
For CLI programs use `module`, supply `argv`, `env` and a byte-preserving
Latin-1 stdin string, and collect `onEvent` messages for stdout, stderr and
exit status. Each invocation must have its own bindings and cancellation scope.

## Capabilities

- The guest has Buffer, POSIX path, process, URL, encoding and basic util
  helpers. Both `node:` and bare built-in names work.
- Supply `fs: JsFileSystem` for `node:fs/promises`, `node:fs`'s `promises`
  and relative modules. The host VFS enforces path and access policy.
  Static imports, re-exports and literal dynamic imports are collected before
  execution. The graph is capped by `maxHostCalls` files and
  `maxTransferBytes` total dependency bytes.
- Supply `authorizedFetch` only when the host can authorize requests and
  control redirects, credentials and response sizes. No network access is
  provided by default.
- A host can expose an asynchronous WASM adapter through the `jsWasm` binary
  binding. The web implementation owns the disposable Worker, its limits
  and a subset of WASI Preview 1 for bounded wasm32 libraries.

The guest APIs cover the subset described in
[Code execution](../../docs/development/code-execution.md).
Run `pnpm typecheck` and `pnpm test:run` in this directory to check the host
adapters and the bundled guest code against the real engine.
