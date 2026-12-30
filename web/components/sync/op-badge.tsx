/**
 * Snapshot op helpers — badge colour, icon and display title for one snapshot
 * operation.
 *
 * All three existed as private, byte-identical copies in two places: the agent
 * stream's "what this run changed" card (`RunChangesCard`) and the save-history
 * surface (`SnapshotDetailDrawer`, `SnapshotList`). Every badge-colour or icon
 * tweak therefore had to be made twice, and the copies could silently drift.
 * They live here once; callers pass the operation type or the snapshot in.
 */

import { ArrowRightLeft, Plus, Trash2 } from 'lucide-react'
import type { SnapshotRecord } from '@/sqlite/repositories/fs-overlay.repository'
import type { useT } from '@/i18n'

/** Badge classes for an operation type; unknown ops fall back to a muted chip. */
export function getOpBadgeCls(opType: string): string {
  switch (opType) {
    case 'create':
      return 'bg-emerald-50 text-emerald-600 dark:bg-emerald-900/20 dark:text-emerald-400'
    case 'modify':
      return 'bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400'
    case 'delete':
      return 'bg-red-50 text-red-600 dark:bg-red-900/20 dark:text-red-400'
    default:
      return 'bg-muted text-secondary'
  }
}

/** Badge icon for an operation type; unknown ops render no icon. */
export function getOpIcon(opType: string) {
  switch (opType) {
    case 'create':
      return <Plus className="h-3 w-3 text-emerald-500" />
    case 'modify':
      return <ArrowRightLeft className="h-3 w-3 text-blue-500" />
    case 'delete':
      return <Trash2 className="h-3 w-3 text-red-500" />
    default:
      return null
  }
}

/** Snapshot title: the recorded summary, else the auto-snapshot label. */
export function getSnapshotTitle(
  snapshot: Pick<SnapshotRecord, 'summary' | 'opCount'>,
  t: ReturnType<typeof useT>
): string {
  return (
    snapshot.summary || t('sidebar.snapshotList.autoSnapshotTitle', { count: snapshot.opCount })
  )
}
