'use client'

/**
 * Shared write path for pending OPFS changes.
 *
 * Three surfaces offer apply/discard (the strip above the composer, the docked
 * diff pane's rows and its multi-select bar). The ordering below is the part
 * that must never diverge between them:
 *
 *   1. `detectSyncConflicts` against the native directory first — a conflicting
 *      batch is never force-overwritten, it hands off to per-file resolution
 *   2. `createApprovedSnapshotForPaths` (the undo record) before touching disk
 *   3. `syncToDisk`, then `markSnapshotAsSynced` only if the write succeeded
 *   4. `refreshPendingChanges` so every surface re-reads the same truth
 *
 * Partial applies are the normal case here, so every function takes the exact
 * subset of paths it is allowed to touch.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { SyncResult } from '@/opfs/types/opfs-types'
import {
  getActiveConversation,
  useConversationContextStore,
} from '@/store/conversation-context.store'
import { useT } from '@/i18n'
import { useSyncDialogStore } from '@/store/sync-dialog.store'

const ARMED_MS = 4000

// One write at a time, globally: the strip, the diff pane's row actions and its
// batch bar each instantiate their own `usePendingSync`, so per-hook `busy`
// state cannot see a write armed elsewhere — two armed surfaces firing within
// the confirm window would double-flush the same paths. The snapshot/sync
// sequence is not idempotent across concurrent runs (two undo records for one
// logical apply), so the guard lives here, not in component state.
let applyInFlight = false

/** Two-step confirm: first click arms, second click within ARMED_MS runs. */
export function useArmedAction(run: () => unknown) {
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }, [])

  useEffect(() => clear, [clear])

  const trigger = useCallback(async () => {
    if (busy) return
    if (!armed) {
      setArmed(true)
      clear()
      timer.current = setTimeout(() => setArmed(false), ARMED_MS)
      return
    }
    clear()
    setArmed(false)
    setBusy(true)
    try {
      await run()
    } finally {
      setBusy(false)
    }
  }, [armed, busy, clear, run])

  return { armed, busy, trigger }
}

export interface PendingSyncOutcome {
  ok: boolean
}

export function usePendingSync() {
  const t = useT()
  const refreshPendingChanges = useConversationContextStore((s) => s.refreshPendingChanges)
  const discardPendingPaths = useConversationContextStore((s) => s.discardPendingPaths)
  const [busy, setBusy] = useState(false)

  const applyPaths = useCallback(
    async (paths: string[]): Promise<PendingSyncOutcome> => {
      if (paths.length === 0 || applyInFlight || useSyncDialogStore.getState().isFlowActive) {
        return { ok: false }
      }
      applyInFlight = true
      setBusy(true)
      try {
        const active = await getActiveConversation()
        if (!active) return { ok: false }
        const { conversation, conversationId } = active
        const nativeDir = await conversation.getNativeDirectoryHandle()

        const writePaths = async (
          authorizedPaths: string[],
          forcePaths = new Set<string>(),
          canPublish = () => true
        ) => {
          const pending = new Set(conversation.getPendingChanges().map((change) => change.path))
          const selectedPaths = authorizedPaths.filter((path) => pending.has(path))
          if (selectedPaths.length === 0) return true
          const snapshot = await conversation.createApprovedSnapshotForPaths(
            selectedPaths,
            undefined,
            nativeDir
          )
          const regularPaths = selectedPaths.filter((path) => !forcePaths.has(path))
          const overwritePaths = selectedPaths.filter((path) => forcePaths.has(path))
          const results: SyncResult[] = []
          if (regularPaths.length > 0) {
            results.push(await conversation.syncToDisk(nativeDir, regularPaths))
          }
          if (overwritePaths.length > 0) {
            results.push(await conversation.syncToDisk(nativeDir, overwritePaths, true))
          }
          const success = results.reduce((count, result) => count + result.success, 0)
          const failed = results.reduce((count, result) => count + result.failed, 0)
          if (
            failed > 0 ||
            success !== selectedPaths.length ||
            results.some((result) => result.conflicts.length > 0)
          ) {
            if (!canPublish()) return false
            toast.error(
              t('conversation.pendingChanges.applyFailed', {
                failed: failed || selectedPaths.length - success,
              })
            )
            await refreshPendingChanges(true)
            return false
          }
          if (snapshot?.snapshotId) await conversation.markSnapshotAsSynced(snapshot.snapshotId)
          if (!canPublish()) return false
          await refreshPendingChanges(true)
          if (!canPublish()) return false
          toast.success(t('conversation.pendingChanges.applied', { count: selectedPaths.length }))
          return true
        }

        const conflicts = await conversation.detectSyncConflicts(nativeDir, paths).catch(() => [])
        if (conflicts.length > 0) {
          toast.error(t('conversation.pendingChanges.conflicts', { count: conflicts.length }))
          const state = useConversationContextStore.getState()
          state.showDiffPreview(conflicts[0].path)
          const selectedPaths = new Set(paths)
          const files =
            state.pendingChanges?.changes.filter((change) => selectedPaths.has(change.path)) ?? []
          // beginApprovalFlow reserves this identity synchronously before detection.
          const flowId = useSyncDialogStore.getState().flowId + 1
          const isOriginActive = async () => {
            const activeId = (await getActiveConversation())?.conversationId
            const dialog = useSyncDialogStore.getState()
            if (dialog.flowId !== flowId) return false
            if (activeId === conversationId) return true
            dialog.reset()
            return false
          }
          await useSyncDialogStore.getState().beginApprovalFlow(files, {
            detect: async () => conflicts,
            ctx: {
              syncExecutor: async (selectedFiles, forcePaths) => {
                if (applyInFlight) return false
                applyInFlight = true
                setBusy(true)
                try {
                  if (!(await isOriginActive())) return false
                  return await writePaths(
                    selectedFiles.map((file) => file.path),
                    forcePaths,
                    () => useSyncDialogStore.getState().flowId === flowId
                  )
                } finally {
                  applyInFlight = false
                  setBusy(false)
                }
              },
              discardPending: async (path) => {
                if (applyInFlight)
                  throw new Error(t('settings.syncPanel.syncPreview.keepNativeFailed'))
                applyInFlight = true
                try {
                  if (!(await isOriginActive()))
                    throw new Error(t('settings.syncPanel.syncPreview.keepNativeFailed'))
                  await conversation.discardPendingPath(path)
                } finally {
                  applyInFlight = false
                }
              },
              notify: (kind) => {
                if (kind === 'noFilesAfterConflict') {
                  toast.info(t('settings.syncPanel.syncPreview.noFilesAfterConflict'))
                } else {
                  toast.error(t('settings.syncPanel.syncPreview.keepNativeFailed'))
                }
              },
            },
          })
          return { ok: false }
        }
        return { ok: await writePaths(paths) }
      } finally {
        applyInFlight = false
        setBusy(false)
      }
    },
    [refreshPendingChanges, t]
  )

  const discardPaths = useCallback(
    async (paths: string[]): Promise<PendingSyncOutcome> => {
      if (paths.length === 0) return { ok: false }
      setBusy(true)
      try {
        const result = await discardPendingPaths(paths)
        if (result.failedCount > 0) {
          toast.warning(
            t('conversation.pendingChanges.discardPartial', { failed: result.failedCount })
          )
          return { ok: false }
        }
        toast.success(t('conversation.pendingChanges.discarded', { count: result.successCount }))
        return { ok: true }
      } finally {
        setBusy(false)
      }
    },
    [discardPendingPaths, t]
  )

  return { applyPaths, discardPaths, busy }
}
