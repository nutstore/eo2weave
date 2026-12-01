'use client'

/**
 * PendingChangesStrip — one line above the composer: what is pending, and the
 * three things you can do about it.
 *
 * Space budget is deliberate: this row costs ~28px and never grows. The file
 * list is NOT rendered here — the details live in the right docked diff pane
 * (`DiffPreviewPane`, desktop) or the drawer fallback (mobile / side panel), so
 * the transcript keeps its vertical space.
 *
 * Apply / discard are in-place two-step actions (`useArmedAction`): the first
 * click arms, a second click within a few seconds commits, so an irreversible
 * write (or a discard that throws away an agent's work) cannot happen on a
 * stray click.
 *
 * Conflict safety: `applyAll` runs the same pre-flight as the sidebar panel —
 * `detectSyncConflicts` against the native directory. A conflicting batch is
 * never force-overwritten here; it hands off to the per-file resolution UI.
 */

import { useCallback } from 'react'
import { FileDiff } from 'lucide-react'
import { formatBytes, cn } from '@/lib/utils'
import { useConversationContextStore } from '@/store/conversation-context.store'
import { usePendingSync, useArmedAction } from '@/hooks/usePendingSync'
import { useT } from '@/i18n'

export function PendingChangesStrip() {
  const t = useT()
  const pendingChanges = useConversationContextStore((s) => s.pendingChanges)
  const pendingCount = useConversationContextStore((s) => s.currentPendingCount)
  const showDiffPreview = useConversationContextStore((s) => s.showDiffPreview)
  const hideDiffPreview = useConversationContextStore((s) => s.hideDiffPreview)
  const diffPreviewPath = useConversationContextStore((s) => s.diffPreviewPath)

  const changes = pendingChanges?.changes ?? []
  const totalSize = changes.reduce((sum, c) => sum + (c.size ?? 0), 0)

  // Toggle: the second click closes the pane, so the same affordance both
  // opens and dismisses it instead of forcing a trip to the pane's ✕.
  const toggleDiff = useCallback(() => {
    if (diffPreviewPath) {
      hideDiffPreview()
      return
    }
    const target = changes[0]?.path
    if (target) showDiffPreview(target)
  }, [changes, diffPreviewPath, hideDiffPreview, showDiffPreview])

  const { applyPaths, discardPaths } = usePendingSync()

  const allPaths = useCallback(
    () => useConversationContextStore.getState().pendingChanges?.changes.map((c) => c.path) ?? [],
    [],
  )

  const apply = useArmedAction(() => applyPaths(allPaths()))
  const discard = useArmedAction(() => discardPaths(allPaths()))

  if (!pendingCount || pendingCount <= 0 || changes.length === 0) return null

  return (
    <div
      data-testid="pending-changes-strip"
      className="mb-1.5 flex h-8 items-center gap-2 rounded-lg border border-neutral-200 bg-white px-2 text-xs text-neutral-800 shadow-sm dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
    >
      {/* Attention comes from elevation + contrast, not hue: a white card that
          sits in the same family as the composer, an ink primary button. No
          warning colour (this is a normal end-of-run state) and no brand colour
          (it would compete with the send button right below). */}
      <FileDiff className="h-3.5 w-3.5 shrink-0 text-neutral-400" aria-hidden="true" />
      <span className="shrink-0 font-semibold">
        {t('conversation.pendingChanges.title', { count: pendingCount })}
      </span>
      <span className="shrink-0 text-[11px] text-neutral-400">
        {t('conversation.pendingChanges.total', { size: formatBytes(totalSize) })}
      </span>
      <span className="min-w-0 flex-1" />
      <button
        type="button"
        onClick={toggleDiff}
        aria-expanded={!!diffPreviewPath}
        className={cn(
          'shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400',
          diffPreviewPath
            ? 'bg-neutral-100 text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100'
            : 'text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800',
        )}
      >
        {diffPreviewPath
          ? t('conversation.pendingChanges.reviewActive')
          : t('conversation.pendingChanges.review')}
      </button>
      <button
        type="button"
        onClick={() => void discard.trigger()}
        disabled={discard.busy}
        className={cn(
          'shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 disabled:opacity-50',
          discard.armed
            ? 'bg-danger text-white hover:bg-danger/90'
            : 'text-neutral-500 hover:bg-danger/10 hover:text-danger dark:text-neutral-400',
        )}
      >
        {discard.armed
          ? t('conversation.pendingChanges.discardConfirm')
          : t('conversation.pendingChanges.discard')}
      </button>
      <button
        type="button"
        onClick={() => void apply.trigger()}
        disabled={apply.busy}
        className={cn(
          'shrink-0 rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 focus-visible:ring-offset-1 disabled:opacity-50',
          apply.armed
            ? 'bg-neutral-900 text-white ring-2 ring-primary-400 hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900'
            : 'bg-neutral-900 text-white shadow-sm hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-white',
        )}
      >
        {apply.armed
          ? t('conversation.pendingChanges.applyConfirm', { count: pendingCount })
          : t('conversation.pendingChanges.apply')}
      </button>
    </div>
  )
}
