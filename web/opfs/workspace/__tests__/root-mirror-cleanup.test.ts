import { describe, it, expect, beforeEach, vi } from 'vitest'
import { makeOpfsRoot } from '@/opfs/git/__tests__/opfs-mock'
import { makeOpfsFs } from '@/opfs/git/fs-adapter'
import {
  clearRootPendingState,
  countRootPendingChanges,
  removeRootMirrorDirs,
} from '../root-mirror-cleanup'

/** Ledger stub shared with the dynamic import inside root-mirror-cleanup. */
const overlayRepo = vi.hoisted(() => ({
  listPendingOps: vi.fn(async (_workspaceId: string): Promise<Array<{ path: string }>> => []),
  discardPendingPath: vi.fn(async (_workspaceId: string, _path: string) => {}),
}))
vi.mock('@/sqlite/repositories/fs-overlay.repository', () => ({
  getFSOverlayRepository: () => overlayRepo,
}))

/** Directory names directly under `dir`, sorted. */
async function names(dir: FileSystemDirectoryHandle): Promise<string[]> {
  const out: string[] = []
  for await (const name of (dir as unknown as { keys(): AsyncIterableIterator<string> }).keys()) {
    out.push(name)
  }
  return out.sort()
}

async function dirAt(
  root: FileSystemDirectoryHandle,
  ...segments: string[]
): Promise<FileSystemDirectoryHandle> {
  let current = root
  for (const segment of segments) {
    current = await current.getDirectoryHandle(segment, { create: true })
  }
  return current
}

describe('removeRootMirrorDirs', () => {
  let opfsRoot: FileSystemDirectoryHandle

  beforeEach(() => {
    opfsRoot = makeOpfsRoot()
    Object.defineProperty(navigator, 'storage', {
      value: { getDirectory: vi.fn(async () => opfsRoot) },
      configurable: true,
    })
  })

  it('removes the root mirror from every workspace of the project', async () => {
    const ws1Files = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-1', 'files')
    const ws2Files = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-2', 'files')
    // The mirror is a directory with content — removal must be recursive.
    await dirAt(ws1Files, 'my-root', 'nested')
    await dirAt(ws1Files, 'other-root')
    await dirAt(ws2Files, 'my-root')
    await dirAt(ws2Files, 'other-root')

    const removed = await removeRootMirrorDirs('proj-1', 'my-root')

    expect(removed).toBe(2)
    expect(await names(ws1Files)).toEqual(['other-root'])
    expect(await names(ws2Files)).toEqual(['other-root'])
  })

  it('leaves other projects untouched', async () => {
    const mine = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-1', 'files')
    const theirs = await dirAt(opfsRoot, 'projects', 'proj-2', 'workspaces', 'ws-1', 'files')
    await dirAt(mine, 'my-root')
    await dirAt(theirs, 'my-root')

    await removeRootMirrorDirs('proj-1', 'my-root')

    expect(await names(mine)).toEqual([])
    expect(await names(theirs)).toEqual(['my-root'])
  })

  it('skips workspaces that have no files directory or no mirror', async () => {
    const ws1Files = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-1', 'files')
    await dirAt(ws1Files, 'my-root')
    await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-2') // no files dir
    const ws3Files = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-3', 'files')
    await dirAt(ws3Files, 'unrelated')

    const removed = await removeRootMirrorDirs('proj-1', 'my-root')

    expect(removed).toBe(1)
    expect(await names(ws3Files)).toEqual(['unrelated'])
  })

  it('skips a directory whose .git is a file rather than a directory', async () => {
    const ws1Files = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-1', 'files')
    await dirAt(ws1Files, 'my-root')
    const fs = makeOpfsFs(opfsRoot)
    // A `.git` file is not a plain mirror either — a worktree/submodule pointer
    // counts as real repo content, so leave the directory alone.
    await fs.promises.writeFile(
      'projects/proj-1/workspaces/ws-1/files/my-root/.git',
      'gitdir: elsewhere'
    )

    expect(await removeRootMirrorDirs('proj-1', 'my-root')).toBe(0)
    expect(await names(ws1Files)).toEqual(['my-root'])
  })

  it('returns 0 when the project has no workspace directory', async () => {
    expect(await removeRootMirrorDirs('missing-project', 'my-root')).toBe(0)
  })

  it('logs a warning when a mirror removal fails with a real error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const filesHandle = {
      kind: 'directory',
      name: 'files',
      // holdsGitRepo probe: no mirror directory yet — nothing found.
      getDirectoryHandle: async () => {
        throw new DOMException('not found', 'NotFoundError')
      },
      removeEntry: async () => {
        throw new DOMException('blocked', 'NotAllowedError')
      },
    }
    const workspaceHandle = {
      kind: 'directory',
      name: 'ws-1',
      getDirectoryHandle: async (name: string) => {
        if (name === 'files') return filesHandle
        throw new DOMException('not found', 'NotFoundError')
      },
    }
    const workspacesHandle = {
      kind: 'directory',
      name: 'workspaces',
      async *keys() {
        yield 'ws-1'
      },
      getDirectoryHandle: async () => workspaceHandle,
    }
    const projectHandle = {
      kind: 'directory',
      name: 'proj-1',
      getDirectoryHandle: async () => workspacesHandle,
    }
    const projectsHandle = {
      kind: 'directory',
      name: 'projects',
      getDirectoryHandle: async () => projectHandle,
    }
    Object.defineProperty(navigator, 'storage', {
      value: {
        getDirectory: vi.fn(async () => ({
          kind: 'directory',
          name: '',
          getDirectoryHandle: async () => projectsHandle,
        })),
      },
      configurable: true,
    })

    expect(await removeRootMirrorDirs('proj-1', 'my-root')).toBe(0)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to remove root mirror directory'),
      expect.objectContaining({ projectId: 'proj-1', rootName: 'my-root' })
    )
    warn.mockRestore()
  })

  it('stays quiet when the mirror is already gone', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ws1Files = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-1', 'files')
    await dirAt(ws1Files, 'other-root')

    expect(await removeRootMirrorDirs('proj-1', 'my-root')).toBe(0)
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('skips directories that are OPFS-native git repositories', async () => {
    const ws1Files = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-1', 'files')
    const ws2Files = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-2', 'files')
    // ws-1 holds a real git repo cloned under the same name the unmounted
    // root had — it must survive (unpushed commits would be lost).
    const repo = await dirAt(ws1Files, 'my-root', '.git', 'objects')
    await dirAt(repo, 'pack')
    // ws-2 holds the plain mirror — it must be removed.
    await dirAt(ws2Files, 'my-root')

    const removed = await removeRootMirrorDirs('proj-1', 'my-root')

    expect(removed).toBe(1)
    expect(await names(ws1Files)).toEqual(['my-root'])
    expect(await names(ws2Files)).toEqual([])
  })
})

describe('clearRootPendingState', () => {
  let opfsRoot: FileSystemDirectoryHandle

  beforeEach(() => {
    opfsRoot = makeOpfsRoot()
    Object.defineProperty(navigator, 'storage', {
      value: { getDirectory: vi.fn(async () => opfsRoot) },
      configurable: true,
    })
    overlayRepo.listPendingOps.mockReset()
    overlayRepo.discardPendingPath.mockReset()
  })

  it('drops the removed root pending rows and its baseline copies in every workspace', async () => {
    const ws1 = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-1')
    await dirAt(ws1, 'files', 'my-root', 'nested')
    await dirAt(ws1, '.baseline', 'my-root', 'nested')
    await dirAt(ws1, '.baseline', 'other-root')
    const ws2 = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-2')
    await dirAt(ws2, 'files', 'my-root')

    overlayRepo.listPendingOps.mockImplementation(async (workspaceId: string) =>
      workspaceId === 'ws-1'
        ? [{ path: 'my-root/a.md' }, { path: 'my-root/nested/b.md' }, { path: 'other-root/c.md' }]
        : [{ path: 'my-root/a.md' }]
    )

    const dropped = await clearRootPendingState('proj-1', 'my-root')

    expect(dropped).toBe(3)
    expect(overlayRepo.discardPendingPath.mock.calls).toEqual([
      ['ws-1', 'my-root/a.md'],
      ['ws-1', 'my-root/nested/b.md'],
      ['ws-2', 'my-root/a.md'],
    ])
    // Only the removed root's baseline copies go; other roots keep theirs.
    expect(await names(await ws1.getDirectoryHandle('.baseline'))).toEqual(['other-root'])
  })

  it('leaves a browser-only git repository and its pending rows alone', async () => {
    // The mirror removal skips such a directory, so its files still exist and
    // its ledger rows still describe them.
    const ws1 = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-1')
    await dirAt(ws1, 'files', 'my-root', '.git')
    overlayRepo.listPendingOps.mockResolvedValue([{ path: 'my-root/a.md' }])

    const dropped = await clearRootPendingState('proj-1', 'my-root')

    expect(dropped).toBe(0)
    expect(overlayRepo.discardPendingPath).not.toHaveBeenCalled()
  })

  it('does not throw when the ledger is unreadable or the project is missing', async () => {
    await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-1', 'files', 'my-root')
    overlayRepo.listPendingOps.mockRejectedValue(new Error('sqlite not ready'))

    expect(await clearRootPendingState('proj-1', 'my-root')).toBe(0)
    expect(await clearRootPendingState('missing-project', 'my-root')).toBe(0)
  })

  it('logs a warning when the baseline copy cannot be removed for a reason other than NotFound', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ws1 = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-1')
    await dirAt(ws1, 'files', 'my-root')
    // `.baseline` is a file here → getDirectoryHandle throws TypeMismatchError,
    // which is a real failure rather than "nothing to clean".
    const fs = makeOpfsFs(opfsRoot)
    await fs.promises.writeFile('projects/proj-1/workspaces/ws-1/.baseline', 'oops')
    overlayRepo.listPendingOps.mockResolvedValue([{ path: 'my-root/a.md' }])

    expect(await clearRootPendingState('proj-1', 'my-root')).toBe(1)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to remove root baseline copy'),
      expect.objectContaining({ workspaceId: 'ws-1', rootName: 'my-root' })
    )
    warn.mockRestore()
  })
})

describe('countRootPendingChanges', () => {
  let opfsRoot: FileSystemDirectoryHandle

  beforeEach(() => {
    opfsRoot = makeOpfsRoot()
    Object.defineProperty(navigator, 'storage', {
      value: { getDirectory: vi.fn(async () => opfsRoot) },
      configurable: true,
    })
    overlayRepo.listPendingOps.mockReset()
  })

  it('counts the root pending rows of every workspace in the project', async () => {
    const ws1 = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-1')
    await dirAt(ws1, 'files', 'my-root')
    const ws2 = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-2')
    await dirAt(ws2, 'files', 'my-root')
    // Another project's rows must not leak into the count.
    const other = await dirAt(opfsRoot, 'projects', 'proj-2', 'workspaces', 'ws-9')
    await dirAt(other, 'files', 'my-root')

    overlayRepo.listPendingOps.mockImplementation(async (workspaceId: string) => {
      if (workspaceId === 'ws-1') return [{ path: 'my-root/a.md' }, { path: 'other-root/b.md' }]
      if (workspaceId === 'ws-2') return [{ path: 'my-root/nested/c.md' }]
      return [{ path: 'my-root/a.md' }]
    })

    // ws-2 is where another conversation left an edit; the on-screen workspace
    // alone would have reported 1.
    expect(await countRootPendingChanges('proj-1', 'my-root')).toBe(2)
    expect(await countRootPendingChanges('missing-project', 'my-root')).toBe(0)
  })

  it('ignores a browser-only git repository that keeps its directory', async () => {
    const ws1 = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-1')
    await dirAt(ws1, 'files', 'my-root', '.git')
    overlayRepo.listPendingOps.mockResolvedValue([{ path: 'my-root/a.md' }])

    expect(await countRootPendingChanges('proj-1', 'my-root')).toBe(0)
  })
})
