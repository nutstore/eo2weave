/**
 * In-memory stand-in for the OPFS handle surface the adapter touches:
 * getDirectoryHandle / getFileHandle / removeEntry / keys, plus the file
 * handle's getFile() and createWritable().
 *
 * Errors are DOMExceptions carrying only a `name`, exactly like the real
 * thing — that is the shape the adapter has to translate into Node-style
 * codes.
 */

type FileNode = { kind: 'file'; data: Uint8Array; lastModified: number }
type DirNode = { kind: 'directory'; children: Map<string, Node> }
type Node = FileNode | DirNode

function domError(name: string, message: string): DOMException {
  return new DOMException(message, name)
}

/**
 * Monotonic mtime. isomorphic-git's statusMatrix trusts (size, mtime) to decide
 * whether a file changed, and a test writes two same-length files within the
 * same millisecond — a real clock would make the second write invisible.
 */
let clock = Date.now()
function tick(): number {
  clock += 1
  return clock
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

function makeFileHandle(name: string, node: FileNode): FileSystemFileHandle {
  return {
    kind: 'file',
    name,
    async getFile() {
      return {
        size: node.data.length,
        lastModified: node.lastModified,
        async arrayBuffer() {
          return node.data.slice().buffer
        },
      }
    },
    async createWritable() {
      const chunks: Uint8Array[] = []
      return {
        async write(chunk: Uint8Array | ArrayBuffer | string) {
          if (typeof chunk === 'string') chunks.push(new TextEncoder().encode(chunk))
          else if (chunk instanceof Uint8Array) chunks.push(chunk)
          else chunks.push(new Uint8Array(chunk))
        },
        async close() {
          node.data = concat(chunks)
          node.lastModified = tick()
        },
        async abort() {
          chunks.length = 0
        },
      }
    },
  } as unknown as FileSystemFileHandle
}

function makeDirHandle(name: string, node: DirNode): FileSystemDirectoryHandle {
  return {
    kind: 'directory',
    name,
    async getDirectoryHandle(child: string, options?: { create?: boolean }) {
      const existing = node.children.get(child)
      if (existing) {
        if (existing.kind !== 'directory') throw domError('TypeMismatchError', `${child} is a file`)
        return makeDirHandle(child, existing)
      }
      if (!options?.create) throw domError('NotFoundError', `${child} not found`)
      const created: DirNode = { kind: 'directory', children: new Map() }
      node.children.set(child, created)
      return makeDirHandle(child, created)
    },
    async getFileHandle(child: string, options?: { create?: boolean }) {
      const existing = node.children.get(child)
      if (existing) {
        if (existing.kind !== 'file') throw domError('TypeMismatchError', `${child} is a directory`)
        return makeFileHandle(child, existing)
      }
      if (!options?.create) throw domError('NotFoundError', `${child} not found`)
      const created: FileNode = { kind: 'file', data: new Uint8Array(), lastModified: tick() }
      node.children.set(child, created)
      return makeFileHandle(child, created)
    },
    async removeEntry(child: string, options?: { recursive?: boolean }) {
      const existing = node.children.get(child)
      if (!existing) throw domError('NotFoundError', `${child} not found`)
      if (existing.kind === 'directory' && existing.children.size > 0 && !options?.recursive) {
        throw domError('InvalidModificationError', `${child} is not empty`)
      }
      node.children.delete(child)
    },
    async *keys() {
      for (const key of node.children.keys()) yield key
    },
  } as unknown as FileSystemDirectoryHandle
}

export function makeOpfsRoot(): FileSystemDirectoryHandle {
  return makeDirHandle('', { kind: 'directory', children: new Map() })
}
