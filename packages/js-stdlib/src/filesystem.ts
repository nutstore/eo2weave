import type { BinaryFunction, JsonValue } from '@creatorweave/quickjs-runtime'

interface EntryType {
  isFile: boolean
  isDirectory: boolean
  isSymbolicLink: boolean
}

/** Structural subset of a POSIX VFS. The host owns path and permission checks. */
export interface JsFileSystem {
  resolvePath(base: string, path: string): string
  readFile(path: string): Promise<string>
  readFileBuffer(path: string): Promise<Uint8Array>
  writeFile(path: string, content: string | Uint8Array, encoding?: 'binary'): Promise<void>
  appendFile(path: string, content: string | Uint8Array, encoding?: 'binary'): Promise<void>
  stat(path: string): Promise<EntryType & { mode: number; size: number; mtime: Date }>
  readdir(path: string): Promise<string[]>
  readdirWithFileTypes?(path: string): Promise<Array<EntryType & { name: string }>>
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>
  rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
  mv(path: string, destination: string): Promise<void>
}

export function bindFileSystem(fs: JsFileSystem, cwd: string): BinaryFunction {
  const resolve = (path: JsonValue) => {
    if (typeof path !== 'string' || !path || path.includes('\0'))
      throw new TypeError('Expected a nonempty file path')
    return fs.resolvePath(cwd, path)
  }

  // Only these operations may be dispatched. Do not index the host filesystem
  // with an arbitrary method name supplied by the guest.
  return async ([method, path, option, force], bytes, signal) => {
    signal.throwIfAborted()
    const filename = resolve(path)
    try {
      switch (method) {
        case 'readFile':
          return await fs.readFileBuffer(filename)
        case 'writeFile':
        case 'appendFile':
          if (bytes) await fs[method](filename, bytes, 'binary')
          else if (typeof option === 'string') await fs[method](filename, option)
          else throw new TypeError('Expected file content')
          break
        case 'readdir':
          if (!option) return await fs.readdir(filename)
          if (!fs.readdirWithFileTypes) throw new Error('Directory entry types unavailable')
          return (await fs.readdirWithFileTypes(filename)).map((entry) => ({ ...entry }))
        case 'stat': {
          const { mtime, ...stat } = await fs.stat(filename)
          return { ...stat, mtimeMs: mtime.getTime() }
        }
        case 'mkdir':
          await fs.mkdir(filename, { recursive: option === true })
          break
        case 'rm':
          await fs.rm(filename, { recursive: option === true, force: force === true })
          break
        case 'rename':
          await fs.mv(filename, resolve(option))
          break
        default:
          throw new Error('Unsupported filesystem operation')
      }
      return null
    } catch (error) {
      if (error instanceof Error && !('code' in error)) {
        const code = /^(E[A-Z]+)\b/.exec(error.message)?.[1]
        if (code) throw Object.assign(new Error(error.message), { code, path: filename })
      }
      throw error
    }
  }
}
