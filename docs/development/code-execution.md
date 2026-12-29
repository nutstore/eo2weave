# Code execution

Tools return data, code selects its output, and the caller owns presentation.
`read_image` and `run_code` never enqueue conversation messages or modify model
context. The same execution result can be consumed by the Agent or a WebMCP
workflow without assuming either caller has a conversation.

## Tool composition and the JSON contract

`run_code` accepts required nonempty `purpose` and `code` strings. Direct tools
remain available. Code composes the current caller's capabilities using
`await tools.name(args)` or bracket access for names containing punctuation.
It cannot invoke itself. Nested calls recheck availability, capability scope,
Plan/Act policy, schemas and execution hooks through `services/tool-invocation.ts`.
Successful V2 envelopes yield their `data`; other JSON is parsed and plain text
stays a string. Ordinary tool failures reject with `code` and `toolName`.

`services/code-execution.ts` constructs a portable execution result:

```ts
type OutputPart =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
type RunResult =
  | { ok: true; value: JsonValue; output: OutputPart[] }
  | { ok: false; error: { code: string; message: string; [key: string]: JsonValue }; output: OutputPart[] }
```

The internal tool returns a V2 envelope with UI-only `meta.calls`. A successful
call carries the RunResult in `data`. Script failure, timeout or cancellation
produces an error envelope with previously accepted output in `contentParts`.
Transport, authorization and argument errors still reject. The portable contract and
`CODE_RUN_RESULT_SCHEMA` live in `@creatorweave/shared/code-output`.

`return` selects `value`; no return becomes null. `text(value)`, `image(value)` and
`console.log/info/warn/error/debug` synchronously append to the invocation's
`output`. `output.forward(child.output)` explicitly forwards another result's
output. Calling a tool, returning a nested result or receiving an envelope with
`contentParts` does not implicitly forward media. Output order is emission order;
code can await parallel calls and then emit in its chosen order.

```js
const images = await Promise.all([
  tools.read_image({ path: 'photos/first.png' }),
  tools.read_image({ path: 'photos/second.png' }),
])
text('Compare these two images')
for (const result of images) image(result)
return { count: images.length }
```

Output is limited to 1000 parts and 6 MiB of serialized UTF-8 JSON. These limits
include text, media and JSON overhead. Exceeding them produces `JS_OUTPUT_LIMIT`
and retains earlier output. The complete RunResult has an 8 MiB transfer limit;
an oversized value produces `JS_RESULT_LIMIT` while keeping accepted output.
Text output does not consume the asynchronous host-call quota. Arguments, values
and output must be lossless JSON; functions, cycles, BigInt, non-finite numbers
and native objects are rejected. Await all work that must complete: unfinished
host calls are canceled on exit and may already have performed side effects.
Programs are never automatically retried.

## Shared JavaScript environment

`run_code` and the browser Bash command `js-exec` use the same standard library.
Each invocation creates a fresh QuickJS VM. A Skill can ship a regular
`SKILL.md` and a `scripts/` directory. No command registration is required.

For example, save this ES module as `/skills/user/demo/scripts/main.mjs`.

```js
import fs from 'node:fs/promises'
import path from 'node:path'

const [name] = process.argv.slice(2)
const data = await fs.readFile(0)
const destination = path.resolve(name)
await fs.writeFile(destination, data)
console.log(JSON.stringify({ destination, bytes: data.length }))
```

Run the script in Bash, then read back its output with inline JavaScript.

```bash
printf '你好' | js-exec /skills/user/demo/scripts/main.mjs message.txt
js-exec -c 'import fs from "node:fs/promises"; console.log(await fs.readFile("message.txt", "utf8"))'
```

`js-exec [-m] (-c <code> | <script> | -) [args...]` always uses ES modules.
Omitting the script or using `-` consumes stdin as source. Otherwise stdin is
available through `process.stdin` or `fs.readFile(0)`. Use `process.stdout.write`
for raw bytes, `console.error` for stderr and `process.exitCode` for status.
The shell supplies its cwd and exported environment. The command has no
`tools`, `agent` or access to the browser's DOM.

Both commands use ES module syntax, with or without imports. Use `//` and
`/* ... */` for comments. HTML-style comments and bindings named `await`
are syntax errors. In `run_code`, put static imports at the top level and
use `return` to send a JSON value back to the agent. The rest of the code
runs in a strict async function, so top-level `await` and the existing
output helpers work together.

```js
import { readFile } from 'node:fs/promises'
const data = await readFile('message.txt')
text(data.toString('utf8'))
return { bytes: data.length }
```

- `node:fs/promises` and `node:fs`'s `promises` share the shell VFS. The
  `run_code` adapter exposes them only when the caller has automatic Bash
  access. Persistent writes obey Plan mode, delegated-agent restrictions and
  workspace mounts. Direct conversations retain their own storage scope.
- Relative module imports resolve from the importing file. Use the full
  filename, including its extension. Literal dynamic imports and re-exports
  are preloaded before execution. A computed specifier can only reach an
  already supplied module. Use `new URL('./data.bin', import.meta.url)` for
  files shipped with a script. Other relative file paths start at `process.cwd()`.
- The library includes POSIX `node:path`, `node:buffer`, `node:process`,
  `node:util`, `node:url`, `TextEncoder`, `TextDecoder`, `URL` and `Headers`.
  Bundle third-party dependencies ahead of time. CommonJS `require`, npm
  resolution, synchronous filesystem calls, child processes, TypeScript and
  JSX are unavailable.
- File bytes travel separately from JSON arguments. A read without an encoding
  returns a Buffer. Convert it to a string or select JSON fields before
  returning a value from `run_code`. Await all writes before exiting.

### WebAssembly

Both adapters run bounded wasm32 libraries in a separate Worker. Put the
binary next to the Skill's `.mjs` entry point. The same script works from
any working directory because the URL resolves relative to the module.
For a module exporting a numeric `add` function and a memory named `memory`,
the following code calls the function and copies a byte range.

```js
import fs from 'node:fs/promises'
const bytes = await fs.readFile(new URL('./math.wasm', import.meta.url))
const { instance } = await WebAssembly.instantiate(bytes)
const { add, memory } = instance.exports
console.log(await add(20, 22))
await memory.write(0, Buffer.from('abc'))
console.log(Buffer.from(await memory.read(0, 3)).toString())
```

Exported functions and memory operations are **asynchronous**. Functions accept
numbers and may return one finite number or no value. Memory offsets refer to
the module's own address space. Use a buffer allocated or reserved by the
module for real data. Modules must declare maximum sizes for memory and
function tables. The combined declared space and binary sizes per execution
must fit the memory budget. A separate watchdog bounds time spent waiting
for WASM operations. The Worker is terminated when execution ends.

#### Rust libraries using WASI Preview 1

Build the library as a `cdylib` for `wasm32-wasip1` and give the linker
a memory maximum. For example, this command reserves up to 48 MiB for
linear memory, leaving space for the binary and table in the default 64 MiB
budget. Keep the binary below the 8 MiB transfer limit.

```bash
rustup target add wasm32-wasip1
RUSTFLAGS="-C link-arg=--max-memory=50331648" cargo build --release --target wasm32-wasip1
```

Call `await WebAssembly.instantiate(bytes)` without an import object.
The Worker supplies these `wasi_snapshot_preview1` functions to libraries
that export their linear memory as `memory`.

| Import | Behavior |
| --- | --- |
| `clock_time_get` | Realtime and monotonic clocks in nanoseconds |
| `random_get` | Random bytes from Web Crypto |
| `environ_sizes_get`, `environ_get` | Empty environment. Read CLI parameters and exported shell variables in the entry script. |
| `fd_write` | Writes to stdout and stderr only. The normal output limits apply. |
| `proc_exit` | Ends the call and reports the exit status to `js-exec` |

Replayable `run_code` scripts reject modules importing clocks or randomness.
Keep filesystem access in the `.mjs` entry point via `node:fs/promises` and
pass buffers to the library through its exported memory. The Worker rejects
other imports, including WASI filesystem and socket APIs, before running
the module. Arbitrary JavaScript callbacks, synchronous memory views and
general wasm-bindgen glue remain unsupported.

### Network access

The default environment has no `fetch`. A host can supply an `authorizedFetch`
adapter that checks each destination and method, controls redirects, bounds
response sizes and keeps credentials outside the VM. The shell adapter can
forward a configured shell fetch capability with redirects disabled and text
request bodies. Installing a Skill grants no connection to a desktop client.
Existing `web_fetch` policy continues to apply to that tool.

## Images and consumer presentation

`read_image` returns `{type:'image', data, mimeType, path, width, height}`. It uses
the existing VFS permissions and image normalization limits: 10 MiB source,
20 million decoded pixels, 4096-pixel edge and 4 MiB normalized binary data.
There is no dependency on provider capabilities, OCR or handoff callbacks.
`page_screenshot` exposes bytes through `result.image`. MCP `call_tool` retains
`content`, resource blocks and `structuredContent`, including mixed text/images.
Untrusted external text keeps its existing security wrapper.

`image()` accepts an image block, raw base64 or an inline base64 data URL. It
checks the base64 shape and image signature and derives MIME for PNG, JPEG,
GIF or WebP; it rejects remote URLs. Inline bytes make the result portable for
external callers without access to CreatorWeave's OPFS. Reference-based transport
can be introduced later only with an explicit resource-access contract.

The Agent adapter projects only top-level run_code output, direct read_image data
or explicitly declared envelope contentParts into multimodal tool results. It
removes image bytes from text presentation and truncates the combined textual
output against the context budget. A text-only model receives an image omission
marker; OCR requires a separate explicit tool call. Text/image order survives
message persistence and replay. UI traces and direct image preview data stay in `Message.displayContent` and
are excluded from model context. Historical deferred-context and read-image
handoff metadata remains readable; new executions produce neither.

WebMCP receives ordinary JSON. Its workflow's `run` return is validated against
that step's outputSchema. Nested output is never appended to the return object or
caller context. For a workflow returning a count, select the value explicitly:

```js
const result = await tools.run_code({
  purpose: 'Inspect the selected image',
  code: 'const imageData = await tools.read_image({path:"photos/first.png"}); image(imageData); return 1',
})
if (!result.ok) throw new Error(result.error.message)
return { count: result.value }
```

If the workflow instead returns the entire RunResult, its outputSchema must
allow that contract. The external caller decides whether to render or incorporate
its `output`. Public workspace capabilities use an explicit allowlist, enforced
again for nested calls. Agent questions, delegation, mode switching, subagent
management and conversation search are not exposed. Shared invocation has no
conversation writes; Agent-specific elicitation and file-change observations
are installed by the Agent consumer only.

## Generic runtime

`web/runtime/quickjs/client.ts` exports `executeCode(request, bindings, signal)`.
It has no dependencies on agent tools, conversations, OPFS or WebMCP. Callers
provide JSON `globals`, asynchronous host `functions`, optional `binaryFunctions`, a synchronous
JSON `onEvent` sink and a trusted `setup` script. Events carry invocation-local
data; the runtime has no media or conversation semantics. One Worker and VM
serve one execution. Compiled WASM is cached and cloned; mutable VM state is
never reused. Late events after completion are ignored by the client.

```ts
const result = await executeCode(
  { code: 'return await double(input)', filename: 'example.js', setup: '', limits: DEFAULT_LIMITS },
  { globals: { input: 21 }, functions: { double: async ([value]) => Number(value) * 2 } },
  abortController.signal,
)
```

The low-level default mode (`body`) rejects module access and injects no
filesystem, network, DOM or timers. The shared adapter in
`web/runtime/js/execute.ts` always uses `module-body` for `run_code` and
`module` for `js-exec`. For `module-body`, the parser moves top-level static
imports outside the async function and exports its result. Syntax diagnostics
and the source length limit apply to the submitted code. The host preloads a
bounded table of sources through the VFS before running the program.
Default limits are 10 seconds of guest CPU,
10 minutes elapsed time, 64 MiB memory, 200 host calls, 16 concurrent calls and
8 MiB per transfer. Host waiting does not consume the CPU budget. A main-thread
watchdog terminates an unresponsive Worker and cancels host work via AbortSignal;
it cannot undo external side effects. WebMCP workflows retain their own shorter
55-second elapsed and 1-second CPU limits.

During dev and build, `web/scripts/copy-quickjs.mjs` copies the pinned
`quickjs-wasi` engine, encoding, URL and headers extensions and builds the
standard library into `web/public/assets/quickjs/`. Run that script again
after editing guest code during a dev session. No CDN is required.
