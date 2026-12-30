/**
 * Shared snapshot op helpers — badge class, icon, and title.
 *
 * Extracted from byte-identical copies in RunChangesCard and
 * SnapshotDetailDrawer/SnapshotList (issue #626) so badge colours, icons and
 * the auto-snapshot title only have one definition.
 */

import { Plus, ArrowRightLeft, Trash2 } from 'lucide-react'

import type { SnapshotRecord } from '@/sqlite/repositories/fs-overlay.repository'
import { useT } from '@/i18n'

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

export function getSnapshotTitle(
  snapshot: Pick<SnapshotRecord, 'summary' | 'opCount'>,
  t: ReturnType<typeof useT>
): string {
  return (
    snapshot.summary || t('sidebar.snapshotList.autoSnapshotTitle', { count: snapshot.opCount })
  )
}
