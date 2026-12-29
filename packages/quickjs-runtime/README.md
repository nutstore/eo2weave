# QuickJS runtime

This package executes async JavaScript function bodies and ES modules in an isolated QuickJS VM.
It does not depend on the web app, an agent loop, an extension, or another workspace
package. The caller supplies a compiled WASM module, bindings, execution limits,
and an abort signal. Each execution creates and disposes its own VM; the compiled
WASM module can be reused across concurrent executions.

```ts
import { DEFAULT_LIMITS, executeQuickJs } from '@creatorweave/quickjs-runtime'

const result = await executeQuickJs(
  wasm,
  {
    code: 'return await double(input.value)',
    filename: 'example.js',
    setup: '',
    limits: DEFAULT_LIMITS,
  },
  {
    globals: { input: { value: 21 } },
    functions: { double: async ([value], signal) => Number(value) * 2 },
  },
  new AbortController().signal,
)
// { ok: true, value: 42 }
```

`globals` injects lossless JSON values. `functions` injects async host calls that
receive JSON arguments and a host-owned cancellation signal, and return JSON.
All bindings share the same global namespace. Collisions and `__qjs` names are rejected.
`setup` is caller-owned guest JavaScript evaluated after injection and before
the program. It can build namespaced APIs around the injected calls.
Functions and native host objects cannot be injected as JSON values.
Host failures preserve `code`, `message`, and caller-owned JSON metadata, without
assuming tool names or any application-specific error schema.

The guest has JavaScript built-ins and explicitly supplied bindings. The runtime
does not install DOM, browser/extension APIs, network access, timers, `tools`, or
an application console. Module loading is opt-in. Syntax diagnostics refer to
the caller's source. The host requires standard WebAssembly, AbortController,
TextEncoder, a monotonic `performance.now` clock, and timer APIs; it does not require a browser or Worker.

Limits cover wall time, guest CPU time, VM memory, total and concurrent host calls,
and transfer size. Host waiting does not consume guest CPU time. Execution
returns a structured success or failure, disposes guest handles, and cancels
unfinished host calls on exit. Host functions must observe cancellation where
supported; canceling does not undo side effects.

WASM loading and packaging, Workers and messaging, tool policies, logs, traces,
and application result envelopes belong to consumers. The web adapter in
`web/runtime/quickjs/` owns its asset loading, Worker protocol, and watchdog.

Run `pnpm test:run` and `pnpm typecheck` in this package independently of the web app.

## Execution modes

| `request.mode` | Guest source | Host result |
| --- | --- | --- |
| `body` (default) | Strict async function body. No imports or `import.meta`. | JSON return value, or `null` |
| `module` | ES module with top-level await and exports | `null` after evaluation |
| `module-body` | ES imports plus top-level await and return | JSON return value, or `null` |

`module-body` always evaluates an ES module, even when the code has no imports.
The parser moves top-level static imports to the module scope and keeps the
rest inside a strict async function. This preserves function scope and the
JSON return contract. Both module modes reject HTML-style comments and
`await` as a binding name. Syntax diagnostics and the 1 Mi character limit
refer to the original source, before the host adds `import.meta` fields.

Module modes resolve `./` and `../` from the importing filename. All other
specifiers are exact keys in the caller's source table. The loader never
consults a native filesystem, npm or the network. Hosts may supply compiled
QuickJS extensions through `request.extensions`. Treat those as trusted code.

```ts
const result = await executeQuickJs(
  wasm,
  {
    filename: '/demo/main.mjs',
    mode: 'module-body',
    code: "import { twice } from './lib.mjs'; return twice(21)",
    modules: { '/demo/lib.mjs': 'export const twice = n => n * 2' },
    setup: '',
    limits: DEFAULT_LIMITS,
  },
  { globals: {}, functions: {} },
  signal,
)
// { ok: true, value: 42 }
```

## Binary bindings

A `binaryFunctions` entry receives `(args, bytes, signal)`. The guest calls
`await writeBytes([path], view)` with a JSON array and an optional ArrayBuffer
or typed array. The host receives a copy of the selected bytes. A host reply
may be a Uint8Array or a JSON value. Metadata and bytes share the argument
budget. JSON and binary calls share the same concurrency and call limits.
The final execution value, globals, events and ordinary functions remain JSON.

The optional `@creatorweave/js-stdlib` package builds a guest library and
preloads relative modules through an injected virtual filesystem.

## Scoped sessions

Use `withQuickJsSession` when a host orchestrator must call guest functions multiple
times without copying guest state or restarting the VM:

```ts
import { withQuickJsSession, DEFAULT_LIMITS } from '@creatorweave/quickjs-runtime'

const result = await withQuickJsSession(
  wasm,
  { filename: 'session.js', setup: '', limits: DEFAULT_LIMITS },
  { globals: {}, functions: {} },
  signal,
  async session => {
    await session.evaluate(`
      const values = new Map();
      globalThis.put = (key, value) => { values.set(key, value); return null; };
      globalThis.read = key => values.get(key);
    `);
    await session.call('put', ['answer', 42]);
    return session.call('read', ['answer']);
  },
);
// { ok: true, value: 42 }
```

`evaluate` uses the session's execution mode. Its local variables can survive
through closures installed on guest globals. `call` invokes a named guest
global with JSON arguments in all modes. Both reject on guest errors. The scoped API
converts uncaught errors to the same structured failure as `executeQuickJs`.
Each evaluation is preflighted. Await evaluations sequentially; overlapping calls
are rejected. Await every guest host-call Promise as well.

`session.call(name, args, { timeoutMs })` optionally bounds a single call, including
CPU work and asynchronous waiting. The finite, nonnegative timeout is measured
with a monotonic clock. Zero allows one immediate evaluation without asynchronous
waiting (the shared CPU limit still applies). A timeout returns `JS_CALL_TIMEOUT`,
aborts the host cancellation signal, and permanently cancels the session. Catching
the rejection does not make the VM reusable: pending guest continuations must not
run alongside later calls. A successful call clears its timer. The overall session
deadline and external cancellation still apply.

The callback owns orchestration. Use `session.signal` for host waits so that they
observe cancellation and the shared wall-clock deadline. CPU and host-call budgets
are cumulative across all evaluations, and the wall clock includes time between
calls. Memory stays in one VM. Scope exit aborts unfinished host calls and destroys
the VM even when the host callback throws. Escaped session references cannot be
used after scope exit. The host callback must cooperate with cancellation; the
runtime cannot forcibly terminate arbitrary host JavaScript.

`executeQuickJs` uses this same implementation for a single evaluation. Neither API
contains behavior-tree, workflow, browser, or application-specific logic.
