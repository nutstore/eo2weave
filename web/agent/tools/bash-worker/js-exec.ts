import { DEFAULT_LIMITS, executeQuickJs, type JsonValue } from '@creatorweave/quickjs-runtime'
import type { Command, ExecResult } from 'just-bash/browser'
import { executeJavaScript } from '@/runtime/js/execute'
import { loadQuickJs } from '@/runtime/quickjs/assets'
import { bytesToLatin1String, latin1StringToBytes, utf8Decode, utf8Encode } from './bridge-shared'

const usage = 'Usage: js-exec [-m] (-c <code> | <script.js> | -) [args...]\n'

/** A pipeline carries bytes. Keep text as Unicode until binary output joins it. */
function commandOutput() {
  const result: ExecResult = { stdout: '', stderr: '', exitCode: 0 }
  let total = 0
  function onEvent(event: JsonValue) {
    if (!event || typeof event !== 'object' || Array.isArray(event))
      throw new TypeError('Invalid script output')
    if (typeof event.exitCode === 'number' && Number.isInteger(event.exitCode)) {
      result.exitCode = event.exitCode & 255
      return
    }
    const { stream, data, binary } = event
    if ((stream !== 'stdout' && stream !== 'stderr') || typeof data !== 'string')
      throw new TypeError('Invalid script output')
    total += binary ? data.length : utf8Encode(data).byteLength
    if (total > DEFAULT_LIMITS.maxTransferBytes) throw new Error('Script output limit exceeded')
    if (stream === 'stderr') {
      result.stderr += binary ? utf8Decode(latin1StringToBytes(data)) : data
    } else if (binary || result.stdoutKind === 'bytes') {
      if (result.stdoutKind !== 'bytes') {
        result.stdout = bytesToLatin1String(utf8Encode(result.stdout))
        result.stdoutKind = 'bytes'
      }
      result.stdout += binary ? data : bytesToLatin1String(utf8Encode(data))
    } else {
      result.stdout += data
    }
  }
  return { result, onEvent }
}

export const executeJsCommand: Command['execute'] = async (args, ctx) => {
  const { result, onEvent } = commandOutput()
  try {
    if (typeof ctx.stdin !== 'string') throw new TypeError('Expected a Bash byte string')
    let index = args[0] === '-m' || args[0] === '--module' ? 1 : 0
    const literal = args[index] === '--'
    if (literal) index++
    const entry = args[index++] ?? '-'
    if (!literal && (entry === '--help' || entry === '-h')) return { ...result, stdout: usage }
    const inline = !literal && entry === '-c'
    const fromStdin = !literal && entry === '-'
    if (
      (inline && args[index] === undefined) ||
      (!literal && !inline && !fromStdin && entry.startsWith('-'))
    )
      return { ...result, stderr: usage, exitCode: 2 }

    const filename = ctx.fs.resolvePath(ctx.cwd, inline || fromStdin ? '[eval].mjs' : entry)
    const code = inline
      ? args[index++]
      : fromStdin
        ? utf8Decode(latin1StringToBytes(ctx.stdin))
        : await ctx.fs.readFile(filename)
    const authorizedFetch = ctx.fetch
    const execution = await executeJavaScript(
      { code, filename, mode: 'module', setup: '', limits: DEFAULT_LIMITS },
      {
        fs: ctx.fs,
        // Inherit only an explicitly configured shell network capability.
        authorizedFetch:
          authorizedFetch &&
          ((url, { method, headers, body }) => {
            if (body instanceof Uint8Array)
              throw new TypeError('This shell accepts text request bodies only')
            return authorizedFetch(url, { method, headers, body, followRedirects: false })
          }),
        cwd: ctx.cwd,
        argv: ['js-exec', inline || fromStdin ? entry : filename, ...args.slice(index)],
        env: ctx.exportedEnv,
        stdin: fromStdin ? '' : ctx.stdin,
      },
      { globals: {}, functions: {}, onEvent },
      ctx.signal ?? new AbortController().signal,
      async (request, bindings, signal) =>
        executeQuickJs(await loadQuickJs(), request, bindings, signal)
    )
    if (!execution.ok && execution.error.code !== 'JS_PROCESS_EXIT')
      throw new Error(execution.error.message)
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ...result, stderr: result.stderr + `js-exec: ${message}\n`, exitCode: 1 }
  }
}
