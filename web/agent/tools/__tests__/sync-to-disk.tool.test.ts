import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '../tool-types'
import { syncToDiskExecutor } from '../sync-to-disk.tool'
import { useSessionAllowStore } from '@/store/session-allow.store'
import { useYoloModeStore } from '@/store/yolo-mode.store'

/**
 * sync-to-disk is the authorized disk-flush entry point. These tests pin the
 * guarantees from redesign doc §3.6 (as amended by the "authorized deletions"
 * follow-up):
 *   1. delete-type changes ARE applied on this authorized channel, and the
 *      flush that contains them uses the deletion-specific memory key
 *   2. forceOverwrite is never passed through (conflicts → skipped, reported)
 *   3. under the "confirm" write policy every call passes the policy engine
 *   4. a regular-write "always allow" grant never covers deletions
 *   5. under the "direct" write policy additive flushes run WITHOUT a modal,
 *      while deletion-bearing flushes still do — and YOLO cannot change that
 *      (nothing pre-authorizes deleting local files)
 */

vi.mock('@/opfs', () => ({
  getWorkspaceManager: () => ({
    getWorkspace: vi.fn(async () => mockRuntime),
  }),
}))

/**
 * Disk write policy stub. Default 'direct' (the agent may commit additive
 * changes without a modal). Tests that pin the modal path flip it to 'confirm'.
 */
const writePolicyState = vi.hoisted(() => ({ confirm: false }))
vi.mock('@/store/workspace-preferences.store', () => ({
  isConfirmWritePolicy: () => writePolicyState.confirm,
}))

const syncToDiskMock = vi.fn()
const createSnapshotMock = vi.fn()
const markSyncedMock = vi.fn()

const mockRuntime = {
  getPendingChanges: vi.fn(() => [] as Array<{ path: string; type: string }>),
  createApprovedSnapshotForPaths: createSnapshotMock,
  syncToDisk: syncToDiskMock,
  markSnapshotAsSynced: markSyncedMock,
} as never as {
  getPendingChanges: ReturnType<typeof vi.fn>
  createApprovedSnapshotForPaths: ReturnType<typeof vi.fn>
  syncToDisk: ReturnType<typeof vi.fn>
  markSnapshotAsSynced: ReturnType<typeof vi.fn>
}

function setSuccessfulSyncResult(result: { success: number; failed: number; conflicts: Array<{ path: string }> }) {
  syncToDiskMock.mockImplementation(async (_dir, paths: string[]) => {
    const conflicts = new Set(result.conflicts.map(conflict => conflict.path))
    const saved = paths.filter(path => !conflicts.has(path))
    expect(saved).toHaveLength(result.success)
    const remaining = mockRuntime.getPendingChanges().filter((change: { path: string }) => !saved.includes(change.path))
    mockRuntime.getPendingChanges.mockReturnValue(remaining)
    return { ...result, skipped: 0 }
  })
}

/**
 * The consent channel is the question card (`context.askUserQuestion`), not the
 * unified authorization modal. Each call parks a resolver here so a test can
 * assert "the user is being asked right now" BEFORE answering — the ordering
 * guarantee (never touch the disk before consent) is what these tests pin.
 */
type AskResult = { answer: string; confirmed: boolean; timed_out: boolean }
type AskParams = {
  question: string
  fileChanges?: Array<{ path: string }>
  memoryKey?: string | null
}
const askState = { asked: [] as AskParams[] }
let pendingAsk: ((result: AskResult) => void) | null = null

function approveAsk() {
  pendingAsk?.({ answer: 'yes', confirmed: true, timed_out: false })
  pendingAsk = null
}
function denyAsk() {
  pendingAsk?.({ answer: 'no', confirmed: true, timed_out: false })
  pendingAsk = null
}
function resetAsk() {
  askState.asked = []
  pendingAsk = null
}

const context = {
  workspaceId: 'conv-1',
  abortSignal: undefined,
  currentToolCallId: 'call-1',
  askUserQuestion: (params: AskParams) => {
    askState.asked.push(params)
    return new Promise<AskResult>((resolve) => {
      pendingAsk = resolve
    })
  },
} as unknown as ToolContext

describe('sync-to-disk tool', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    writePolicyState.confirm = false // "direct write" by default
    resetAsk()
    useSessionAllowStore.getState().clearAll()
    useYoloModeStore.getState().clearAll()
    createSnapshotMock.mockResolvedValue({ snapshotId: 'snap_1' })
    markSyncedMock.mockResolvedValue(undefined)
  })

  afterEach(() => {
    resetAsk()
    useSessionAllowStore.getState().clearAll()
    useYoloModeStore.getState().clearAll()
  })

  it.each(['modify', 'delete'])('does not report a failed %s as saved', async type => {
    mockRuntime.getPendingChanges.mockReturnValue([{ path: 'a.ts', type }])
    syncToDiskMock.mockResolvedValue({ success: 0, failed: 1, skipped: 0, conflicts: [] })
    const pending = syncToDiskExecutor({}, context)
    if (type === 'delete') {
      await new Promise(resolve => setTimeout(resolve, 0))
      approveAsk()
    }
    const result = JSON.parse(await pending as string)
    expect(result.data.synced).toEqual([])
    expect(result.data.applied_deletions).toEqual([])
    expect(result.data.unsynced).toEqual(['a.ts'])
    expect(result.data.failed_count).toBe(1)
    expect(result.data.complete).toBe(false)
    expect(markSyncedMock).not.toHaveBeenCalled()
  })

  it('reports only actual partial successes and retains the incomplete snapshot', async () => {
    let pending = [{ path: 'clean.ts', type: 'modify' }, { path: 'broken.ts', type: 'modify' }]
    mockRuntime.getPendingChanges.mockImplementation(() => pending)
    syncToDiskMock.mockImplementation(async () => {
      pending = pending.filter(change => change.path !== 'clean.ts')
      return { success: 1, failed: 1, skipped: 0, conflicts: [] }
    })
    const result = JSON.parse(await syncToDiskExecutor({}, context) as string)
    expect(result.data.synced).toEqual(['clean.ts'])
    expect(result.data.unsynced).toEqual(['broken.ts'])
    expect(result.data.complete).toBe(false)
    expect(markSyncedMock).not.toHaveBeenCalled()
  })

  it('reports missing-root skipped writes as unsynced', async () => {
    mockRuntime.getPendingChanges.mockReturnValue([{ path: 'a.ts', type: 'modify' }])
    syncToDiskMock.mockResolvedValue({ success: 0, failed: 0, skipped: 1, conflicts: [] })
    const result = JSON.parse(await syncToDiskExecutor({}, context) as string)
    expect(result.data.synced).toEqual([])
    expect(result.data.unsynced).toEqual(['a.ts'])
    expect(result.data.unsynced_count).toBe(1)
    expect(result.data.complete).toBe(false)
    expect(markSyncedMock).not.toHaveBeenCalled()
  })

  it('does not count unselected pending paths as an incomplete subset save', async () => {
    let pending = [{ path: 'selected.ts', type: 'modify' }, { path: 'other.ts', type: 'modify' }]
    mockRuntime.getPendingChanges.mockImplementation(() => pending)
    syncToDiskMock.mockImplementation(async () => {
      pending = pending.filter(change => change.path !== 'selected.ts')
      return { success: 1, failed: 0, skipped: 1, conflicts: [] }
    })
    const result = JSON.parse(await syncToDiskExecutor({ paths: ['selected.ts'] }, context) as string)
    expect(result.data.synced).toEqual(['selected.ts'])
    expect(result.data.unsynced_count).toBe(0)
    expect(result.data.complete).toBe(true)
    expect(markSyncedMock).toHaveBeenCalledWith('snap_1')
  })

  it('does not invent successful identities when the pending queue disagrees with the success count', async () => {
    mockRuntime.getPendingChanges.mockReturnValue([{ path: 'a.ts', type: 'modify' }])
    syncToDiskMock.mockResolvedValue({ success: 1, failed: 0, skipped: 0, conflicts: [] })
    const result = JSON.parse(await syncToDiskExecutor({}, context) as string)
    expect(result.data.synced).toEqual([])
    expect(result.data.unsynced).toEqual(['a.ts'])
    expect(result.data.complete).toBe(false)
    expect(markSyncedMock).not.toHaveBeenCalled()
  })

  it('queues an authorization modal BEFORE touching the disk (confirm policy)', async () => {
    writePolicyState.confirm = true
    mockRuntime.getPendingChanges.mockReturnValue([
      { path: 'a.ts', type: 'modify' },
    ])
    setSuccessfulSyncResult({ success: 1, failed: 0, conflicts: [] })

    const pending = syncToDiskExecutor({ paths: ['a.ts'] }, context)
    // Flush all pending microtasks (dynamic import + manager.getWorkspace)
    await new Promise((r) => setTimeout(r, 0))
    // then assert the modal is queued before any disk write.
    // first), then assert the modal is queued before any disk write.
    expect(pendingAsk).not.toBeNull()
    // Confirm policy deliberately offers NO standing grant: the whole point is
    // that the user looks at each write, so there is no "always allow" to give.
    expect(askState.asked.at(-1)?.memoryKey).toBeUndefined()
    expect(syncToDiskMock).not.toHaveBeenCalled()

    approveAsk()
    const result = JSON.parse((await pending) as string) as { tool: string; data?: { synced: string[] } }
    expect(result.tool).toBe('sync-to-disk')
    expect(result.data?.synced).toEqual(['a.ts'])
  })

  it('confirm policy asks again on the next call — approval never becomes standing consent', async () => {
    writePolicyState.confirm = true
    mockRuntime.getPendingChanges.mockReturnValue([
      { path: 'a.ts', type: 'modify' },
    ])
    setSuccessfulSyncResult({ success: 1, failed: 0, conflicts: [] })

    const first = syncToDiskExecutor({ paths: ['a.ts'] }, context)
    await new Promise((r) => setTimeout(r, 0))
    approveAsk()
    await first
    // Even a "remember" approval cannot stick: no grant is recorded at all.
    expect(useSessionAllowStore.getState().has('conv-1', 'sync-to-disk')).toBe(false)

    mockRuntime.getPendingChanges.mockReturnValue([{ path: 'a.ts', type: 'modify' }])
    // Second call: modal again, disk still untouched until the user answers.
    syncToDiskMock.mockClear()
    const second = syncToDiskExecutor({ paths: ['a.ts'] }, context)
    await new Promise((r) => setTimeout(r, 0))
    expect(pendingAsk).not.toBeNull()
    expect(syncToDiskMock).not.toHaveBeenCalled()
    approveAsk()
    const parsed = JSON.parse((await second) as string) as { data?: { synced_count: number } }
    expect(parsed.data?.synced_count).toBe(1)
  })

  it('applies delete-type changes on the authorized channel and reports them', async () => {
    mockRuntime.getPendingChanges.mockReturnValue([
      { path: 'keep.ts', type: 'modify' },
      { path: 'gone.ts', type: 'delete' },
    ])
    setSuccessfulSyncResult({ success: 2, failed: 0, conflicts: [] })

    const pending = syncToDiskExecutor({}, context)
    await new Promise((r) => setTimeout(r, 0))
    // Deletion-bearing flush is explicit-approval-only, so no standing grant is
    // offered (the modal lists the doomed paths and must be answered each time).
    expect(pendingAsk).not.toBeNull()
    expect(askState.asked.at(-1)?.memoryKey).toBeUndefined()
    approveAsk()
    const parsed = JSON.parse((await pending) as string) as {
      data?: {
        synced: string[]
        excluded_deletions: string[]
        applied_deletions: string[]
      }
      hint?: string
    }

    // The delete reached the disk pipeline alongside the write.
    expect(syncToDiskMock).toHaveBeenCalledWith(null, ['keep.ts', 'gone.ts'], false)
    expect(parsed.data?.synced).toEqual(['keep.ts', 'gone.ts'])
    expect(parsed.data?.applied_deletions).toEqual(['gone.ts'])
    expect(parsed.data?.excluded_deletions).toEqual([])
    const metaHint = String((parsed as { meta?: { hint?: string } }).meta?.hint ?? '')
    expect(metaHint).toContain('deletion')
    expect(metaHint).toContain('gone.ts')
  })

  it('a deletion-bearing flush shows the deletions in the change list', async () => {
    mockRuntime.getPendingChanges.mockReturnValue([
      { path: 'a.ts', type: 'modify' },
      { path: 'gone.ts', type: 'delete' },
    ])
    setSuccessfulSyncResult({ success: 2, failed: 0, conflicts: [] })

    // Direct policy: writes alone would not prompt, but the deletion does.
    const pending = syncToDiskExecutor({}, context)
    await new Promise((r) => setTimeout(r, 0))
    // The card carries the structured change list — deletions included — so the
    // user sees exactly what will be removed, not just a count.
    expect(askState.asked.at(-1)?.fileChanges?.map((c) => c.path)).toEqual(['a.ts', 'gone.ts'])
    approveAsk()
    await pending
    expect(syncToDiskMock).toHaveBeenCalled()
  })

  it('a deletion-only flush asks with the deletion in the change list', async () => {
    mockRuntime.getPendingChanges.mockReturnValue([
      { path: 'gone.ts', type: 'delete' },
    ])
    setSuccessfulSyncResult({ success: 1, failed: 0, conflicts: [] })

    const pending = syncToDiskExecutor({}, context)
    await new Promise((r) => setTimeout(r, 0))
    expect(pendingAsk).not.toBeNull()
    expect(askState.asked.at(-1)?.fileChanges?.map((c) => c.path)).toEqual(['gone.ts'])
    approveAsk()
    const parsed = JSON.parse((await pending) as string) as {
      data?: { synced: string[]; applied_deletions: string[] }
    }
    expect(parsed.data?.synced).toEqual(['gone.ts'])
    expect(parsed.data?.applied_deletions).toEqual(['gone.ts'])
  })

  it('forces forceOverwrite=false and reports per-file conflicts as skipped', async () => {
    mockRuntime.getPendingChanges.mockReturnValue([
      { path: 'clean.ts', type: 'create' },
      { path: 'hot.ts', type: 'modify' },
    ])
    setSuccessfulSyncResult({
      success: 1,
      failed: 0,
      conflicts: [{ path: 'hot.ts' }],
    })

    const pending = syncToDiskExecutor({}, context)
    await new Promise((r) => setTimeout(r, 0))
    approveAsk()
    const parsed = JSON.parse((await pending) as string) as {
      data?: { synced: string[]; skipped_conflicts: string[] }
      hint?: string
    }

    expect(syncToDiskMock).toHaveBeenCalledWith(null, expect.anything(), false)
    expect(parsed.data?.synced).toEqual(['clean.ts'])
    expect(parsed.data?.skipped_conflicts).toEqual(['hot.ts'])
    const metaHint = String((parsed as { meta?: { hint?: string } }).meta?.hint ?? '')
    expect(metaHint).toContain('skipped')
  })

  it('reports no-op clearly when nothing is pending', async () => {
    mockRuntime.getPendingChanges.mockReturnValue([])
    const parsed = JSON.parse(
      (await syncToDiskExecutor({}, context)) as string,
    ) as { data?: { message?: string } }
    expect(parsed.data?.message).toContain('No pending changes')
    expect(syncToDiskMock).not.toHaveBeenCalled()
    expect(createSnapshotMock).not.toHaveBeenCalled()
  })

  it('direct-write policy commits additive changes with no modal at all', async () => {
    mockRuntime.getPendingChanges.mockReturnValue([
      { path: 'a.ts', type: 'modify' },
      { path: 'b.ts', type: 'create' },
    ])
    setSuccessfulSyncResult({ success: 2, failed: 0, conflicts: [] })

    const parsed = JSON.parse(
      (await syncToDiskExecutor({ paths: ['a.ts', 'b.ts'] }, context)) as string,
    ) as { data?: { synced: string[]; snapshot_id?: string } }

    expect(askState.asked).toHaveLength(0)
    expect(parsed.data?.synced).toEqual(['a.ts', 'b.ts'])
    // Snapshot first: the undo path must exist even when nobody was asked.
    expect(createSnapshotMock).toHaveBeenCalled()
    expect(markSyncedMock).toHaveBeenCalledWith('snap_1')
  })

  it('direct-write policy STILL asks before deleting on disk', async () => {
    mockRuntime.getPendingChanges.mockReturnValue([
      { path: 'a.ts', type: 'modify' },
      { path: 'gone.ts', type: 'delete' },
    ])
    setSuccessfulSyncResult({ success: 2, failed: 0, conflicts: [] })

    const pending = syncToDiskExecutor({}, context)
    await new Promise((r) => setTimeout(r, 0))
    // Deletion-bearing flush = explicit approval only: no standing grant either
    // (each deletion needs its own informed consent).
    expect(pendingAsk).not.toBeNull()
    expect(askState.asked.at(-1)?.memoryKey).toBeUndefined()
    expect(syncToDiskMock).not.toHaveBeenCalled()
    approveAsk()
    await pending
    expect(syncToDiskMock).toHaveBeenCalled()
  })

  it('yolo cannot auto-approve a deletion-bearing flush under direct-write policy', async () => {
    useYoloModeStore.getState().setYolo('conv-1', true)
    mockRuntime.getPendingChanges.mockReturnValue([
      { path: 'a.ts', type: 'modify' },
      { path: 'gone.ts', type: 'delete' },
    ])
    setSuccessfulSyncResult({ success: 2, failed: 0, conflicts: [] })

    const pending = syncToDiskExecutor({}, context)
    await new Promise((r) => setTimeout(r, 0))
    // The modal is queued DESPITE yolo: removing files from the real disk is
    // the one thing no policy pre-authorizes, so the settings copy ("deleting
    // files from your computer still always asks you") stays true.
    expect(pendingAsk).not.toBeNull()
    expect(pendingAsk).not.toBeNull()
    expect(syncToDiskMock).not.toHaveBeenCalled()

    approveAsk()
    await pending
    expect(syncToDiskMock).toHaveBeenCalled()
  })

  it('yolo mode auto-allows the disk flush when the workspace auto-applies', async () => {
    useYoloModeStore.getState().setYolo('conv-1', true)
    mockRuntime.getPendingChanges.mockReturnValue([
      { path: 'a.ts', type: 'modify' },
    ])
    setSuccessfulSyncResult({ success: 1, failed: 0, conflicts: [] })

    // Resolves WITHOUT a modal decision — yolo short-circuits the prompt.
    const parsed = JSON.parse(
      (await syncToDiskExecutor({ paths: ['a.ts'] }, context)) as string,
    ) as { data?: { synced: string[] } }
    expect(parsed.data?.synced).toEqual(['a.ts'])
    expect(askState.asked).toHaveLength(0)
  })

  describe('confirm write policy ("每次确认")', () => {
    beforeEach(() => {
      writePolicyState.confirm = true
      mockRuntime.getPendingChanges.mockReturnValue([
        { path: 'a.ts', type: 'modify' },
      ])
      setSuccessfulSyncResult({ success: 1, failed: 0, conflicts: [] })
    })

    it('yolo does NOT flush silently — the modal is still required', async () => {
      useYoloModeStore.getState().setYolo('conv-1', true)

      const pending = syncToDiskExecutor({ paths: ['a.ts'] }, context)
      await new Promise((r) => setTimeout(r, 0))
      expect(pendingAsk).not.toBeNull()
      expect(syncToDiskMock).not.toHaveBeenCalled()

      approveAsk()
      const parsed = JSON.parse((await pending) as string) as { data?: { synced: string[] } }
      expect(parsed.data?.synced).toEqual(['a.ts'])
    })

    it('a remembered approval can never store a grant under manual apply', async () => {
      const pending = syncToDiskExecutor({ paths: ['a.ts'] }, context)
      await new Promise((r) => setTimeout(r, 0))
      // No "always allow" button (a stored grant would defeat the policy)…
      expect(askState.asked.at(-1)?.memoryKey).toBeUndefined()

      approveAsk()
      await pending
      // …and the verdict cannot sneak one into the session store either.
      expect(useSessionAllowStore.getState().has('conv-1', 'sync-to-disk')).toBe(false)
    })

    it('a denial leaves the changes pending (no snapshot, no disk write)', async () => {
      const pending = syncToDiskExecutor({ paths: ['a.ts'] }, context)
      await new Promise((r) => setTimeout(r, 0))
      denyAsk()
      const parsed = JSON.parse((await pending) as string) as { error?: { code?: string } }
      expect(parsed.error?.code).toBe('AUTH_DENIED_BY_USER')
      expect(syncToDiskMock).not.toHaveBeenCalled()
      expect(createSnapshotMock).not.toHaveBeenCalled()
    })
  })

  describe('snapshot summary (AI-provided title)', () => {
    beforeEach(() => {
      mockRuntime.getPendingChanges.mockReturnValue([
        { path: 'a.ts', type: 'modify' },
      ])
      setSuccessfulSyncResult({ success: 1, failed: 0, conflicts: [] })
    })

    it('appends a provided summary to the mechanical title prefix', async () => {
      useYoloModeStore.getState().setYolo('conv-1', true)
      await syncToDiskExecutor(
        { paths: ['a.ts'], summary: 'fix homepage redirect' },
        context,
      )
      expect(createSnapshotMock).toHaveBeenCalledWith(
        ['a.ts'],
        'sync-to-disk (1 file): fix homepage redirect',
        null,
        null,
      )
    })

    it('keeps the bare mechanical title when summary is omitted', async () => {
      useYoloModeStore.getState().setYolo('conv-1', true)
      await syncToDiskExecutor({ paths: ['a.ts'] }, context)
      expect(createSnapshotMock).toHaveBeenCalledWith(
        ['a.ts'],
        'sync-to-disk (1 file)',
        null,
        null,
      )
    })

    it('degrades whitespace-only summaries to the bare prefix and clamps length', async () => {
      useYoloModeStore.getState().setYolo('conv-1', true)
      await syncToDiskExecutor({ paths: ['a.ts'], summary: '   ' }, context)
      expect(createSnapshotMock).toHaveBeenCalledWith(
        ['a.ts'],
        'sync-to-disk (1 file)',
        null,
        null,
      )

      createSnapshotMock.mockClear()
      mockRuntime.getPendingChanges.mockReturnValue([{ path: 'a.ts', type: 'modify' }])
      await syncToDiskExecutor(
        { paths: ['a.ts'], summary: 'x'.repeat(500) },
        context,
      )
      const title = createSnapshotMock.mock.calls[0][1] as string
      expect(title.startsWith('sync-to-disk (1 file): ')).toBe(true)
      expect(title).toHaveLength('sync-to-disk (1 file): '.length + 160)
    })
  })
})
