import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { FileChange } from '@/opfs/types/opfs-types'

const mocks = vi.hoisted(() => ({
  detect: vi.fn(),
  snapshot: vi.fn(),
  sync: vi.fn(),
  discard: vi.fn(),
  refresh: vi.fn(),
  mark: vi.fn(),
  changes: [] as FileChange[],
}))
const t = (key: string, args?: { path?: string }) => (args?.path ? `${key}:${args.path}` : key)
vi.mock('@/i18n', () => ({ useT: () => t }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))
vi.mock('@/opfs', () => ({
  readFileFromOPFS: async () => 'preview',
  isImageFile: () => false,
  getWorkspaceManager: async () => ({ getWorkspace: async () => null }),
}))
vi.mock('@/components/sync/SnapshotApprovalDialog', () => ({ SnapshotApprovalDialog: () => null }))
vi.mock('@/store/conversation-context.store', () => {
  const state = {
    get pendingChanges() {
      return { changes: mocks.changes }
    },
    refreshPendingChanges: mocks.refresh,
    discardPendingPaths: vi.fn(),
    showDiffPreview: vi.fn(),
  }
  return {
    useConversationContextStore: Object.assign(
      (selector: (s: typeof state) => unknown) => selector(state),
      { getState: () => state }
    ),
    getActiveConversation: async () => ({
      conversationId: 'workspace',
      conversation: {
        getNativeDirectoryHandle: async () => null,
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
import { SharedSyncDialogs } from '@/components/sync/SharedSyncDialogs'

const dialog = () => useSyncDialogStore.getState()
const file = (path: string) => ({ path, type: 'modify' }) as FileChange
const conflict = (path: string, exists = true) => ({
  path,
  workspaceId: 'workspace',
  otherWorkspaces: [],
  opfsMtime: 1,
  currentFsMtime: exists ? 2 : 0,
})
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
beforeEach(() => {
  vi.resetAllMocks()
  dialog().reset()
  mocks.changes = [file('a'), file('b')]
  mocks.detect.mockResolvedValue([conflict('a')])
  mocks.snapshot.mockResolvedValue({ snapshotId: 'snapshot' })
  mocks.sync.mockImplementation(async (_dir, paths: string[]) => {
    mocks.changes = mocks.changes.filter((change) => !paths.includes(change.path))
    return { success: paths.length, failed: 0, skipped: 0, conflicts: [] }
  })
})

describe('pending save flow ownership and retries', () => {
  it('keeps the successor hook flow intact when a canceled native refresh completes', async () => {
    const refreshA = deferred()
    mocks.refresh.mockReturnValueOnce(refreshA.promise)
    const { result } = renderHook(() => usePendingSync())
    await act(async () => {
      await result.current.applyPaths(['a', 'b'])
    })
    const resolvingA = dialog().resolveConflict('native')
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1))
    expect(mocks.discard).toHaveBeenCalledWith('a')
    dialog().cancelConflictResolution()
    mocks.changes = [file('b'), file('c')]
    mocks.detect.mockResolvedValue([conflict('c')])
    await act(async () => {
      await result.current.applyPaths(['c'])
    })
    const executorB = dialog().syncExecutor
    refreshA.resolve()
    await resolvingA
    expect(dialog().syncExecutor).toBe(executorB)
    expect(dialog().pendingFiles.map((change) => change.path)).toEqual(['c'])
    expect(dialog().conflictQueue.map((change) => change.path)).toEqual(['c'])
    expect(dialog().approveDialogOpen).toBe(false)
    await dialog().resolveConflict('opfs')
    await dialog().confirmApproval()
    expect(mocks.sync.mock.calls).toEqual([[null, ['c'], true]])
    expect(mocks.snapshot).toHaveBeenCalledWith(['c'], undefined, null)
  })

  it('retries only remaining authorized pending files after a partial save', async () => {
    let failB = true
    mocks.changes.push(file('unselected'))
    mocks.sync.mockImplementation(async (_dir, paths: string[]) => {
      const pending = new Set(mocks.changes.map((change) => change.path))
      const attempted = paths.filter((path) => pending.has(path))
      const saved = attempted.filter((path) => path !== 'b' || !failB)
      mocks.changes = mocks.changes.filter((change) => !saved.includes(change.path))
      return {
        success: saved.length,
        failed: attempted.length - saved.length,
        skipped: 0,
        conflicts: [],
      }
    })
    const { result } = renderHook(() => usePendingSync())
    await act(async () => {
      await result.current.applyPaths(['a', 'b'])
    })
    await dialog().resolveConflict('opfs')
    await dialog().confirmApproval()
    expect(dialog().approveDialogOpen).toBe(true)
    expect(mocks.changes.map((change) => change.path)).toEqual(['b', 'unselected'])
    failB = false
    await dialog().confirmApproval()
    expect(dialog().isFlowActive).toBe(false)
    expect(mocks.snapshot.mock.calls.map((call) => call[0])).toEqual([['a', 'b'], ['b']])
    expect(mocks.sync.mock.calls).toEqual([
      [null, ['b']],
      [null, ['a'], true],
      [null, ['b']],
    ])
    expect(mocks.mark).toHaveBeenCalledTimes(1)
    expect(mocks.changes.map((change) => change.path)).toEqual(['unselected'])
  })

  it('does not publish a canceled executor completion into a successor flow', async () => {
    const write = deferred()
    mocks.sync.mockImplementation(async (_dir, paths: string[]) => {
      await write.promise
      mocks.changes = mocks.changes.filter((change) => !paths.includes(change.path))
      return { success: paths.length, failed: 0, skipped: 0, conflicts: [] }
    })
    const { result } = renderHook(() => usePendingSync())
    await act(async () => {
      await result.current.applyPaths(['a'])
    })
    await dialog().resolveConflict('opfs')
    const confirming = dialog().confirmApproval()
    await waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(1))
    dialog().reset()
    const successor = deferred()
    await dialog().beginApprovalFlow([file('b')], {
      detect: async () => [],
      ctx: {
        syncExecutor: async () => {
          await successor.promise
          return true
        },
        discardPending: vi.fn(),
        notify: vi.fn(),
      },
    })
    const confirmingB = dialog().confirmApproval()
    write.resolve()
    await confirming
    expect(dialog().pendingFiles.map((change) => change.path)).toEqual(['b'])
    expect(dialog().isSyncing).toBe(true)
    expect(mocks.refresh).not.toHaveBeenCalled()
    successor.resolve()
    await confirmingB
  })

  it('ignores canceled detection and serializes resolutions within the same flow', async () => {
    const detection = deferred()
    const first = dialog().beginApprovalFlow([file('a')], {
      detect: async () => {
        await detection.promise
        return [conflict('a')]
      },
      ctx: { syncExecutor: vi.fn(), discardPending: vi.fn(), notify: vi.fn() },
    })
    dialog().reset()
    const discarding = deferred()
    const discard = vi.fn(() => discarding.promise)
    await dialog().beginApprovalFlow([file('b'), file('c')], {
      detect: async () => [conflict('b'), conflict('c')],
      ctx: { syncExecutor: vi.fn(), discardPending: discard, notify: vi.fn() },
    })
    detection.resolve()
    await first
    expect(dialog().conflictQueue.map((change) => change.path)).toEqual(['b', 'c'])
    const resolving = dialog().resolveConflict('native')
    await dialog().resolveConflict('opfs')
    await dialog().resolveConflict('skip')
    expect(dialog().conflictIndex).toBe(0)
    expect([...dialog().forceOverwritePaths]).toEqual([])
    discarding.resolve()
    await resolving
    expect(dialog().conflictIndex).toBe(1)
    expect(discard.mock.calls).toEqual([['b']])
  })

  it('clears a choice when a new flow opens the same workspace and path', async () => {
    const begin = () =>
      dialog().beginApprovalFlow([file('a')], {
        detect: async () => [conflict('a')],
        ctx: { syncExecutor: vi.fn(), discardPending: vi.fn(), notify: vi.fn() },
      })
    await begin()
    render(<SharedSyncDialogs />)
    fireEvent.click(await screen.findByRole('button', { name: /keepOpfsVersion/ }))
    expect(screen.getByRole('button', { name: /applySelection/ })).not.toBeDisabled()
    await act(async () => {
      dialog().reset()
      await begin()
    })
    expect(screen.getByRole('button', { name: /applySelection/ })).toBeDisabled()
  })

  it('requires a fresh valid choice for the next conflict in the actual dialogs', async () => {
    const discard = vi.fn(async () => {})
    await dialog().beginApprovalFlow([file('a'), file('b')], {
      detect: async () => [conflict('a'), conflict('b', false)],
      ctx: { syncExecutor: vi.fn(), discardPending: discard, notify: vi.fn() },
    })
    render(<SharedSyncDialogs />)
    fireEvent.click(await screen.findByRole('button', { name: /keepNativeVersion/ }))
    fireEvent.click(screen.getByRole('button', { name: /applySelection/ }))
    await waitFor(() => expect(dialog().conflictIndex).toBe(1))
    expect(screen.queryByRole('button', { name: /keepNativeVersion/ })).toBeNull()
    expect(screen.getByRole('button', { name: /applySelection/ })).toBeDisabled()
    await dialog().resolveConflict('native')
    expect(discard.mock.calls).toEqual([['a']])
    expect(dialog().conflictIndex).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: /keepOpfsVersion/ }))
    fireEvent.click(screen.getByRole('button', { name: /applySelection/ }))
    await waitFor(() => expect(dialog().approveDialogOpen).toBe(true))
    expect([...dialog().forceOverwritePaths]).toEqual(['b'])
  })
})
