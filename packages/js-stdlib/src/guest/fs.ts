import { Buffer } from 'buffer'

type Options = BufferEncoding | { encoding?: BufferEncoding | null }
type FilePath = string | URL
type Entry = { isFile: boolean; isDirectory: boolean; isSymbolicLink: boolean }
type Stat = Entry & { size: number; mode: number; mtimeMs: number }

declare function jsFs<T>(args: unknown[], data?: Uint8Array): Promise<T>

export function fileURLToPath(value: string | URL) {
  const url = new URL(String(value))
  if (url.protocol !== 'file:' || url.host) throw new TypeError('Expected a local file URL')
  return decodeURIComponent(url.pathname)
}

function filename(path: FilePath) {
  return path instanceof URL ? fileURLToPath(path) : path
}

function encoding(options?: Options) {
  return typeof options === 'string' ? options : options?.encoding
}

function entryType(entry: Entry) {
  return {
    isFile: () => entry.isFile,
    isDirectory: () => entry.isDirectory,
    isSymbolicLink: () => entry.isSymbolicLink,
  }
}

export function createFs(readStdin: () => Buffer) {
  const write =
    (method: 'writeFile' | 'appendFile') =>
    async (path: FilePath, data: string | Uint8Array, options?: Options) => {
      const enc = encoding(options) ?? 'utf8'
      // The VFS implements append as read + write. Always append bytes so a
      // text suffix never causes the existing binary prefix to be decoded.
      if (method === 'writeFile' && typeof data === 'string' && /^utf-?8$/i.test(enc))
        await jsFs([method, filename(path), data])
      else
        await jsFs(
          [method, filename(path)],
          typeof data === 'string' ? Buffer.from(data, enc) : data
        )
    }

  return {
    async readFile(path: FilePath | 0, options?: Options) {
      const raw = path === 0 ? readStdin() : await jsFs<Uint8Array>(['readFile', filename(path)])
      const data = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
      const enc = encoding(options)
      return enc ? data.toString(enc) : data
    },
    writeFile: write('writeFile'),
    appendFile: write('appendFile'),
    async readdir(path: FilePath, options?: { withFileTypes?: boolean }) {
      const name = filename(path)
      if (!options?.withFileTypes) return jsFs<string[]>(['readdir', name])
      const entries = await jsFs<(Entry & { name: string })[]>(['readdir', name, true])
      return entries.map((entry) => ({ name: entry.name, ...entryType(entry) }))
    },
    async stat(path: FilePath) {
      const stat = await jsFs<Stat>(['stat', filename(path)])
      return { ...stat, mtime: new Date(stat.mtimeMs), ...entryType(stat) }
    },
    async mkdir(path: FilePath, options?: { recursive?: boolean }) {
      await jsFs(['mkdir', filename(path), !!options?.recursive])
    },
    async rm(path: FilePath, options?: { recursive?: boolean; force?: boolean }) {
      await jsFs(['rm', filename(path), !!options?.recursive, !!options?.force])
    },
    async unlink(path: FilePath) {
      await jsFs(['rm', filename(path)])
    },
    async rename(path: FilePath, destination: FilePath) {
      await jsFs(['rename', filename(path), filename(destination)])
    },
    async access(path: FilePath) {
      await jsFs(['stat', filename(path)])
    },
  }
}
