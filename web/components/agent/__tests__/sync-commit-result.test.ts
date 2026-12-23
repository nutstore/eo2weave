import { describe, expect, it } from 'vitest'
import { getSyncCommitResult } from '../sync-commit-result'

describe('successful sync commit snapshots', () => {
  it('does not promote a snapshot when every selected path conflicted', () => {
    expect(
      getSyncCommitResult(
        'sync-to-disk',
        JSON.stringify({
          ok: true,
          data: { snapshot_id: 'unsynced', synced: [], synced_count: 0, conflicts: ['a.ts'] },
        })
      )
    ).toBeNull()
  })

  it('returns the snapshot of files actually written to disk', () => {
    expect(
      getSyncCommitResult(
        'sync-to-disk',
        JSON.stringify({
          ok: true,
          data: { snapshot_id: 'written', synced: ['a.ts'], synced_count: 1 },
        })
      )
    ).toEqual({ snapshotId: 'written', syncedPaths: ['a.ts'] })
  })
})
