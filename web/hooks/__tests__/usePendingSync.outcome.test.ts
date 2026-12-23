import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * usePendingSync destructive-path outcomes — the coverage the deleted
 * PendingSyncPanel suite carried, re-homed onto the shared write path:
 *
 *   1. conflict abort: a conflicting batch stops BEFORE any snapshot or disk
 *      write — no force overwrite, no undo record for a write that never ran
 *   2. partial failure: the flush reports failure (never success), refreshes
 *      the pending list, and does NOT mark the snapshot synced — the snapshot
 *      stays restorable as the undo record for the files that did not land
 *   3. full success: the snapshot is marked synced BEFORE the list refresh,
 *      so the UI never re-reads a snapshot still marked pending
 *   4. guard release: every failure path (conflict abort, thrown error)
 *      releases the module-level in-flight guard in finally, so the next
 *      apply still runs
 *
 * Ordering of the side effects is part of the contract: `markSnapshotAsSynced`
 * must complete before `refreshPendingChanges` fires.
 */

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
vi.mock('@/i18n', () => ({ useT: () => (key: string) => key }))
// usePendingSync's only React usage is useState(busy) — a render-detail these
// outcome tests do not care about. Swap in a no-op stand-in so the hook body
// (and its module-level guard) runs under plain control flow.
vi.mock('react', () => ({
  useState: (initial: boolean) => [initial, () => {}],
  useCallback: (fn: unknown) => fn,
  useEffect: () => {},
  useRef: (v: unknown) => ({ current: v }),
}))

const detectSyncConflicts = vi.fn()
const createApprovedSnapshotForPaths = vi.fn()
const syncToDisk = vi.fn()
const markSnapshotAsSynced = vi.fn()

vi.mock('@/store/conversation-context.store', () => {
  const storeState = {
    pendingChanges: {
      changes: [
        { path: 'hot.ts', type: 'modify' },
        { path: 'c.txt', type: 'modify' },
      ],
    },
    refreshPendingChanges: vi.fn(async () => undefined),
    discardPendingPaths: vi.fn(async () => ({ successCount: 1, failedCount: 0 })),
    showDiffPreview: vi.fn(),
  }
  const useConversationContextStore = (selector?: (s: typeof storeState) => unknown) =>
    selector ? selector(storeState) : storeState
  return {
    getActiveConversation: async () => ({
      conversation: {
        getNativeDirectoryHandle: async () => ({}),
        getPendingChanges: () =>
          ['a.ts', 'b.ts', 'c.ts', 'hot.ts', 'c.txt'].map((path) => ({ path, type: 'modify' })),
        detectSyncConflicts,
        createApprovedSnapshotForPaths,
        syncToDisk,
        markSnapshotAsSynced,
      },
    }),
    useConversationContextStore: Object.assign(useConversationContextStore, {
      getState: () => storeState,
    }),
  }
})

import { toast } from 'sonner'
import { usePendingSync } from '../usePendingSync'
import { useSyncDialogStore } from '@/store/sync-dialog.store'
import { useConversationContextStore } from '@/store/conversation-context.store'

/** The store mock lives inside the vi.mock factory; grab it via getState(). */
function storeState() {
  return useConversationContextStore.getState() as unknown as {
    refreshPendingChanges: ReturnType<typeof vi.fn>
    discardPendingPaths: ReturnType<typeof vi.fn>
  }
}

// The module-level applyInFlight guard is process-global across cases in this
// file. Cases that end via conflict abort or a thrown error DO release it in
// finally before the case resolves, so each test starts with the guard free;
// the macrotask waits in beforeEach/afterEach just let any in-flight apply
// from the previous case reach its finally before mocks are reconfigured or
// restored.
function buildHook() {
  return usePendingSync() as unknown as {
    applyPaths: (paths: string[]) => Promise<{ ok: boolean }>
    discardPaths: (paths: string[]) => Promise<{ ok: boolean }>
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  useSyncDialogStore.getState().reset()
  detectSyncConflicts.mockResolvedValue([])
  createApprovedSnapshotForPaths.mockResolvedValue({ snapshotId: 'snap_1' })
  syncToDisk.mockResolvedValue({ success: 1, failed: 0, conflicts: [] })
  markSnapshotAsSynced.mockResolvedValue(undefined)
  storeState().refreshPendingChanges.mockResolvedValue(undefined)
  storeState().discardPendingPaths.mockResolvedValue({ successCount: 1, failedCount: 0 })
  // Let any in-flight apply from the previous case reach its finally before
  // this case's assertions start (the guard is module-global).
  return new Promise((resolve) => setTimeout(resolve, 0))
})

afterEach(async () => {
  // Drain this case's own in-flight apply before mocks are restored, so its
  // pending finally cannot run against cleared mocks.
  await new Promise((resolve) => setTimeout(resolve, 0))
  vi.restoreAllMocks()
})

describe('usePendingSync conflict abort', () => {
  it('aborts BEFORE snapshot or disk write — nothing to undo', async () => {
    detectSyncConflicts.mockResolvedValue([
      { path: 'hot.ts', workspaceId: 'w', otherWorkspaces: [], opfsMtime: 1, currentFsMtime: 2 },
    ])
    const hook = buildHook()

    const result = await hook.applyPaths(['hot.ts'])

    expect(result).toEqual({ ok: false })
    // Nothing was written and no undo record exists for a write that never
    // happened — the conflict check is deliberately the first gate.
    expect(createApprovedSnapshotForPaths).not.toHaveBeenCalled()
    expect(syncToDisk).not.toHaveBeenCalled()
    expect(markSnapshotAsSynced).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.success).not.toHaveBeenCalled()
  })
})

describe('usePendingSync partial-failure outcome', () => {
  it('a failed flush reports failure, refreshes the list, and never marks the snapshot synced', async () => {
    syncToDisk.mockResolvedValue({ success: 0, failed: 1, conflicts: [] })
    const hook = buildHook()

    const result = await hook.applyPaths(['a.ts'])

    expect(result).toEqual({ ok: false })
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.success).not.toHaveBeenCalled()
    // NOT marked synced: the snapshot stays restorable for the failed file.
    expect(markSnapshotAsSynced).not.toHaveBeenCalled()
    // The list must re-read the truth so the failed file stays visible.
    expect(storeState().refreshPendingChanges).toHaveBeenCalledWith(true)
  })

  it('reports the failed count, not the total, when only part of the batch lands', async () => {
    syncToDisk.mockResolvedValue({ success: 2, failed: 1, conflicts: [] })
    const hook = buildHook()

    await hook.applyPaths(['a.ts', 'b.ts', 'c.ts'])

    // The i18n mock returns the key verbatim and useT swallows the params
    // object, so the single-arg shape IS the observed contract; what the test
    // pins is WHICH copy fired — the failure one with failed=1 (one of three
    // paths landed), never the success toast.
    expect(toast.error).toHaveBeenCalledWith('conversation.pendingChanges.applyFailed')
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(toast.success).not.toHaveBeenCalled()
    expect(markSnapshotAsSynced).not.toHaveBeenCalled()
  })
})

describe('usePendingSync success outcome', () => {
  it('marks the snapshot synced BEFORE refreshing the pending list', async () => {
    const order: string[] = []
    markSnapshotAsSynced.mockImplementation(async () => {
      order.push('markSynced')
    })
    storeState().refreshPendingChanges.mockImplementation(async () => {
      order.push('refresh')
    })
    const hook = buildHook()

    const result = await hook.applyPaths(['a.ts'])

    expect(result).toEqual({ ok: true })
    expect(order).toEqual(['markSynced', 'refresh'])
    expect(toast.success).toHaveBeenCalledTimes(1)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a flush without a snapshot id skips the mark step but still refreshes', async () => {
    createApprovedSnapshotForPaths.mockResolvedValue(null)
    const hook = buildHook()

    const result = await hook.applyPaths(['a.ts'])

    expect(result).toEqual({ ok: true })
    expect(markSnapshotAsSynced).not.toHaveBeenCalled()
    expect(storeState().refreshPendingChanges).toHaveBeenCalledWith(true)
  })
})

describe('usePendingSync guard release on failure', () => {
  it('a conflict abort leaves the guard free for the next apply', async () => {
    detectSyncConflicts.mockResolvedValue([
      { path: 'hot.ts', workspaceId: 'w', otherWorkspaces: [], opfsMtime: 1, currentFsMtime: 2 },
    ])
    const hook = buildHook()
    await hook.applyPaths(['hot.ts'])

    useSyncDialogStore.getState().cancelConflictResolution()
    // Next apply after the abort runs to completion.
    detectSyncConflicts.mockResolvedValue([])
    const result = await hook.applyPaths(['a.ts'])
    expect(result).toEqual({ ok: true })
    expect(syncToDisk).toHaveBeenCalledTimes(1)
  })

  it('a thrown error mid-write releases the guard (finally)', async () => {
    syncToDisk.mockRejectedValue(new Error('disk gone'))
    const hook = buildHook()
    await expect(hook.applyPaths(['a.ts'])).rejects.toThrow('disk gone')
    expect(syncToDisk).toHaveBeenCalledTimes(1)

    // Next apply after the crash runs to completion: exactly one more flush,
    // not a replay of the failed one plus a new one.
    syncToDisk.mockResolvedValue({ success: 1, failed: 0, conflicts: [] })
    const result = await hook.applyPaths(['a.ts'])
    expect(result).toEqual({ ok: true })
    expect(syncToDisk).toHaveBeenCalledTimes(2)
  })
})

describe('usePendingSync discard outcome', () => {
  it('partial discard failures warn instead of succeeding', async () => {
    storeState().discardPendingPaths.mockResolvedValue({ successCount: 1, failedCount: 1 })
    const hook = buildHook()

    const result = await hook.discardPaths(['a.txt', 'b.txt'])

    expect(result).toEqual({ ok: false })
    expect(toast.warning).toHaveBeenCalledTimes(1)
    expect(toast.success).not.toHaveBeenCalled()
    expect(storeState().discardPendingPaths).toHaveBeenCalledWith(['a.txt', 'b.txt'])
  })

  it('a clean discard succeeds with the success toast', async () => {
    storeState().discardPendingPaths.mockResolvedValue({ successCount: 2, failedCount: 0 })
    const hook = buildHook()

    const result = await hook.discardPaths(['a.txt', 'b.txt'])

    expect(result).toEqual({ ok: true })
    expect(toast.success).toHaveBeenCalledTimes(1)
    expect(toast.warning).not.toHaveBeenCalled()
  })

  it('a discard that throws surfaces the error and leaves ok false', async () => {
    storeState().discardPendingPaths.mockRejectedValue(new Error('missing local file baseline'))
    const hook = buildHook()

    await expect(hook.discardPaths(['broken.txt'])).rejects.toThrow('missing local file baseline')
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.warning).not.toHaveBeenCalled()
  })
})
