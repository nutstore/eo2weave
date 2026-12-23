// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ToolContext } from '@/agent/tools/tool-types'
import { syncToDiskExecutor } from '@/agent/tools/sync-to-disk.tool'
import { getSyncCommitResult } from '../sync-commit-result'
import { RunChangesCard } from '../RunChangesCard'

const mocks = vi.hoisted(() => ({
  pending: true,
  hotType: 'modify',
  getContent: vi.fn(async (_snapshotId: string, path: string) => ({
    path,
    beforeContentKind: 'text',
    afterContentKind: 'text',
    beforeContentText: 'before',
    afterContentText: 'after',
  })),
  snapshotFiles: [] as Array<Record<string, unknown>>,
  createSnapshot: vi.fn(async (paths: string[]) => {
    mocks.snapshotFiles = paths.map((path) => ({
      path,
      opType: path === 'hot.ts' ? mocks.hotType : 'modify',
      createdAt: 1,
      beforeContentKind: 'text',
      beforeContentSize: 10,
      afterContentKind: 'text',
      afterContentSize: 12,
    }))
    return { snapshotId: 'partial-snapshot' }
  }),
  markSynced: vi.fn(async () => {}),
}))
vi.mock('@/opfs', () => ({
  getWorkspaceManager: async () => ({
    getWorkspace: async () => ({
      getPendingChanges: () =>
        mocks.pending
          ? [
              { path: 'clean.ts', type: 'modify' },
              { path: 'hot.ts', type: mocks.hotType },
            ]
          : [{ path: 'hot.ts', type: mocks.hotType }],
      createApprovedSnapshotForPaths: mocks.createSnapshot,
      syncToDisk: async () => {
        mocks.pending = false
        return { success: 1, failed: 1, skipped: 0, conflicts: [{ path: 'hot.ts' }] }
      },
      markSnapshotAsSynced: mocks.markSynced,
    }),
  }),
}))
vi.mock('@/store/conversation-context.store', () => ({
  useConversationContextStore: { getState: () => ({ refreshPendingChanges: async () => {} }) },
}))
vi.mock('@/store/workspace-preferences.store', () => ({ isConfirmWritePolicy: () => false }))
vi.mock('@/sqlite/repositories/fs-overlay.repository', () => ({
  getFSOverlayRepository: () => ({
    listSnapshotFiles: async () => mocks.snapshotFiles,
    getSnapshotFileContent: mocks.getContent,
    snapshotExists: async () => true,
  }),
}))
vi.mock('@/i18n', () => ({ useT: () => (key: string) => key }))
vi.mock('@/components/sync/LazyDiffViewer', () => ({ default: () => <div /> }))
beforeEach(() => {
  vi.clearAllMocks()
  mocks.pending = true
})
afterEach(cleanup)

it.each(['modify', 'delete'])(
  'excludes a conflicting %s from saved counts, files, badges and expanded diffs',
  async (hotType) => {
    mocks.hotType = hotType
    const raw = (await syncToDiskExecutor({}, {
      workspaceId: 'workspace-a',
      // A delete-bearing flush asks through the question card; this test is about
      // the commit card, so consent is a given.
      askUserQuestion: async () => ({ answer: 'yes', confirmed: true }),
    } as unknown as ToolContext)) as string
    const result = JSON.parse(raw)
    expect(result.data.synced).toEqual(['clean.ts'])
    expect(result.data.skipped_conflicts).toEqual(['hot.ts'])
    const commit = getSyncCommitResult('sync-to-disk', raw)
    expect(commit).toEqual({ snapshotId: 'partial-snapshot', syncedPaths: ['clean.ts'] })
    const view = render(
      <RunChangesCard
        snapshotId={commit!.snapshotId}
        syncedPaths={commit!.syncedPaths}
        defaultExpanded
      />
    )
    await vi.waitFor(() => expect(screen.getByTitle('clean.ts')).toBeTruthy())
    expect(screen.queryByTitle('hot.ts')).toBeNull()
    expect(view.container.querySelectorAll('li')).toHaveLength(1)
    expect(mocks.snapshotFiles).toHaveLength(2)
    expect(mocks.markSynced).not.toHaveBeenCalled()
    expect(view.container.textContent).not.toContain('conflict')
    expect(view.container.textContent).not.toContain('runChanges.fileOpDelete')
    expect(view.container.textContent).toContain('~1')
    expect(view.container.textContent).not.toContain('~2')
    fireEvent.click(screen.getByRole('button', { name: 'runChanges.expandAllDiffs' }))
    await vi.waitFor(() =>
      expect(mocks.getContent).toHaveBeenCalledWith('partial-snapshot', 'clean.ts')
    )
    expect(mocks.getContent).toHaveBeenCalledTimes(1)
  }
)
