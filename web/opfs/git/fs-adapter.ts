/**
 * OPFS-backed `fs` implementation for isomorphic-git.
 *
 * isomorphic-git binds every function on `fs.promises` and relies on Node-style
 * error codes to tell "this path does not exist" (a normal probe) from a real
 * failure: `ENOENT` / `ENOTDIR` / `EISDIR` / `EEXIST` / `ENOTEMPTY`. OPFS throws
 * a DOMException that carries only a `name` and no `code`, so every error
 * crossing this boundary is translated here. Without that translation a
 * missing `.git/HEAD` looks like a crash instead of a probe.
 *
 * OPFS has no symlinks, so `readlink` / `symlink` are intentionally omitted —
 * isomorphic-git only calls them for symlink entries, which cannot exist here.
 */

import type { PromiseFsClient } from 'isomorphic-git'

type OpfsEntry =
  | { kind: 'file'; handle: FileSystemFileHandle }
  | { kind: 'directory'; handle: FileSystemDirectoryHandle }

type NodeError = Error & { code: string }

function nodeError(code: string, message: string): NodeError {
  const error = new Error(message) as NodeError
  error.code = code
  return error
}

/** DOMException name → Node fs error code. */
const NODE_CODE_BY_NAME: Record<string, string> = {
  NotFoundError: 'ENOENT',
  InvalidModificationError: 'ENOTEMPTY',
  NoModificationAllowedError: 'EACCES',
  NotAllowedError: 'EACCES',
  SecurityError: 'EACCES',
  QuotaExceededError: 'ENOSPC',
}

function errorName(error: unknown): string {
  if (error && typeof error === 'object' && 'name' in error) {
    return String((error as { name: unknown }).name)
  }
  return ''
}

/**
 * Translate an OPFS error into a Node-style one.
 *
 * `fallbackCode` exists because `TypeMismatchError` is ambiguous: reading a
 * directory as a file means EISDIR, but walking through a file means ENOTDIR.
 * The caller knows which one it asked for.
 */
function translate(error: unknown, fallbackCode: string, path: string): NodeError {
  if (error instanceof Error && typeof (error as NodeError).code === 'string') {
    return error as NodeError
  }
  const name = errorName(error)
  const code = NODE_CODE_BY_NAME[name] ?? fallbackCode
  const message = error instanceof Error ? error.message : String(error)
  return nodeError(code, `${code}: ${path} (${message})`)
}

/**
 * `FileSystemDirectoryHandle` in this TypeScript DOM lib has no async-iterator
 * methods, although every browser that ships OPFS has them. Narrow the cast to
 * one place so callers do not each repeat it.
 */
interface IterableDirectoryHandle extends FileSystemDirectoryHandle {
  keys(): AsyncIterableIterator<string>
}

export async function listDirectoryNames(dir: FileSystemDirectoryHandle): Promise<string[]> {
  const names: string[] = []
  for await (const name of (dir as unknown as IterableDirectoryHandle).keys()) {
    names.push(name)
  }
  return names
}

function segmentsOf(path: string): string[] {
  const parts = String(path)
    .replace(/\\/g, '/')
    .split('/')
    .filter((part) => part && part !== '.')
  if (parts.some((part) => part === '..')) {
    throw nodeError('EINVAL', `EINVAL: path traversal is not allowed: ${path}`)
  }
  return parts
}

async function directoryAt(
  root: FileSystemDirectoryHandle,
  segments: string[]
): Promise<FileSystemDirectoryHandle> {
  let current = root
  for (const segment of segments) {
    try {
      current = await current.getDirectoryHandle(segment)
    } catch (error) {
      // A file where a directory was expected is ENOTDIR, not ENOENT.
      throw translate(error, 'ENOTDIR', segments.join('/'))
    }
  }
  return current
}

async function locate(root: FileSystemDirectoryHandle, path: string): Promise<OpfsEntry> {
  const segments = segmentsOf(path)
  if (segments.length === 0) return { kind: 'directory', handle: root }
  const parent = await directoryAt(root, segments.slice(0, -1))
  const name = segments[segments.length - 1]
  try {
    return { kind: 'directory', handle: await parent.getDirectoryHandle(name) }
  } catch (error) {
    if (errorName(error) !== 'TypeMismatchError' && errorName(error) !== 'NotFoundError') {
      throw translate(error, 'ENOENT', path)
    }
    if (errorName(error) === 'TypeMismatchError') {
      // The entry exists and is a file.
      return { kind: 'file', handle: await parent.getFileHandle(name) }
    }
  }
  try {
    return { kind: 'file', handle: await parent.getFileHandle(name) }
  } catch (error) {
    throw translate(error, 'ENOENT', path)
  }
}

function makeStat(kind: 'file' | 'directory', size: number, mtimeMs: number) {
  return {
    isFile: () => kind === 'file',
    isDirectory: () => kind === 'directory',
    isSymbolicLink: () => false,
    size,
    mtimeMs,
    ctimeMs: mtimeMs,
    mode: kind === 'file' ? 0o100644 : 0o040000,
  }
}

async function statPath(root: FileSystemDirectoryHandle, path: string) {
  const entry = await locate(root, path)
  if (entry.kind === 'directory') {
    // OPFS directory handles expose no mtime; a stable value is enough —
    // isomorphic-git only uses it to decide whether a workdir file changed.
    return makeStat('directory', 0, 0)
  }
  const file = await entry.handle.getFile()
  return makeStat('file', file.size, file.lastModified)
}

function encodingOf(options: unknown): string | undefined {
  if (typeof options === 'string') return options
  if (options && typeof options === 'object' && 'encoding' in options) {
    const value = (options as { encoding?: unknown }).encoding
    return typeof value === 'string' ? value : undefined
  }
  return undefined
}

/**
 * Build a `fs` client rooted at `root` (the workspace `files/` directory).
 *
 * isomorphic-git joins the `dir` argument with every relative path, so passing
 * `dir: 'my-app'` makes this adapter see paths like `my-app/.git/config`.
 */
export function makeOpfsFs(root: FileSystemDirectoryHandle): PromiseFsClient {
  return {
    promises: {
      async readFile(path: string, options?: unknown): Promise<Uint8Array | string> {
        const entry = await locate(root, path)
        if (entry.kind === 'directory') {
          throw nodeError('EISDIR', `EISDIR: illegal operation on a directory, read '${path}'`)
        }
        const bytes = new Uint8Array(await (await entry.handle.getFile()).arrayBuffer())
        const encoding = encodingOf(options)
        if (encoding === 'utf8' || encoding === 'utf-8') {
          return new TextDecoder().decode(bytes)
        }
        return bytes
      },

      async writeFile(path: string, data: Uint8Array | ArrayBuffer | string): Promise<void> {
        const segments = segmentsOf(path)
        if (segments.length === 0)
          throw nodeError('EISDIR', `EISDIR: cannot write to a directory: '${path}'`)
        const parent = await directoryAt(root, segments.slice(0, -1))
        const name = segments[segments.length - 1]
        let handle: FileSystemFileHandle
        try {
          handle = await parent.getFileHandle(name, { create: true })
        } catch (error) {
          throw translate(error, 'ENOENT', path)
        }
        const writable = await handle.createWritable()
        try {
          await writable.write(data as unknown as FileSystemWriteChunkType)
        } catch (error) {
          // A failed write must not commit whatever made it into the stream:
          // close() flushes it, abort() drops it. (Quota errors and a closed
          // disk both surface here, and both would otherwise leave a truncated
          // loose object or pack behind.)
          await writable.abort().catch(() => {})
          throw error
        }
        await writable.close()
      },

      async unlink(path: string): Promise<void> {
        const segments = segmentsOf(path)
        const parent = await directoryAt(root, segments.slice(0, -1))
        try {
          await parent.removeEntry(segments[segments.length - 1])
        } catch (error) {
          throw translate(error, 'ENOENT', path)
        }
      },

      async readdir(path: string): Promise<string[]> {
        const entry = await locate(root, path)
        if (entry.kind === 'file') {
          throw nodeError('ENOTDIR', `ENOTDIR: not a directory, scandir '${path}'`)
        }
        return listDirectoryNames(entry.handle as FileSystemDirectoryHandle)
      },

      async mkdir(path: string): Promise<void> {
        const segments = segmentsOf(path)
        if (segments.length === 0) return
        const parent = await directoryAt(root, segments.slice(0, -1))
        const name = segments[segments.length - 1]
        try {
          await parent.getDirectoryHandle(name)
          throw nodeError('EEXIST', `EEXIST: file already exists, mkdir '${path}'`)
        } catch (error) {
          if ((error as NodeError).code === 'EEXIST') throw error
          if (errorName(error) === 'TypeMismatchError') {
            throw nodeError('EEXIST', `EEXIST: file already exists, mkdir '${path}'`)
          }
          if (errorName(error) !== 'NotFoundError') throw translate(error, 'ENOENT', path)
        }
        try {
          await parent.getDirectoryHandle(name, { create: true })
        } catch (error) {
          throw translate(error, 'ENOENT', path)
        }
      },

      async rmdir(path: string): Promise<void> {
        const segments = segmentsOf(path)
        if (segments.length === 0)
          throw nodeError('EINVAL', `EINVAL: cannot remove the root directory`)
        const parent = await directoryAt(root, segments.slice(0, -1))
        try {
          await parent.removeEntry(segments[segments.length - 1])
        } catch (error) {
          throw translate(error, 'ENOENT', path)
        }
      },

      async stat(path: string) {
        return statPath(root, path)
      },

      async lstat(path: string) {
        // OPFS has no symlinks, so lstat is stat.
        return statPath(root, path)
      },

      // isomorphic-git binds every name in its `commands` list unconditionally,
      // so these two must exist even though OPFS has no symlinks. They only get
      // called for a symlink tree entry, which cannot occur here.
      async readlink(path: string): Promise<string> {
        throw nodeError('EINVAL', `EINVAL: OPFS has no symbolic links: '${path}'`)
      },

      async symlink(_target: string, path: string): Promise<void> {
        throw nodeError('ENOSYS', `ENOSYS: OPFS has no symbolic links: '${path}'`)
      },
    },
  }
}
