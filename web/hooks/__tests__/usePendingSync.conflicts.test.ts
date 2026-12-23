import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileChange } from '@/opfs/types/opfs-types'

vi.mock('react', () => ({
  useState: (initial: boolean) => [initial, () => {}],
  useCallback: (fn: unknown) => fn,
  useEffect: () => {},
  useRef: (value: unknown) => ({ current: value }),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('@/i18n', () => ({ useT: () => (key: string) => key }))
const mocks = vi.hoisted(() => ({
  workspaceId: 'workspace',
  nativeDir: {},
  detect: vi.fn(),
  snapshot: vi.fn(),
  sync: vi.fn(),
  mark: vi.fn(),
  discard: vi.fn(),
  refresh: vi.fn(),
  showDiffPreview: vi.fn(),
  changes: [
    { path: 'conflict.ts', type: 'modify' },
    { path: 'regular.ts', type: 'add' },
    { path: 'unselected.ts', type: 'modify' },
  ] as FileChange[],
}))
vi.mock('@/store/conversation-context.store', () => {
  const state = {
    pendingChanges: { changes: mocks.changes },
    refreshPendingChanges: mocks.refresh,
    discardPendingPaths: vi.fn(),
    showDiffPreview: mocks.showDiffPreview,
  }
  const store = (selector: (s: typeof state) => unknown) => selector(state)
  return {
    useConversationContextStore: Object.assign(store, { getState: () => state }),
    getActiveConversation: async () => ({
      conversationId: mocks.workspaceId,
      conversation: {
        getNativeDirectoryHandle: async () => mocks.nativeDir,
        getPendingChanges: () => mocks.changes,
        detectSyncConflicts: mocks.detect,
        createApprovedSnapshotForPaths: mocks.snapshot,
        syncToDisk: mocks.sync,
        markSnapshotAsSynced: mocks.mark,
        discardPendingPath: mocks.discard,
      },
    }),
  }
})
import { usePendingSync } from '../usePendingSync'
import { useSyncDialogStore } from '@/store/sync-dialog.store'
const dialog = () => useSyncDialogStore.getState()

beforeEach(() => {
  vi.resetAllMocks()
  dialog().reset()
  mocks.workspaceId = 'workspace'
  mocks.detect.mockResolvedValue([
    {
      path: 'conflict.ts',
      workspaceId: 'workspace',
      otherWorkspaces: [],
      opfsMtime: 1,
      currentFsMtime: 2,
    },
  ])
  mocks.snapshot.mockResolvedValue({ snapshotId: 'snapshot' })
  mocks.sync.mockImplementation(async (_dir, paths: string[]) => ({
    success: paths.length,
    failed: 0,
    conflicts: [],
  }))
})

async function start(paths = ['conflict.ts']) {
  expect(await usePendingSync().applyPaths(paths)).toEqual({ ok: false })
  expect(mocks.snapshot).not.toHaveBeenCalled()
  expect(mocks.sync).not.toHaveBeenCalled()
  expect(dialog().conflictQueue.map((c) => c.path)).toEqual(['conflict.ts'])
}

describe('manual pending sync shared conflict flow', () => {
  it('writes only explicitly resolved and confirmed selected files, splitting forced writes', async () => {
    await start(['conflict.ts', 'regular.ts'])
    await dialog().resolveConflict('opfs')
    expect(dialog().approveDialogOpen).toBe(true)
    expect(mocks.sync).not.toHaveBeenCalled()
    await dialog().confirmApproval()
    expect(mocks.snapshot).toHaveBeenCalledWith(
      ['conflict.ts', 'regular.ts'],
      undefined,
      mocks.nativeDir
    )
    expect(mocks.sync.mock.calls).toEqual([
      [mocks.nativeDir, ['regular.ts']],
      [mocks.nativeDir, ['conflict.ts'], true],
    ])
    expect(mocks.mark).toHaveBeenCalledWith('snapshot')
    expect(dialog().approveDialogOpen).toBe(false)
  })

  it('keeps native by discarding the originating pending path without a disk write', async () => {
    await start()
    await dialog().resolveConflict('native')
    expect(mocks.discard).toHaveBeenCalledWith('conflict.ts')
    expect(mocks.sync).not.toHaveBeenCalled()
    expect(dialog().approveDialogOpen).toBe(false)
  })

  it('skips a conflict but confirms and writes the remaining selected normal file', async () => {
    await start(['conflict.ts', 'regular.ts'])
    await dialog().resolveConflict('skip')
    expect(mocks.discard).not.toHaveBeenCalled()
    expect(mocks.sync).not.toHaveBeenCalled()
    await dialog().confirmApproval()
    expect(mocks.sync.mock.calls).toEqual([[mocks.nativeDir, ['regular.ts']]])
  })

  it('cancels conflict or approval without writing and allows a later save', async () => {
    await start()
    expect([...dialog().conflictPaths]).toEqual(['conflict.ts'])
    dialog().cancelConflictResolution()
    expect(mocks.sync).not.toHaveBeenCalled()
    expect(dialog().conflictPaths.size).toBe(0)
    await start()
    await dialog().resolveConflict('opfs')
    dialog().closeApprovalDialog()
    await dialog().confirmApproval()
    expect(mocks.sync).not.toHaveBeenCalled()
    mocks.detect.mockResolvedValue([])
    expect(await usePendingSync().applyPaths(['regular.ts'])).toEqual({ ok: true })
    expect(dialog().conflictPaths.size).toBe(0)
  })

  it('does not replace a shared flow while the user considers it', async () => {
    await start()
    const executor = dialog().syncExecutor
    expect(await usePendingSync().applyPaths(['regular.ts'])).toEqual({ ok: false })
    expect(dialog().syncExecutor).toBe(executor)
    expect(dialog().pendingFiles.map((f) => f.path)).toEqual(['conflict.ts'])
    expect(mocks.detect).toHaveBeenCalledTimes(1)
    expect(mocks.sync).not.toHaveBeenCalled()
  })

  it.each(['opfs', 'native'] as const)(
    'aborts deferred %s actions after switching workspaces',
    async (resolution) => {
      await start()
      mocks.workspaceId = 'other-workspace'
      await dialog().resolveConflict(resolution)
      await dialog().confirmApproval()
      expect(mocks.snapshot).not.toHaveBeenCalled()
      expect(mocks.sync).not.toHaveBeenCalled()
      expect(mocks.discard).not.toHaveBeenCalled()
    }
  )

  it('reserves the shared flow before asynchronous conflict detection completes', async () => {
    let releaseDetection!: () => void
    const detection = new Promise<[]>((resolve) => {
      releaseDetection = () => resolve([])
    })
    const originalExecutor = vi.fn(async () => true)
    const first = dialog().beginApprovalFlow([mocks.changes[1]], {
      detect: () => detection,
      ctx: { syncExecutor: originalExecutor, discardPending: vi.fn(), notify: vi.fn() },
    })
    await dialog().beginApprovalFlow([mocks.changes[0]], {
      detect: async () => [],
      ctx: { syncExecutor: vi.fn(), discardPending: vi.fn(), notify: vi.fn() },
    })
    expect(await usePendingSync().applyPaths(['conflict.ts'])).toEqual({ ok: false })
    releaseDetection()
    await first
    expect(dialog().syncExecutor).toBe(originalExecutor)
    expect(dialog().pendingFiles).toEqual([mocks.changes[1]])
    expect(mocks.detect).not.toHaveBeenCalled()
  })

  it('keeps no-conflict saves immediate with no extra approval', async () => {
    mocks.detect.mockResolvedValue([])
    expect(await usePendingSync().applyPaths(['regular.ts'])).toEqual({ ok: true })
    expect(mocks.sync.mock.calls).toEqual([[mocks.nativeDir, ['regular.ts']]])
    expect(dialog().approveDialogOpen).toBe(false)
  })
})
