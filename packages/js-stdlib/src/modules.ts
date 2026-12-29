import {
  prepareSource,
  diagnosticMessage,
  resolveModuleName,
  type ExecuteRequest,
} from '@creatorweave/quickjs-runtime'
import type { JsFileSystem } from './filesystem'

const exportsByName: Record<string, string> = {
  buffer: 'Buffer',
  path: 'basename, delimiter, dirname, extname, format, isAbsolute, join, normalize, parse, posix, relative, resolve, sep',
  process: 'argv, cwd, env, exit, stdin, stdout, stderr',
  fs: 'promises',
  'fs/promises':
    'access, appendFile, mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile',
  util: 'TextDecoder, TextEncoder, format, inspect',
  url: 'URL, URLSearchParams, fileURLToPath, pathToFileURL',
}

function builtins(hasFs: boolean) {
  const sources: Record<string, string> = Object.create(null)
  for (const [name, exports] of Object.entries(exportsByName)) {
    if (!hasFs && (name === 'fs' || name === 'fs/promises')) continue
    const id = 'node:' + name
    sources[id] = `const api = globalThis.jsBuiltins[${JSON.stringify(name)}];
      export default api; export const { ${exports} } = api;`
    sources[name] = `export * from '${id}'; export { default } from '${id}';`
  }
  return sources
}

function fileMeta(filename: string, main: boolean) {
  const url = 'file://' + filename.split('/').map(encodeURIComponent).join('/')
  return { url, filename, dirname: filename.slice(0, filename.lastIndexOf('/')) || '/', main }
}

/** The engine loader is synchronous. Read each relative dependency once before
 * evaluation, without retrying code that might already have performed I/O. */
export async function prepareModules(
  request: ExecuteRequest,
  fs: JsFileSystem | undefined,
  signal: AbortSignal
) {
  signal.throwIfAborted()
  const { filename, code, limits } = request
  const modules = builtins(!!fs)
  const queue = new Set<string>()
  let totalBytes = 0
  function collect(name: string, source: string, main: boolean) {
    const prepared = main
      ? prepareSource(source, request.mode)
      : prepareSource(source, 'module', fileMeta(name, false))
    const { imports, diagnostic } = prepared
    if (diagnostic) {
      const prefix = main && request.mode === 'module-body' ? '' : name + ': '
      throw Object.assign(new Error(prefix + diagnosticMessage(diagnostic)), {
        code: 'JS_PREFLIGHT_FAILED',
      })
    }
    for (const specifier of imports) {
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) continue
      const target = resolveModuleName(name, specifier)
      if (target !== filename) queue.add(target)
    }
    if (!main) modules[name] = prepared.source
  }

  collect(filename, code, true)
  if (fs) {
    for (const name of queue) {
      signal.throwIfAborted()
      if (queue.size > limits.maxHostCalls) throw new Error('Module dependency limit exceeded')
      const source = await fs.readFile(name)
      signal.throwIfAborted()
      totalBytes += new TextEncoder().encode(source).length
      if (totalBytes > limits.maxTransferBytes)
        throw new Error('Module source transfer limit exceeded')
      collect(name, source, false)
    }
  }
  // Keep the original source intact across the worker boundary.
  return { modules, importMeta: fileMeta(filename, true) }
}
