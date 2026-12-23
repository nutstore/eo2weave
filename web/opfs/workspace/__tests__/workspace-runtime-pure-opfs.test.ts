import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceRuntime } from '../workspace-runtime'
import type { PendingChange } from '@/opfs/types/opfs-types'

function createPending(
  id: string,
  path: string,
  type: PendingChange['type'],
  reviewStatus?: PendingChange['reviewStatus']
): PendingChange {
  return {
    id,
    path,
    type,
    fsMtime: 0,
    timestamp: Date.now(),
    reviewStatus,
  }
}

describe('WorkspaceRuntime pure-OPFS mode (no native directory mounted)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  /**
   * Helper: configure a runtime stub where `hasAnyNativeDirectoryHandle` returns
   * the given value. All OPFS-touching methods are mocked so the test focuses
   * purely on the short-circuit branch logic.
   */
  function createPureOpfsRuntime(hasNative: boolean) {
    const runtime = new WorkspaceRuntime('w1', {} as FileSystemDirectoryHandle, '/tmp') as any
    runtime.initialized = true
    runtime.hasAnyNativeDirectoryHandle = vi.fn(async () => hasNative)
    runtime.writeToFilesDir = vi.fn(async () => {})
    runtime.deleteFromFilesDir = vi.fn(async () => {})
    runtime.saveMetadata = vi.fn(async () => {})
    runtime.pendingManager = {
      add: vi.fn(async () => {}),
      markAsCreated: vi.fn(async () => {}),
      markForDeletion: vi.fn(async () => {}),
      removeByPath: vi.fn(async () => {}),
      hasPendingPath: vi.fn(() => false),
      getAll: vi.fn(() => []),
      reload: vi.fn(async () => {}),
    }
    runtime.filesIndex = new Set<string>()
    return runtime
  }

  describe('writeFile short-circuit', () => {
    it('writes to OPFS and skips pendingManager when no native handle is mounted', async () => {
      const runtime = createPureOpfsRuntime(false)

      await runtime.writeFile('foo.txt', 'hello', null, null)

      expect(runtime.writeToFilesDir).toHaveBeenCalledWith('foo.txt', 'hello')
      expect(runtime.filesIndex.has('foo.txt')).toBe(true)
      expect(runtime.pendingManager.markAsCreated).not.toHaveBeenCalled()
      expect(runtime.pendingManager.add).not.toHaveBeenCalled()
    })

    it('goes through pendingManager when a native handle is mounted', async () => {
      const runtime = createPureOpfsRuntime(true)
      // Stub the rest of the native-mode path so writeFile can complete.
      runtime.hasFileInIndex = vi.fn(() => false)
      runtime.readFromFilesDir = vi.fn(async () => null)
      runtime.readFromNativeFS = vi.fn(async () => ({
        content: '',
        metadata: { mtime: 0 },
      }))
      runtime.getNativeDirectoryHandleForPath = vi.fn(async () => null)
      // rootId set: this path HAS a disk landing (it belongs to a mounted root).
      runtime.resolvePath = vi.fn(async () => ({
        rootName: 'my-root',
        rootId: 'root-1',
        relativePath: 'foo.txt',
      }))
      runtime.readFromDiskRoot = vi.fn(async () => {
        const err = new Error('not found')
        ;(err as Error & { name: string }).name = 'NotFoundError'
        throw err
      })
      runtime.tryLoadFromSnapshotHistory = vi.fn(async () => null)
      runtime.areFileContentsEqual = vi.fn(async () => true)
      runtime.captureModifyBaseline = vi.fn(async () => {})
      runtime.deleteFromBaselineDirIfExists = vi.fn(async () => {})

      await runtime.writeFile('foo.txt', 'hello', null, null)

      // In native mode, pendingManager must be called (markAsCreated for new files).
      expect(runtime.pendingManager.markAsCreated).toHaveBeenCalled()
    })

    it('treats an explicit handle as session-scoped: a path with no disk landing still short-circuits', async () => {
      const runtime = createPureOpfsRuntime(false)
      // The handle belongs to the session (its fallback handle or files dir);
      // it says nothing about THIS path. The per-path lookup is what decides.
      runtime.getNativeDirectoryHandleForPath = vi.fn(async () => null)
      runtime.resolvePath = vi.fn(async () => ({
        rootName: 'proj_abc',
        rootId: null,
        backend: 'fsaccess' as const,
        relativePath: 'foo.txt',
        readOnly: false,
      }))

      const explicitHandle = {} as FileSystemDirectoryHandle
      await runtime.writeFile('foo.txt', 'hello', explicitHandle, null)

      expect(runtime.writeToFilesDir).toHaveBeenCalledWith('foo.txt', 'hello')
      expect(runtime.pendingManager.markAsCreated).not.toHaveBeenCalled()
      expect(runtime.pendingManager.add).not.toHaveBeenCalled()
    })

    it('drops a stale pending row and baseline when writing a browser-only path', async () => {
      const runtime = createPureOpfsRuntime(true)
      runtime.getNativeDirectoryHandleForPath = vi.fn(async () => null)
      runtime.resolvePath = vi.fn(async () => ({
        rootName: 'proj_abc',
        rootId: null,
        backend: 'fsaccess' as const,
        relativePath: 'git-probe/hello.txt',
        readOnly: false,
      }))
      // Left over from before the root was unmounted: it can never be synced.
      runtime.pendingManager.hasPendingPath = vi.fn(() => true)
      runtime.deleteFromBaselineDirIfExists = vi.fn(async () => {})

      await runtime.writeFile('git-probe/hello.txt', 'hi', null, null)

      expect(runtime.writeToFilesDir).toHaveBeenCalledWith('git-probe/hello.txt', 'hi')
      expect(runtime.pendingManager.removeByPath).toHaveBeenCalledWith('git-probe/hello.txt')
      expect(runtime.deleteFromBaselineDirIfExists).toHaveBeenCalledWith('git-probe/hello.txt')
    })
  })

  describe('deleteFile short-circuit', () => {
    it('deletes from OPFS and skips pendingManager when no native handle is mounted', async () => {
      const runtime = createPureOpfsRuntime(false)
      runtime.filesIndex.add('foo.txt')

      await runtime.deleteFile('foo.txt', null, null)

      expect(runtime.deleteFromFilesDir).toHaveBeenCalledWith('foo.txt')
      expect(runtime.filesIndex.has('foo.txt')).toBe(false)
      expect(runtime.pendingManager.markForDeletion).not.toHaveBeenCalled()
    })

    it('goes through pendingManager when a native handle is mounted', async () => {
      const runtime = createPureOpfsRuntime(true)
      runtime.filesIndex.add('foo.txt')
      runtime.getAll = vi.fn(() => [])
      runtime.normalizeWorkspacePath = vi.fn((p: string) => p)
      // pendingManager.getAll needs to return [] so .find() returns undefined
      runtime.pendingManager.getAll = vi.fn(() => [])
      runtime.getNativeDirectoryHandleForPath = vi.fn(async () => null)
      // rootId set: this path HAS a disk landing (it belongs to a mounted root).
      runtime.resolvePath = vi.fn(async () => ({
        rootName: 'my-root',
        rootId: 'root-1',
        relativePath: 'foo.txt',
      }))
      runtime.readFromNativeFS = vi.fn(async () => ({
        content: '',
        metadata: { mtime: 0 },
      }))
      runtime.captureModifyBaseline = vi.fn(async () => {})
      runtime.deleteFromBaselineDirIfExists = vi.fn(async () => {})

      await runtime.deleteFile('foo.txt', null, null)

      expect(runtime.pendingManager.markForDeletion).toHaveBeenCalled()
    })
  })

  describe('browser-only folders inside a mixed workspace', () => {
    // A workspace with a mounted root runs the pending path for every path. A
    // browser-only folder (files/<dir>/ — a git repository, say) has no disk
    // landing, so it must not get a pending record: it could never be synced.

    it('writeFile keeps a browser-only path out of the pending queue', async () => {
      const runtime = createPureOpfsRuntime(true)
      runtime.hasFileInIndex = vi.fn(() => false)
      runtime.readFromFilesDir = vi.fn(async () => null)
      runtime.getNativeDirectoryHandleForPath = vi.fn(async () => null)
      runtime.resolvePath = vi.fn(async () => ({
        rootName: 'proj_abc',
        rootId: null,
        relativePath: 'git-probe/hello.txt',
      }))

      await runtime.writeFile('git-probe/hello.txt', 'hi', null, null)

      expect(runtime.writeToFilesDir).toHaveBeenCalledWith('git-probe/hello.txt', 'hi')
      expect(runtime.filesIndex.has('git-probe/hello.txt')).toBe(true)
      expect(runtime.pendingManager.markAsCreated).not.toHaveBeenCalled()
      expect(runtime.pendingManager.add).not.toHaveBeenCalled()
    })

    it('deleteFile keeps a browser-only path out of the pending queue', async () => {
      const runtime = createPureOpfsRuntime(true)
      runtime.normalizeWorkspacePath = vi.fn((p: string) => p)
      runtime.getNativeDirectoryHandleForPath = vi.fn(async () => null)
      runtime.resolvePath = vi.fn(async () => ({
        rootName: 'proj_abc',
        rootId: null,
        relativePath: 'git-probe/hello.txt',
      }))

      await runtime.deleteFile('git-probe/hello.txt', null, null)

      expect(runtime.deleteFromFilesDir).toHaveBeenCalledWith('git-probe/hello.txt')
      expect(runtime.pendingManager.markForDeletion).not.toHaveBeenCalled()
    })

    it('registerDetectedChanges records only the paths that have a disk landing', async () => {
      const runtime = createPureOpfsRuntime(true)
      runtime.normalizeWorkspacePath = vi.fn((p: string) => p)
      runtime.pendingManager.getAll = vi.fn(() => [])
      runtime.getNativeDirectoryHandleForPath = vi.fn(async () => null)
      runtime.resolvePath = vi.fn(async (p: string) =>
        p.startsWith('git-probe/')
          ? {
              rootName: 'proj_abc',
              rootId: null,
              backend: 'fsaccess',
              relativePath: p,
              readOnly: false,
            }
          : {
              rootName: 'my-root',
              rootId: 'root-1',
              backend: 'fsaccess',
              relativePath: p.replace(/^my-root\//, ''),
              readOnly: false,
            }
      )
      runtime.diskExec = { stat: vi.fn(async () => null) }
      runtime.captureModifyBaseline = vi.fn(async () => {})
      runtime.readFromFilesDir = vi.fn(async () => null)

      await runtime.registerDetectedChanges(
        [
          { type: 'modify', path: 'git-probe/hello.txt' },
          { type: 'modify', path: 'my-root/notes.md' },
        ],
        null
      )

      expect(runtime.pendingManager.add).toHaveBeenCalledTimes(1)
      expect(runtime.pendingManager.add).toHaveBeenCalledWith('my-root/notes.md', 0)
    })

    it('still drops a browser-only path when the caller passes a session handle', async () => {
      // The real caller (execute.tool) always passes a handle — the session's
      // fallback handle or its files dir. That says nothing about whether THIS
      // path has a disk landing, so the probe must stay per-path.
      const runtime = createPureOpfsRuntime(true)
      runtime.normalizeWorkspacePath = vi.fn((p: string) => p)
      runtime.pendingManager.getAll = vi.fn(() => [])
      runtime.getNativeDirectoryHandleForPath = vi.fn(async () => null)
      runtime.resolvePath = vi.fn(async (p: string) =>
        p.startsWith('git-probe/')
          ? {
              rootName: 'proj_abc',
              rootId: null,
              backend: 'fsaccess',
              relativePath: p,
              readOnly: false,
            }
          : {
              rootName: 'my-root',
              rootId: 'root-1',
              backend: 'fsaccess',
              relativePath: p.replace(/^my-root\//, ''),
              readOnly: false,
            }
      )
      runtime.getFileHandle = vi.fn(async () => {
        const err = new Error('not found')
        ;(err as Error & { name: string }).name = 'NotFoundError'
        throw err
      })
      runtime.readFromFilesDir = vi.fn(async () => null)

      await runtime.registerDetectedChanges(
        [
          { type: 'modify', path: 'git-probe/hello.txt' },
          { type: 'modify', path: 'my-root/notes.md' },
        ],
        {} as FileSystemDirectoryHandle
      )

      expect(runtime.pendingManager.add).toHaveBeenCalledTimes(1)
      expect(runtime.pendingManager.add).toHaveBeenCalledWith('my-root/notes.md', 0)
    })

    it('records the change when the root lookup itself was inconclusive', async () => {
      // rootsUnknown means the mounted-root table could not be read. That is
      // NOT "no disk landing": skipping here would silently drop a real edit.
      const runtime = createPureOpfsRuntime(true)
      runtime.normalizeWorkspacePath = vi.fn((p: string) => p)
      runtime.pendingManager.getAll = vi.fn(() => [])
      runtime.getNativeDirectoryHandleForPath = vi.fn(async () => null)
      runtime.resolvePath = vi.fn(async (p: string) => ({
        rootName: 'proj_abc',
        rootId: null,
        backend: 'fsaccess' as const,
        relativePath: p,
        readOnly: false,
        rootsUnknown: true,
      }))
      runtime.diskExec = { stat: vi.fn(async () => null) }
      runtime.readFromFilesDir = vi.fn(async () => null)

      await runtime.registerDetectedChanges([{ type: 'modify', path: 'notes/new.md' }], null)

      expect(runtime.pendingManager.add).toHaveBeenCalledTimes(1)
      expect(runtime.pendingManager.add).toHaveBeenCalledWith('notes/new.md', 0)
    })
  })

  describe('refreshPendingChanges gate', () => {
    it('skips reconcile loop but still returns legacy pending items', async () => {
      const runtime = createPureOpfsRuntime(false)
      const legacyPending = [
        createPending('p1', 'old-pending.txt', 'create', 'pending'),
        createPending('p2', 'old-modified.txt', 'modify'),
      ]
      runtime.pendingManager.getAll = vi.fn(() => legacyPending)

      const result = await runtime.refreshPendingChanges()

      // Legacy items are still surfaced so users can clean them up.
      expect(result.changes).toHaveLength(2)
      expect(result.changes[0].path).toBe('old-pending.txt')
      expect(result.changes[1].path).toBe('old-modified.txt')
      // added counts the 'create' legacy item.
      expect(result.added).toBe(1)
      expect(result.modified).toBe(1)
    })

    it('returns empty changes when there is no legacy pending data', async () => {
      const runtime = createPureOpfsRuntime(false)
      runtime.pendingManager.getAll = vi.fn(() => [])

      const result = await runtime.refreshPendingChanges()

      expect(result.changes).toHaveLength(0)
      expect(result.added).toBe(0)
      expect(result.modified).toBe(0)
      expect(result.deleted).toBe(0)
    })

    it('filters out approved items from legacy data', async () => {
      const runtime = createPureOpfsRuntime(false)
      runtime.pendingManager.getAll = vi.fn(() => [
        createPending('p1', 'pending.txt', 'create', 'pending'),
        createPending('p2', 'approved.txt', 'create', 'approved'),
      ])

      const result = await runtime.refreshPendingChanges()

      // Approved items are filtered out (reviewStatus === 'approved').
      expect(result.changes).toHaveLength(1)
      expect(result.changes[0].path).toBe('pending.txt')
    })
  })

  describe('hasAnyNativeDirectoryHandle', () => {
    it('returns true when at least one native root is mounted', async () => {
      const runtime = new WorkspaceRuntime('w1', {} as FileSystemDirectoryHandle, '/tmp') as any
      runtime.getAllNativeDirectoryHandles = vi.fn(async () => {
        const map = new Map()
        map.set('root1', {} as FileSystemDirectoryHandle)
        return map
      })

      expect(await runtime.hasAnyNativeDirectoryHandle()).toBe(true)
    })

    it('returns false when no native root is mounted', async () => {
      const runtime = new WorkspaceRuntime('w1', {} as FileSystemDirectoryHandle, '/tmp') as any
      runtime.getAllNativeDirectoryHandles = vi.fn(async () => new Map())

      expect(await runtime.hasAnyNativeDirectoryHandle()).toBe(false)
    })
  })
})
