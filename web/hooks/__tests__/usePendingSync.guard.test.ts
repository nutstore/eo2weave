import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * usePendingSync concurrency guard — pure control-flow, no rendering.
 *
 * The strip, the diff pane's row actions and its batch bar each instantiate
 * their own `usePendingSync`, so per-hook `busy` state cannot see a write
 * armed elsewhere. These tests pin the module-level in-flight guard: a second
 * applyPaths while the first is still running must be a no-op, and the guard
 * must release when the first write finishes (success, partial failure or a
 * thrown error) so later applies still work.
 */

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
vi.mock('@/i18n', () => ({ useT: () => (key: string) => key }))
// usePendingSync's only React usage is useState(busy) — a render-detail this
// guard test does not care about. Swap in a no-op stand-in so the hook body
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
    refreshPendingChanges: async () => {},
    discardPendingPaths: async () => ({ successCount: 0, failedCount: 0 }),
    showDiffPreview: vi.fn(),
  }
  const useConversationContextStore = (selector?: (s: typeof storeState) => unknown) =>
    selector ? selector(storeState) : storeState
  return {
    getActiveConversation: vi.fn(async () => ({
      conversation: {
        getNativeDirectoryHandle: async () => ({}),
        getPendingChanges: () =>
          ['a.ts', 'b.ts', 'c.ts', 'hot.ts', 'c.txt'].map((path) => ({ path, type: 'modify' })),
        detectSyncConflicts,
        createApprovedSnapshotForPaths,
        syncToDisk,
        markSnapshotAsSynced,
      },
    })),
    useConversationContextStore: Object.assign(useConversationContextStore, {
      getState: () => storeState,
      // Test accessor for asserting the conflict routing.
      __showDiffPreview: storeState.showDiffPreview,
    }),
  }
})

import { usePendingSync } from '../usePendingSync'
import { useSyncDialogStore } from '@/store/sync-dialog.store'

beforeEach(() => {
  vi.clearAllMocks()
  useSyncDialogStore.getState().reset()
  detectSyncConflicts.mockResolvedValue([])
  createApprovedSnapshotForPaths.mockResolvedValue({ snapshotId: 'snap' })
  syncToDisk.mockResolvedValue({ success: 1, failed: 0, conflicts: [] })
  markSnapshotAsSynced.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
})

// renderHook is a render-layer affordance; usePendingSync only reads two
// store fields via selectors our mock answers with the plain store object,
// so invoking it as a function is enough to get the real applyPaths.
function buildHook() {
  return usePendingSync() as unknown as {
    applyPaths: (paths: string[]) => Promise<{ ok: boolean }>
  }
}

describe('usePendingSync applyPaths in-flight guard', () => {
  it('rejects simultaneous calls while the first conflict preflight is unresolved', async () => {
    let releasePreflight!: () => void
    const preflight = new Promise<[]>((resolve) => {
      releasePreflight = () => resolve([])
    })
    detectSyncConflicts.mockReturnValue(preflight)
    const first = buildHook().applyPaths(['a.ts'])
    await vi.waitFor(() => expect(detectSyncConflicts).toHaveBeenCalledTimes(1))
    const second = buildHook().applyPaths(['a.ts'])
    releasePreflight()
    expect(await Promise.all([first, second])).toEqual([{ ok: true }, { ok: false }])
    expect(createApprovedSnapshotForPaths).toHaveBeenCalledTimes(1)
    expect(syncToDisk).toHaveBeenCalledTimes(1)
  })

  it('a second apply while the first is in flight is rejected, not double-flushed', async () => {
    let releaseSync: (() => void) | null = null
    syncToDisk.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseSync = () => resolve({ success: 1, failed: 0, conflicts: [] })
        })
    )
    const first = buildHook()
    const second = buildHook()

    const p1 = first.applyPaths(['a.ts'])
    // Wait until the first apply has claimed the guard (past conflict check).
    await vi.waitFor(() => expect(syncToDisk).toHaveBeenCalledTimes(1))
    const r2 = await second.applyPaths(['a.ts'])

    expect(r2).toEqual({ ok: false })
    expect(syncToDisk).toHaveBeenCalledTimes(1)

    releaseSync!()
    const r1 = await p1
    expect(r1).toEqual({ ok: true })
  })

  it('releases the guard after preflight finds no active workspace', async () => {
    const { getActiveConversation } = await import('@/store/conversation-context.store')
    vi.mocked(getActiveConversation).mockResolvedValueOnce(undefined)
    expect(await buildHook().applyPaths(['a.ts'])).toEqual({ ok: false })
    expect(await buildHook().applyPaths(['a.ts'])).toEqual({ ok: true })
  })

  it('releases the guard when loading the workspace throws', async () => {
    const { getActiveConversation } = await import('@/store/conversation-context.store')
    vi.mocked(getActiveConversation).mockRejectedValueOnce(new Error('workspace unavailable'))
    await expect(buildHook().applyPaths(['a.ts'])).rejects.toThrow('workspace unavailable')
    expect(await buildHook().applyPaths(['a.ts'])).toEqual({ ok: true })
  })

  it('the guard releases after success, so a later apply runs', async () => {
    const hook = buildHook()
    await hook.applyPaths(['a.ts'])
    expect(syncToDisk).toHaveBeenCalledTimes(1)

    const r2 = await hook.applyPaths(['b.ts'])
    expect(r2).toEqual({ ok: true })
    expect(syncToDisk).toHaveBeenCalledTimes(2)
  })

  it('the guard releases after a partial failure', async () => {
    syncToDisk.mockResolvedValue({ success: 0, failed: 1, conflicts: [] })
    const hook = buildHook()
    const r1 = await hook.applyPaths(['a.ts'])
    expect(r1).toEqual({ ok: false })

    syncToDisk.mockResolvedValue({ success: 1, failed: 0, conflicts: [] })
    const r2 = await hook.applyPaths(['a.ts'])
    expect(r2).toEqual({ ok: true })
  })

  it('the guard releases when syncToDisk throws', async () => {
    syncToDisk.mockRejectedValue(new Error('disk gone'))
    const hook = buildHook()
    await expect(hook.applyPaths(['a.ts'])).rejects.toThrow('disk gone')

    syncToDisk.mockResolvedValue({ success: 1, failed: 0, conflicts: [] })
    const r2 = await hook.applyPaths(['a.ts'])
    expect(r2).toEqual({ ok: true })
  })

  it('routes to the first conflicting file instead of the drawer', async () => {
    detectSyncConflicts.mockResolvedValue([
      { path: 'c.txt', workspaceId: 'w', otherWorkspaces: [], opfsMtime: 1, currentFsMtime: 2 },
    ])
    const { useConversationContextStore } = await import('@/store/conversation-context.store')
    const showDiffPreview = (
      useConversationContextStore as unknown as { __showDiffPreview: ReturnType<typeof vi.fn> }
    ).__showDiffPreview
    const hook = buildHook()
    const r = await hook.applyPaths(['c.txt'])

    expect(r).toEqual({ ok: false })
    expect(syncToDisk).not.toHaveBeenCalled()
    expect(showDiffPreview).toHaveBeenCalledWith('c.txt')
  })
})
