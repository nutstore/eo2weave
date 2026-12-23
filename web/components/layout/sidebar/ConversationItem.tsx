import { memo } from 'react'
import Link from 'next/link'
import { useSubagentTaskStore, selectBackgroundSubagentCount } from '@/store/subagent-task.store'
import {
  Pin,
  PinOff,
  Download,
  Archive,
  ArchiveRestore,
  Sparkles,
  Copy,
  MessageCircleQuestion,
} from 'lucide-react'
import { Icon } from '@/components/icons/hgi'
import {
  BrandButton,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@creatorweave/ui'

export interface ConversationItemData {
  id: string
  title: string
  isRunning: boolean
  /**
   * This conversation has a question card waiting for the user (any tool may ask
   * through `context.askUserQuestion()`). Takes precedence over `isRunning`: the
   * run is still attached, but it is not making progress, so a pulsing "running"
   * dot would claim activity that is not happening.
   */
  isWaitingForAnswer: boolean
  isActive: boolean
  pendingReviewCount: number
  isEditing: boolean
  isArchived: boolean
  isPinned: boolean
  hasSchedule: boolean
  kind?: 'project' | 'direct'
}

export interface ConversationItemProps extends ConversationItemData {
  /** Canonical workspace URL — rendered as a next/link for prefetch + middle-click. */
  href: string
  onSelect: (id: string) => void
  onStartRename: (id: string, title: string) => void
  onDeleteClick: (id: string, x: number, y: number) => void
  onTogglePin: (id: string) => void
  onExport: (id: string) => void
  onCopyId: (id: string) => void
  onArchive: (id: string, archived: boolean) => void
  onDelete: (id: string) => void
  onGenerateTitle: (id: string) => void
  editingTitle: string
  onEditingTitleChange: (title: string) => void
  onConfirmRename: () => void
  onCancelRename: () => void
  onRenameBlur: () => void
  composing: boolean
  onComposingChange: (composing: boolean) => void
  renameInputRef: React.RefObject<HTMLInputElement | null>
  workspaceLabel: string
  t: (key: string, params?: Record<string, string | number>) => string
}

/** Memoized "New Workspace" button — isolated from conversation list re-renders. */
export const NewWorkspaceButton = memo(function NewWorkspaceButton({
  onClick,
  label,
  isActive = false,
}: {
  onClick: () => void
  label: string
  /** Highlighted while the new-conversation view is active */
  isActive?: boolean
}) {
  return (
    // Top padding keeps the button off the panel head — without it the
    // "new conversation" row sits flush against the title row.
    <div className="px-3 pb-1.5">
      <BrandButton
        variant="ghost"
        aria-current={isActive ? 'true' : undefined}
        className="h-9 w-full justify-start gap-1.5 rounded-[7px] bg-primary-50 px-2.5 text-[13px] font-semibold text-primary-700 hover:bg-primary-100 hover:text-primary-800 dark:bg-primary-100/20 dark:text-primary-300 dark:hover:bg-primary-100/30"
        onClick={onClick}
      >
        <Icon name="chatAdd" className="h-4 w-4" />
        {label}
      </BrandButton>
    </div>
  )
})

/**
 * Memoized conversation item — prevents all 30+ ContextMenu instances from
 * re-rendering when only one item's state changes.
 *
 * The row uses a next/link for prefetch and open-in-new-tab; the rename input
 * is its sibling so focusing or clicking it cannot trigger link navigation.
 * `onSelect` handles the non-navigation side effects (closing the mobile sidebar).
 */
export const ConversationItem = memo(
  function ConversationItem({
    id,
    title,
    isRunning,
    isWaitingForAnswer,
    isActive,
    pendingReviewCount,
    isEditing,
    isArchived,
    isPinned,
    hasSchedule,
    href,
    onSelect,
    onStartRename,
    onDeleteClick: _onDeleteClick,
    onTogglePin,
    onExport,
    onCopyId,
    onArchive,
    onDelete,
    onGenerateTitle,
    editingTitle,
    onEditingTitleChange,
    onConfirmRename,
    onCancelRename,
    onRenameBlur,
    composing,
    onComposingChange,
    renameInputRef,
    workspaceLabel,
    t,
  }: ConversationItemProps) {
    const backgroundCount = useSubagentTaskStore(selectBackgroundSubagentCount(id))
    return (
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div role="listitem" className="relative">
            <Link
              href={href}
              aria-hidden={isEditing ? true : undefined}
              tabIndex={isEditing ? -1 : undefined}
              aria-current={isActive ? 'page' : undefined}
              aria-label={workspaceLabel}
              className={`group relative flex min-h-9 cursor-pointer items-center gap-2 rounded-[7px] py-[5px] pl-2.5 pr-1.5 text-[13px] leading-[1.35] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-1 ${
                isActive
                  ? 'bg-hover font-semibold text-foreground'
                  : 'hover:bg-hover text-secondary hover:text-foreground'
              }`}
              onClick={(e) => {
                if (isEditing) {
                  e.preventDefault()
                  return
                }
                onSelect(id)
              }}
              onDoubleClick={(e) => {
                e.stopPropagation()
                e.preventDefault()
                onStartRename(id, title)
              }}
            >
              {/* Pin indicator icon */}
              {isPinned && <Pin className="h-3 w-3 shrink-0 text-primary-500" />}

              {/* Waiting for the user — REPLACES the running dot, never sits next to
              it: the agent is blocked on a human, so both indicators at once
              would read as "working and waiting". */}
              {isWaitingForAnswer ? (
                <span
                  role="status"
                  aria-label={t('sidebar.waitingForAnswer')}
                  title={t('sidebar.waitingForAnswer')}
                  className="flex shrink-0 items-center"
                >
                  <MessageCircleQuestion className="h-3.5 w-3.5 text-primary-500" />
                </span>
              ) : isRunning ? (
                <span
                  role="status"
                  aria-label={t('sidebar.running')}
                  className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-warning"
                />
              ) : null}

              {!isRunning && !isWaitingForAnswer && backgroundCount > 0 && (
                <span
                  className="shrink-0 text-[10px] tabular-nums text-neutral-500 dark:text-neutral-400"
                  aria-label={t('conversation.backgroundTasks.summary', { count: backgroundCount })}
                  title={t('conversation.backgroundTasks.summary', { count: backgroundCount })}
                >
                  ↳ {backgroundCount}
                </span>
              )}

              {/* Action buttons — bare icons over the row's own hover surface, no
              pill/border (design: the row itself is the affordance). */}
              {!isEditing && (
                <div
                  className={`bg-hover absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-px rounded-md transition-opacity ${
                    isActive
                      ? 'opacity-100'
                      : 'opacity-0 focus-within:opacity-100 group-hover:opacity-100'
                  }`}
                >
                  <button
                    type="button"
                    className="text-tertiary grid h-[26px] w-[26px] place-items-center rounded transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                    onClick={(e) => {
                      e.stopPropagation()
                      e.preventDefault()
                      onStartRename(id, title)
                    }}
                    title={t('sidebar.renameWorkspace')}
                    aria-label={t('sidebar.renameWorkspace')}
                  >
                    <Icon name="edit" className="h-[15px] w-[15px]" />
                  </button>
                  <button
                    type="button"
                    className="text-tertiary grid h-[26px] w-[26px] place-items-center rounded transition-colors hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                    onClick={(e) => {
                      e.stopPropagation()
                      e.preventDefault()
                      onDelete(id)
                    }}
                    title={t('sidebar.deleteWorkspace')}
                    aria-label={t('sidebar.deleteWorkspace')}
                  >
                    <Icon name="delete" className="h-[15px] w-[15px]" />
                  </button>
                </div>
              )}

              {/* Schedule indicator — BEFORE the title so hover action buttons
              (absolute, right-aligned) can never cover it */}
              {hasSchedule && !isEditing && (
                <Icon
                  name="clock"
                  className="h-3 w-3 shrink-0 text-primary-400"
                  label={t('sidebar.scheduleIndicator')}
                />
              )}
              <span className="min-w-0 flex-1 truncate" title={title}>
                {title}
              </span>
              {/* Presence, not a counter — see ResourceTabPanel: the exact number is
              one hover away, and mutating digits next to a conversation title
              pull the eye out of the transcript while the agent is streaming. */}
              {pendingReviewCount > 0 && !isEditing && (
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-neutral-400 dark:bg-neutral-500"
                  role="status"
                  title={t('sidebar.pendingReviewCount', { count: pendingReviewCount })}
                  aria-label={t('sidebar.pendingReviewCount', { count: pendingReviewCount })}
                />
              )}
            </Link>
            {isEditing && (
              <input
                ref={renameInputRef as React.LegacyRef<HTMLInputElement>}
                type="text"
                aria-label={t('sidebar.renameWorkspace')}
                value={editingTitle}
                onChange={(e) => onEditingTitleChange(e.target.value)}
                onCompositionStart={() => onComposingChange(true)}
                onCompositionEnd={() => onComposingChange(false)}
                onKeyDown={(e) => {
                  e.stopPropagation()
                  if (e.key === 'Enter' && !composing) {
                    onConfirmRename()
                  } else if (e.key === 'Escape') {
                    onCancelRename()
                  }
                }}
                onBlur={onRenameBlur}
                className="absolute inset-x-2.5 top-1/2 -translate-y-1/2 rounded border border-primary-100 bg-card px-1.5 py-0.5 text-xs text-primary outline-none focus-visible:ring-2 focus-visible:ring-primary-500 dark:border-primary-600 dark:bg-card dark:text-primary"
                maxLength={100}
              />
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-48">
          <ContextMenuItem onClick={() => onTogglePin(id)}>
            {isPinned ? (
              <PinOff className="mr-2 h-3.5 w-3.5" />
            ) : (
              <Pin className="mr-2 h-3.5 w-3.5" />
            )}
            {isPinned ? t('sidebar.unpinWorkspace') : t('sidebar.pinWorkspace')}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => onExport(id)}>
            <Download className="mr-2 h-3.5 w-3.5" />
            {t('sidebar.exportWorkspace') || 'Export'}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => onCopyId(id)}>
            <Copy className="mr-2 h-3.5 w-3.5" />
            {t('sidebar.copyConversationId')}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => onGenerateTitle(id)}>
            <Sparkles className="mr-2 h-3.5 w-3.5" />
            {t('sidebar.generateTitle')}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => onArchive(id, isArchived)}>
            {isArchived ? (
              <ArchiveRestore className="mr-2 h-3.5 w-3.5" />
            ) : (
              <Archive className="mr-2 h-3.5 w-3.5" />
            )}
            {isArchived ? t('sidebar.unarchiveWorkspace') : t('sidebar.archiveWorkspace')}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    )
  },
  (prev, next) => {
    // Custom comparison — only re-render when meaningful data changes
    return (
      prev.id === next.id &&
      prev.href === next.href &&
      prev.title === next.title &&
      prev.isRunning === next.isRunning &&
      prev.isWaitingForAnswer === next.isWaitingForAnswer &&
      prev.isActive === next.isActive &&
      prev.pendingReviewCount === next.pendingReviewCount &&
      prev.isEditing === next.isEditing &&
      prev.isPinned === next.isPinned &&
      prev.hasSchedule === next.hasSchedule &&
      prev.kind === next.kind &&
      prev.isArchived === next.isArchived &&
      prev.editingTitle === next.editingTitle &&
      prev.composing === next.composing &&
      prev.workspaceLabel === next.workspaceLabel
      // Note: callback refs are stable (useCallback), so we skip comparing them
    )
  }
)
