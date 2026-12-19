import { describe, expect, it } from 'vitest'
import {
  resolvePathImpl,
  type WorkspaceRuntimeInternals,
} from '@/opfs/workspace/workspace-multiroot'

function makeFilesDir(names: string[]): FileSystemDirectoryHandle {
  return {
    kind: 'directory',
    name: 'files',
    entries: async function* () {
      for (const name of names) {
        yield [name, { kind: 'directory', name }] as unknown as [string, FileSystemHandle]
      }
    },
  } as unknown as FileSystemDirectoryHandle
}

function makeRuntime(
  rootNames: string[],
  filesDirNames: string[]
): WorkspaceRuntimeInternals {
  const rootMap = new Map(
    rootNames.map((name, index) => [
      name,
      {
        rootId: `root-${index}`,
        backend: 'fsaccess' as const,
        readOnly: false,
        isDefault: index === 0,
      },
    ])
  )
  return {
    initialized: true,
    initialize: async () => {},
    getFilesDir: async () => makeFilesDir(filesDirNames),
    resolveProjectId: async () => 'proj-1',
    ensureRootMap: async () => rootMap,
  } as unknown as WorkspaceRuntimeInternals
}

describe('resolvePathImpl — browser-only (OPFS) top-level entries', () => {
  it('routes a top-level OPFS folder to files/ even when several roots are mounted', async () => {
    const rt = makeRuntime(['root-a', 'root-b'], ['git-probe', 'notes'])

    const resolved = await resolvePathImpl(rt, 'git-probe/hello.txt', 'proj-1')

    expect(resolved).toEqual({
      rootName: 'proj-1',
      rootId: null,
      backend: 'fsaccess',
      relativePath: 'git-probe/hello.txt',
      readOnly: false,
    })
  })

  it('routes a top-level OPFS folder instead of falling back to the only mounted root', async () => {
    const rt = makeRuntime(['root-a'], ['git-probe'])

    const resolved = await resolvePathImpl(rt, 'git-probe/hello.txt', 'proj-1')

    expect(resolved.rootName).toBe('proj-1')
    expect(resolved.rootId).toBeNull()
    expect(resolved.relativePath).toBe('git-probe/hello.txt')
  })

  it('still prefers a mounted root when the name collides with an OPFS entry', async () => {
    const rt = makeRuntime(['root-a', 'root-b'], ['root-b'])

    const resolved = await resolvePathImpl(rt, 'root-b/file.ts', 'proj-1')

    expect(resolved.rootName).toBe('root-b')
    expect(resolved.relativePath).toBe('file.ts')
  })

  it('still rejects an unknown first segment when several roots are mounted', async () => {
    const rt = makeRuntime(['root-a', 'root-b'], ['git-probe'])

    await expect(resolvePathImpl(rt, 'typo/file.txt', 'proj-1')).rejects.toThrow(
      /missing a rootName prefix/
    )
  })

  it('keeps the single-root fallback for unknown first segments', async () => {
    const rt = makeRuntime(['root-a'], ['git-probe'])

    const resolved = await resolvePathImpl(rt, 'src/file.ts', 'proj-1')

    expect(resolved.rootName).toBe('root-a')
    expect(resolved.relativePath).toBe('src/file.ts')
  })
})
