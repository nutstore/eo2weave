/**
 * Removal-confirmation bubble for a mounted workspace root.
 *
 * Shared by FolderSelector (composer popover) and the sidebar root-row context
 * menu so both entries show identical copy, unsynced-change warnings, and the
 * "review changes first" escape hatch.
 */

import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import type { RootRemovalConfirmation } from '@/components/layout/useRootRemovalConfirmation'

export function RootRemovalConfirmDialog({
  anchor,
  confirmation,
  t,
}: {
  /** Element the bubble anchors to (the control that triggered the removal) */
  anchor: HTMLElement | null
  confirmation: RootRemovalConfirmation
  t: (key: string, params?: Record<string, string | number>) => string
}) {
  const { pendingRemoval, removalPendingCount, confirmRemoval, cancelRemoval, reviewPendingFirst } =
    confirmation

  return (
    <ConfirmDialog
      open={!!pendingRemoval}
      anchor={anchor}
      title={t('projectRoots.removeRoot')}
      description={
        pendingRemoval ? (
          <>
            {t('projectRoots.confirmRemove', { name: pendingRemoval.name })}
            {typeof removalPendingCount === 'number' && removalPendingCount > 0 ? (
              <> {t('projectRoots.confirmRemovePending', { count: removalPendingCount })}</>
            ) : removalPendingCount === 'unknown' ? (
              <> {t('projectRoots.confirmRemovePendingUnknown')}</>
            ) : null}
          </>
        ) : undefined
      }
      confirmLabel={t('projectRoots.removeRoot')}
      confirmDisabled={removalPendingCount === null}
      tone="danger"
      extraAction={
        removalPendingCount === 'unknown' ||
        (typeof removalPendingCount === 'number' && removalPendingCount > 0)
          ? {
              label: t('projectRoots.reviewPendingBeforeRemove'),
              onClick: () => void reviewPendingFirst(),
            }
          : undefined
      }
      onOpenChange={(open) => {
        if (!open) cancelRemoval()
      }}
      onConfirm={confirmRemoval}
    />
  )
}
