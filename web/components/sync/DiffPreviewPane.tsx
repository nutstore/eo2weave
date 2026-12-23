'use client'

/**
 * DiffPreviewPane — the right-hand docked change reviewer (desktop).
 *
 * Layout, top to bottom:
 *   1. header: what this pane is + which file, or — when files are selected —
 *      the batch bar (apply/discard just the selection)
 *   2. the pending file LIST (scrollable, capped) — this is the only place the
 *      list of changed files lives in the middle axis; it never takes a single
 *      pixel from the transcript, because it is docked beside it
 *   3. the diff for the selected file (fills the rest, scrolls)
 *
 * Partial apply lives HERE, on the rows, not in a separate sidebar panel: the
 * review surface and the decision surface should be the same object. Row actions
 * appear on hover only (no permanent chrome), the checkbox appears on hover or
 * once anything is selected (no permanent chrome either), and both apply and
 * discard are two-step (`useArmedAction`) because applying writes real files and
 * discarding throws away an agent's work.
 *
 * Docked, not overlaid: opening it squeezes the conversation horizontally so
 * the message stream stays readable while reviewing. Width comes from the
 * shared split ratio (drag the divider) and is persisted with the other panes.
 *
 * Narrow viewports (mobile / extension side panel) cannot squeeze anything —
 * WorkspaceLayout renders this same pane inside a drawer there.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Check, MessageSquarePlus, Sparkles, X } from 'lucide-react'
import { FileDiffViewer } from './FileDiffViewer'
import {
  ReviewErrorKey,
  sendChangeReviewToConversation,
  sendInlineCommentsToConversation,
} from './review-request'
import type { LineComment } from './comment-types'
import { FileIcon } from '@/lib/file-icons'
import { formatBytes } from '@/lib/utils'
import { useConversationContextStore } from '@/store/conversation-context.store'
import { useArmedAction, usePendingSync } from '@/hooks/usePendingSync'
import { useT } from '@/i18n'
import { cn } from '@/lib/utils'
import type { ChangeType } from '@/opfs/types/opfs-types'

/** Above this many files the list scrolls instead of pushing the diff down. */
const LIST_MAX_HEIGHT = 'max-h-[38%]'

/**
 * review-request throws `new Error(ReviewErrorKey.X)` — the message IS an i18n
 * key, not prose. Translate the known keys; anything else falls back to the
 * caller's generic failure copy (network errors etc. have no key to map).
 */
function reviewErrorMessage(
  error: unknown,
  t: { (key: string, params?: Record<string, string | number>): string }
): string {
  const message = error instanceof Error ? error.message : ''
  const key = Object.values(ReviewErrorKey).find((k) => k === message)
  if (key) return t(`settings.pendingSyncPanel.${key}`)
  return t('conversation.pendingChanges.requestReviewFailed')
}

function opBadge(type: ChangeType): { label: string; cls: string } {
  switch (type) {
    case 'add':
      return {
        label: 'A',
        cls: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-900/20 dark:text-emerald-400',
      }
    case 'delete':
      return { label: 'D', cls: 'bg-red-50 text-red-600 dark:bg-red-900/20 dark:text-red-400' }
    default:
      return { label: 'M', cls: 'bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400' }
  }
}

/** Row-level apply/discard. Both arms first, so a stray click changes nothing. */
function RowActions({ path }: { path: string }) {
  const t = useT()
  const { applyPaths, discardPaths } = usePendingSync()
  const apply = useArmedAction(() => applyPaths([path]))
  const discard = useArmedAction(() => discardPaths([path]))

  return (
    <div className="flex shrink-0 items-center gap-0.5 pr-1">
      <button
        type="button"
        onClick={() => void discard.trigger()}
        disabled={discard.busy}
        title={
          discard.armed
            ? t('conversation.pendingChanges.discardConfirmOne')
            : t('conversation.pendingChanges.discardOne')
        }
        aria-label={t('conversation.pendingChanges.discardOne')}
        className={cn(
          'inline-flex h-5 w-5 items-center justify-center rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 disabled:opacity-50',
          discard.armed
            ? 'bg-danger text-white'
            : 'text-neutral-400 hover:bg-danger/10 hover:text-danger'
        )}
      >
        <X className="h-3 w-3" aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={() => void apply.trigger()}
        disabled={apply.busy}
        title={
          apply.armed
            ? t('conversation.pendingChanges.applyConfirmOne')
            : t('conversation.pendingChanges.applyOne')
        }
        aria-label={t('conversation.pendingChanges.applyOne')}
        className={cn(
          'inline-flex h-5 w-5 items-center justify-center rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 disabled:opacity-50',
          apply.armed
            ? 'bg-neutral-900 text-white ring-2 ring-primary-400 dark:bg-neutral-100 dark:text-neutral-900'
            : 'text-neutral-400 hover:bg-neutral-100 hover:text-neutral-900 dark:hover:bg-neutral-800'
        )}
      >
        <Check className="h-3 w-3" aria-hidden="true" />
      </button>
    </div>
  )
}

export function DiffPreviewPane() {
  const t = useT()
  const diffPreviewPath = useConversationContextStore((s) => s.diffPreviewPath)
  const pendingChanges = useConversationContextStore((s) => s.pendingChanges)
  const showDiffPreview = useConversationContextStore((s) => s.showDiffPreview)
  const hideDiffPreview = useConversationContextStore((s) => s.hideDiffPreview)
  const { applyPaths, discardPaths } = usePendingSync()

  const changes = pendingChanges?.changes ?? []

  // Inline review comments live here, not inside FileDiffViewer, because the
  // pane header needs the total (to offer "send N comments to the agent") and
  // the selection decides WHAT gets reviewed — one owner for both.
  const [commentsByPath, setCommentsByPath] = useState<Record<string, LineComment[]>>({})
  const comments = useMemo(() => Object.values(commentsByPath).flat(), [commentsByPath])
  const [reviewing, setReviewing] = useState(false)

  const sendComments = useCallback(async () => {
    if (comments.length === 0) return
    try {
      await sendInlineCommentsToConversation(comments, {
        original: t('sidebar.fileDiffViewer.currentFile'),
        modified: t('sidebar.fileDiffViewer.changedVersion'),
      })
      toast.success(t('conversation.pendingChanges.commentsSent', { count: comments.length }))
      setCommentsByPath({})
    } catch (error) {
      toast.error(reviewErrorMessage(error, t))
    }
  }, [comments, t])
  const current = diffPreviewPath ? (changes.find((c) => c.path === diffPreviewPath) ?? null) : null

  // Selection is local: it is a transient intent about the list in front of you,
  // not conversation state worth persisting or sharing with other surfaces.
  const [selected, setSelected] = useState<string[]>([])
  const selectedSet = useMemo(() => new Set(selected), [selected])

  // Drop paths that no longer exist (applied/discarded elsewhere) so the batch
  // bar can never act on a stale selection.
  useEffect(() => {
    setSelected((prev) => {
      const alive = prev.filter((p) => changes.some((c) => c.path === p))
      return alive.length === prev.length ? prev : alive
    })
  }, [changes])

  const toggle = useCallback((path: string) => {
    setSelected((prev) => (prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]))
  }, [])

  // Review what is selected, or everything pending when nothing is selected.
  const requestReview = useCallback(async () => {
    const files = selected.length > 0 ? changes.filter((c) => selected.includes(c.path)) : changes
    if (files.length === 0 || reviewing) return
    setReviewing(true)
    try {
      await sendChangeReviewToConversation(files)
      toast.success(t('conversation.pendingChanges.requestReviewSent'))
    } catch (error) {
      toast.error(reviewErrorMessage(error, t))
    } finally {
      setReviewing(false)
    }
  }, [changes, selected, reviewing, t])

  const batchApply = useArmedAction(async () => {
    const ok = await applyPaths(selected)
    if (ok.ok) setSelected([])
  })
  const batchDiscard = useArmedAction(async () => {
    const ok = await discardPaths(selected)
    if (ok.ok) setSelected([])
  })

  // Select-all / none (Ctrl/Cmd+A) and apply (Ctrl/Cmd+Enter), scoped to this
  // pane: the key handlers sit on the pane root, so they only fire while focus
  // is inside it — typing in the composer never triggers a write.
  const toggleAll = useCallback(() => {
    setSelected((prev) => (prev.length === changes.length ? [] : changes.map((c) => c.path)))
  }, [changes])
  const paneKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      if (e.key === 'a') {
        e.preventDefault()
        toggleAll()
      } else if (e.key === 'Enter') {
        e.preventDefault()
        // Apply the selection when one exists; with nothing selected review is
        // the action the header button offers (review-all). Ctrl/Cmd+Enter
        // never arms a write by itself — apply still needs the armed trigger.
        if (selected.length > 0) void batchApply.trigger()
        else void requestReview()
      }
    },
    [toggleAll, selected.length, batchApply, requestReview]
  )

  const isBatch = selected.length > 0

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background dark:bg-card"
      onKeyDown={paneKeyDown}
    >
      {/* 1. Header — one row, no wasted height. Selection turns it into the
             batch bar instead of stacking a second toolbar. */}
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        {isBatch ? (
          <>
            <span
              className="shrink-0 text-xs font-medium text-secondary"
              data-testid="diff-pane-selection"
            >
              {t('conversation.pendingChanges.selected', { count: selected.length })}
            </span>
            <span className="min-w-0 flex-1" />
            <button
              type="button"
              onClick={() => setSelected([])}
              className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
            >
              {t('conversation.pendingChanges.clearSelection')}
            </button>
            <button
              type="button"
              onClick={() => void batchDiscard.trigger()}
              disabled={batchDiscard.busy}
              className={cn(
                'shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 disabled:opacity-50',
                batchDiscard.armed
                  ? 'bg-danger text-white'
                  : 'text-neutral-500 hover:bg-danger/10 hover:text-danger'
              )}
            >
              {batchDiscard.armed
                ? t('conversation.pendingChanges.discardConfirm')
                : t('conversation.pendingChanges.discard')}
            </button>
            <button
              type="button"
              onClick={() => void batchApply.trigger()}
              disabled={batchApply.busy}
              className={cn(
                'shrink-0 rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 disabled:opacity-50',
                batchApply.armed
                  ? 'bg-neutral-900 text-white ring-2 ring-primary-400 dark:bg-neutral-100 dark:text-neutral-900'
                  : 'bg-neutral-900 text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900'
              )}
            >
              {batchApply.armed
                ? t('conversation.pendingChanges.applyConfirm', { count: selected.length })
                : t('conversation.pendingChanges.applySelected', { count: selected.length })}
            </button>
          </>
        ) : (
          <>
            <span className="shrink-0 text-xs font-medium text-secondary">
              {t('conversation.pendingChanges.paneTitle')}
            </span>
            <span className="shrink-0 rounded bg-neutral-100 px-1 text-[10px] tabular-nums text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400">
              {changes.length}
            </span>
            {changes.length > 0 && (
              <button
                type="button"
                onClick={toggleAll}
                title={t('settings.pendingSyncPanel.selectAll')}
                className="shrink-0 rounded px-1 py-0.5 text-[11px] text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
            <span
              className="text-tertiary min-w-0 flex-1 truncate font-mono text-[11px]"
              title={current?.path}
            >
              {current?.path ?? ''}
            </span>
            {comments.length > 0 && (
              <button
                type="button"
                onClick={() => void sendComments()}
                title={t('conversation.pendingChanges.sendComments', { count: comments.length })}
                className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 dark:text-neutral-400 dark:hover:bg-neutral-800"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="tabular-nums">{comments.length}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void requestReview()}
              disabled={reviewing}
              className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 disabled:opacity-50 dark:text-neutral-400 dark:hover:bg-neutral-800"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              {t('conversation.pendingChanges.requestReview')}
            </button>
            <button
              type="button"
              onClick={hideDiffPreview}
              aria-label={t('conversation.pendingChanges.paneClose')}
              className="shrink-0 rounded p-1 text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </>
        )}
      </div>

      {/* 2. The file list — the browseable view of pending changes, and now also
             the decision surface (per-row + multi-select). */}
      <ul
        data-testid="diff-pane-file-list"
        className={cn('shrink-0 overflow-y-auto border-b border-border py-0.5', LIST_MAX_HEIGHT)}
      >
        {changes.map((change) => {
          const active = change.path === diffPreviewPath
          const checked = selectedSet.has(change.path)
          const badge = opBadge(change.type)
          return (
            <li key={change.path} className="group flex items-center gap-0.5 pl-1">
              <input
                type="checkbox"
                checked={checked}
                onChange={() => toggle(change.path)}
                aria-label={t('conversation.pendingChanges.selectFile', { name: change.path })}
                className={cn(
                  'h-3 w-3 shrink-0 cursor-pointer accent-neutral-900 transition-opacity focus-visible:opacity-100 dark:accent-neutral-100',
                  checked || selectedSet.size > 0
                    ? 'opacity-100'
                    : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'
                )}
              />
              <button
                type="button"
                onClick={() => showDiffPreview(change.path)}
                aria-current={active ? 'true' : undefined}
                className={cn(
                  'flex min-w-0 flex-1 items-center gap-2 px-1 py-1 text-left text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400',
                  active
                    ? 'bg-primary-50 text-primary-700 dark:bg-primary-900/20 dark:text-primary-300'
                    : 'text-neutral-600 hover:bg-neutral-50 dark:text-neutral-300 dark:hover:bg-neutral-800/60'
                )}
              >
                <span
                  className={cn(
                    'shrink-0 rounded px-1 py-0.5 text-[9px] font-semibold leading-none',
                    badge.cls
                  )}
                >
                  {badge.label}
                </span>
                <FileIcon filename={change.path} className="h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate font-mono" title={change.path}>
                  {change.path}
                </span>
                <span className="text-tertiary shrink-0 tabular-nums">
                  {formatBytes(change.size ?? 0)}
                </span>
              </button>
              {/* The row being reviewed always shows its actions (the pane's
                  whole point is deciding about THIS file); the others reveal
                  them on hover, so the list stays quiet without hiding the
                  capability behind an invisible affordance. */}
              <div
                className={cn(
                  'shrink-0',
                  active ? 'flex' : 'hidden group-focus-within:flex group-hover:flex'
                )}
              >
                <RowActions path={change.path} />
              </div>
            </li>
          )
        })}
      </ul>

      {/* 3. Diff — the only area that scrolls horizontally too */}
      <div className="min-h-0 flex-1 overflow-auto p-1">
        {current ? (
          <FileDiffViewer
            fileChange={current}
            commentsByPath={commentsByPath}
            onCommentsChange={setCommentsByPath}
          />
        ) : (
          <p className="text-tertiary px-3 py-4 text-xs">
            {t('conversation.pendingChanges.paneEmpty')}
          </p>
        )}
      </div>
    </div>
  )
}
