/**
 * Shared removal-confirmation state machine for mounted workspace roots.
 *
 * Two surfaces remove a mounted root — the composer folder popover
 * (FolderSelector) and the sidebar root-row context menu (ResourceTabPanel).
 * Both must behave identically: count the unsynced changes the removal would
 * discard (refreshing the store first), warn without a number when the count
 * fails, and offer "review changes first". Extracted from FolderSelector so
 * the two entries cannot drift apart.
 */

import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { RootInfo } from '@/types/folder-access'

/**
 * How many unsynced (pending) changes still target `rootName`?
 *
 * Removing a mounted root deletes its OPFS mirror under files/<rootName>/ —
 * that mirror is exactly where those not-yet-approved changes live, so the
 * confirmation has to state how many are at stake. A refresh first: the store
 * copy may predate the agent's last edit.
 *
 * Returns `null` when the count could not be taken: unknown is not zero, and
 * showing the plain confirmation would hide changes about to be discarded.
 */
async function countUnsyncedChanges(
  rootName: string,
  projectId: string | null
): Promise<number | null> {
  try {
    const { useWorkspaceStore } = await import('@/store/workspace.store')
    // Refresh first: the store copy may predate the agent's last edit, and the
    // scan reconciles freshly written files into pending rows.
    await useWorkspaceStore.getState().refreshPendingChanges(true)
    if (projectId) {
      // Removing the root drops its mirror in EVERY workspace of the project,
      // so the count has to cover all of them — not only the one on screen.
      const { countRootPendingChanges } = await import('@/opfs/workspace/root-mirror-cleanup')
      return await countRootPendingChanges(projectId, rootName)
    }
    const changes = useWorkspaceStore.getState().getPendingChanges()?.changes ?? []
    const prefix = `${rootName}/`
    return changes.filter((c) => c.path === rootName || c.path.startsWith(prefix)).length
  } catch (error) {
    console.warn('[RootRemoval] Failed to count unsynced changes:', error)
    return null
  }
}

export interface RootRemovalConfirmation {
  /** Root awaiting confirmation in the app dialog (never window.confirm) */
  pendingRemoval: RootInfo | null
  /**
   * Unsynced changes still targeting `pendingRemoval`. `null` while still
   * counting, `'unknown'` when the count itself failed — the dialog then warns
   * without a number instead of claiming there is nothing to lose.
   */
  removalPendingCount: number | 'unknown' | null
  requestRemoval: (root: RootInfo) => void
  confirmRemoval: () => Promise<void>
  cancelRemoval: () => void
  reviewPendingFirst: () => Promise<void>
}

export function useRootRemovalConfirmation({
  activeProjectId,
  removeRoot,
  t,
}: {
  activeProjectId: string | null
  removeRoot: (rootId: string) => Promise<void>
  t: (key: string, params?: Record<string, string | number>) => string
}): RootRemovalConfirmation {
  const [pendingRemoval, setPendingRemoval] = useState<RootInfo | null>(null)
  const [removalPendingCount, setRemovalPendingCount] = useState<number | 'unknown' | null>(null)
  // Guards against a slow count landing on a dialog the user already closed or
  // reopened for a different root.
  const removalCountTokenRef = useRef(0)
  const countReadyRef = useRef(false)

  const requestRemoval = useCallback(
    (root: RootInfo) => {
      countReadyRef.current = false
      setPendingRemoval(root)
      setRemovalPendingCount(null)
      const token = ++removalCountTokenRef.current
      void countUnsyncedChanges(root.name, activeProjectId).then((count) => {
        if (removalCountTokenRef.current !== token) return
        countReadyRef.current = true
        setRemovalPendingCount(count === null ? 'unknown' : count)
      })
    },
    [activeProjectId]
  )

  const cancelRemoval = useCallback(() => {
    ++removalCountTokenRef.current
    countReadyRef.current = false
    setPendingRemoval(null)
    setRemovalPendingCount(null)
  }, [])

  const confirmRemoval = useCallback(async () => {
    if (!pendingRemoval || !countReadyRef.current) return
    ++removalCountTokenRef.current
    countReadyRef.current = false
    try {
      await removeRoot(pendingRemoval.id)
    } catch (error) {
      // The dialog must not stay open (and silent) when the removal fails:
      // removeRoot can reject on a database error, and the dialog only
      // re-enables its buttons when onConfirm settles.
      console.error('[RootRemoval] Failed to remove root:', error)
      toast.error(t('projectRoots.removeRootFailed', { name: pendingRemoval.name }))
    } finally {
      setPendingRemoval(null)
      setRemovalPendingCount(null)
    }
  }, [pendingRemoval, removeRoot, t])

  const reviewPendingFirst = useCallback(async () => {
    ++removalCountTokenRef.current
    countReadyRef.current = false
    setPendingRemoval(null)
    setRemovalPendingCount(null)
    try {
      const { useWorkspaceStore } = await import('@/store/workspace.store')
      useWorkspaceStore.getState().showPreviewPanel()
    } catch (error) {
      console.warn('[RootRemoval] Failed to open the sync preview:', error)
    }
  }, [])

  return {
    pendingRemoval,
    removalPendingCount,
    requestRemoval,
    confirmRemoval,
    cancelRemoval,
    reviewPendingFirst,
  }
}
