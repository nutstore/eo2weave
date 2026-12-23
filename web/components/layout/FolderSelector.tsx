/**
 * FolderSelector - Multi-root folder management component
 *
 * One pill in the composer toolbar: folder icon + label (folder name / count /
 * "choose local folder") + chevron. The popover lists the authorized roots
 * (each with its own actions menu) and, at the bottom, the add-folder actions.
 * The add entry used to be a separate "+" button next to the pill; folding it
 * into the popover keeps the toolbar row to a single folder control.
 */

import { useState, useRef, useEffect, useCallback } from 'react'
import {
  FolderOpen,
  Lock,
  X,
  RefreshCw,
  Loader2,
  HardDrive,
  Globe2,
  MoreHorizontal,
  ChevronDown,
} from 'lucide-react'
import { toast } from 'sonner'
import { useFolderAccessStore } from '@/store/folder-access.store'
import { getRuntimeCapability } from '@/storage/runtime-capability'
import { isSidePanelMode } from '@/agent/workspace-assistant-context'
import { useT } from '@/i18n'
import { restoreRootPermission } from '@/lib/folder-permission'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@creatorweave/ui'
import { useNativeHostPing } from '@/hooks/useNativeHostPing'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { cn } from '@/lib/utils'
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
    console.warn('[FolderSelector] Failed to count unsynced changes:', error)
    return null
  }
}

export function FolderSelector() {
  const t = useT()
  const containerRef = useRef<HTMLDivElement>(null)
  // Anchor for the removal confirmation bubble (the folder pill stays mounted
  // while the popover closes, so the bubble never loses its anchor).
  const triggerRef = useRef<HTMLButtonElement>(null)

  // Multi-root state
  const {
    roots,
    activeProjectId,
    addRoot,
    adoptPickedRoot,
    addNativeHostRoot,
    removeRoot,
    loadRoots,
    toggleReadOnly,
  } = useFolderAccessStore()

  // UI state
  const [isRootsOpen, setIsRootsOpen] = useState(false)
  const [isAdding, setIsAdding] = useState(false)
  const [isAddingNativeHost, setIsAddingNativeHost] = useState(false)
  // Root awaiting removal confirmation in the app dialog (never window.confirm)
  const [pendingRemoval, setPendingRemoval] = useState<RootInfo | null>(null)
  // Unsynced changes still targeting the root in `pendingRemoval`. `null` while
  // we are still counting, `'unknown'` when the count itself failed — the dialog
  // then warns without a number instead of claiming there is nothing to lose.
  const [removalPendingCount, setRemovalPendingCount] = useState<number | 'unknown' | null>(null)
  // Guards against a slow count landing on a dialog the user already closed or
  // reopened for a different root.
  const removalCountTokenRef = useRef(0)

  const runtimeCapability = getRuntimeCapability()
  const canPickDirectory = runtimeCapability.canPickDirectory
  // Full-chain ping (page → extension → Rust host) instead of a shallow
  // bridge-existence probe: hides the "Local connection" button when the
  // Rust app is not installed. Re-probes on window focus.
  const nativeHostAvailable = useNativeHostPing() === 'available'

  // Load roots on mount/project change
  useEffect(() => {
    loadRoots()
  }, [activeProjectId, loadRoots])

  // Close the folder list when authorization changes the trigger shape.
  useEffect(() => {
    setIsRootsOpen(false)
  }, [roots.length])

  // Folder-pick handoff (side panel → full tab) ────────────────────────
  // Chromium's showDirectoryPicker is unreliable inside the side panel
  // (crbug 40240444 family): it can reject with AbortError even after a
  // successful selection — indistinguishable from a real cancel. When
  // running in that window shape, the add-folder entry hands off to a
  // dedicated full-tab picker (/folder-pick) instead; this listener adopts
  // the picked handle when the tab reports back over BroadcastChannel.
  const isSidePanel = isSidePanelMode()
  useEffect(() => {
    if (!isSidePanel) return
    let channel: BroadcastChannel | null = null
    try {
      channel = new BroadcastChannel('creatorweave-folder-pick')
    } catch {
      return
    }
    channel.onmessage = (event: MessageEvent) => {
      const data = event.data as {
        type?: string
        name?: string
        pickId?: string
        projectId?: string | null
      } | null
      if (data?.type !== 'folder-picked' || !data.name || !data.pickId) return
      if (data.projectId !== null && data.projectId !== activeProjectId) return
      void adoptPickedRoot(data.name, data.pickId, data.projectId ?? null)
    }
    return () => {
      channel?.close()
    }
  }, [isSidePanel, activeProjectId, adoptPickedRoot])

  const handleAddRoot = useCallback(async () => {
    if (!canPickDirectory || isAdding) return
    // Side panel: hand off to the reliable full-tab picker instead of
    // calling the broken in-panel native picker.
    if (isSidePanel) {
      setIsAdding(true)
      try {
        const url = new URL(window.location.href)
        url.hash = ''
        url.search = activeProjectId ? `?projectId=${encodeURIComponent(activeProjectId)}` : ''
        url.pathname = '/folder-pick'
        window.open(url.toString(), '_blank', 'noopener')
      } finally {
        setIsAdding(false)
      }
      return
    }
    setIsAdding(true)
    try {
      await addRoot()
    } finally {
      setIsAdding(false)
    }
  }, [addRoot, canPickDirectory, isAdding, isSidePanel, activeProjectId])

  const handleAddNativeHostRoot = useCallback(async () => {
    if (!nativeHostAvailable || isAddingNativeHost) return
    setIsAddingNativeHost(true)
    try {
      await addNativeHostRoot()
    } finally {
      setIsAddingNativeHost(false)
    }
  }, [addNativeHostRoot, isAddingNativeHost, nativeHostAvailable])

  const handleRemoveRoot = useCallback(
    (root: RootInfo) => {
      // Close the folder popover first so the confirmation dialog is the only
      // layer on screen (and the only role="dialog" in the DOM).
      setIsRootsOpen(false)
      setPendingRemoval(root)
      setRemovalPendingCount(null)
      const token = ++removalCountTokenRef.current
      void countUnsyncedChanges(root.name, activeProjectId).then((count) => {
        if (removalCountTokenRef.current !== token) return
        setRemovalPendingCount(count === null ? 'unknown' : count)
      })
    },
    [activeProjectId]
  )

  const handleConfirmRemove = useCallback(async () => {
    if (!pendingRemoval) return
    try {
      await removeRoot(pendingRemoval.id)
    } catch (error) {
      // The dialog must not stay open (and silent) when the removal fails:
      // removeRoot can reject on a database error, and ConfirmDialog only
      // re-enables its buttons when onConfirm settles.
      console.error('[FolderSelector] Failed to remove root:', error)
      toast.error(t('projectRoots.removeRootFailed', { name: pendingRemoval.name }))
    } finally {
      setPendingRemoval(null)
      setRemovalPendingCount(null)
    }
  }, [pendingRemoval, removeRoot, t])

  const handleReviewPendingFirst = useCallback(async () => {
    setPendingRemoval(null)
    setRemovalPendingCount(null)
    try {
      const { useWorkspaceStore } = await import('@/store/workspace.store')
      useWorkspaceStore.getState().showPreviewPanel()
    } catch (error) {
      console.warn('[FolderSelector] Failed to open the sync preview:', error)
    }
  }, [])

  const handleRestorePermission = useCallback(
    async (root: RootInfo) => {
      if (!activeProjectId) return
      await restoreRootPermission({
        projectId: activeProjectId,
        root,
        sidePanel: isSidePanel,
        strings: {
          restored: t('projectRoots.permissionRestored'),
          denied: t('projectRoots.permissionDenied'),
          failed: t('projectRoots.permissionFailed'),
          timedOut: t('projectRoots.permissionTimedOut'),
        },
        loadRoots,
      })
    },
    [activeProjectId, isSidePanel, loadRoots, t]
  )

  const handleToggleReadOnly = useCallback(
    async (rootId: string) => {
      await toggleReadOnly(rootId)
    },
    [toggleReadOnly]
  )

  // Add-folder actions. They used to hang off a separate "+" button beside the
  // folder pill; they now live at the bottom of the folder popover, so the
  // toolbar row carries ONE folder control instead of a pill + a plus.
  const canAddFolder = canPickDirectory || nativeHostAvailable
  const addingFolder = isAdding || isAddingNativeHost

  const addFolderActionClass = cn(
    'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-neutral-600 transition-colors',
    'hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-neutral-100',
    addingFolder && 'cursor-wait opacity-70'
  )

  const addFolderActions = canAddFolder && (
    <div className="p-1.5">
      {canPickDirectory && (
        <button
          type="button"
          disabled={addingFolder}
          onClick={() => {
            setIsRootsOpen(false)
            void handleAddRoot()
          }}
          className={addFolderActionClass}
        >
          {isAdding ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <FolderOpen className="h-4 w-4" />
          )}
          <span>{t('projectRoots.openLocalFolder')}</span>
        </button>
      )}
      {nativeHostAvailable && (
        <button
          type="button"
          disabled={addingFolder}
          onClick={() => {
            setIsRootsOpen(false)
            void handleAddNativeHostRoot()
          }}
          className={addFolderActionClass}
        >
          {isAddingNativeHost ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <HardDrive className="h-4 w-4" />
          )}
          <span>{t('projectRoots.openViaNativeHost')}</span>
        </button>
      )}
    </div>
  )

  // Sandbox: no directory picker and no native host — nothing can ever be
  // authorized. Keep a disabled pill so the control does not silently vanish.
  if (!canAddFolder && roots.length === 0) {
    return (
      <button
        type="button"
        disabled
        title={t('folderSelector.sandboxMode')}
        aria-label={t('folderSelector.sandboxMode')}
        className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium text-neutral-500 opacity-70 dark:text-neutral-400 max-sm:w-7 max-sm:px-0"
      >
        <FolderOpen className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">{t('projectRoots.chooseFolder')}</span>
      </button>
    )
  }

  // The pill label is short; the full count stays in the tooltip (title).
  // Wide (>= sm): first folder name + "+N" overflow. Narrow (< sm) collapses
  // to the folder glyph with a numeric badge, matching how the agent / mode /
  // policy pills drop their labels on phones.
  const fullLabel =
    roots.length === 0
      ? t('projectRoots.chooseLocalFolder')
      : t('projectRoots.authorizedCount', { count: String(roots.length) })

  return (
    <div className="relative flex min-w-0 items-center" ref={containerRef}>
      <Popover
        modal={false}
        open={isRootsOpen}
        onOpenChange={(open) => {
          setIsRootsOpen(open)
        }}
      >
        <PopoverTrigger asChild>
          <button
            ref={triggerRef}
            type="button"
            aria-label={t('projectRoots.title')}
            aria-expanded={isRootsOpen}
            title={fullLabel}
            className={cn(
              'inline-flex h-8 min-w-0 items-center gap-1.5 rounded-lg border-none bg-transparent px-2 text-xs font-medium text-neutral-600',
              'transition-colors hover:bg-neutral-100 hover:text-neutral-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1',
              'dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-neutral-100',
              // Every state collapses to the bare glyph on phones (same as the
              // agent / mode / policy pills) — including the empty state, whose
              // "choose local folder" label is wide-screen only.
              'max-sm:w-7 max-sm:justify-center max-sm:px-0'
            )}
          >
            <span className="relative inline-flex shrink-0 items-center">
              <FolderOpen className="h-3.5 w-3.5" />
              {roots.length > 0 && (
                <span
                  aria-hidden="true"
                  className="absolute -right-2 -top-1.5 min-w-[13px] rounded-full bg-primary-600 px-1 text-center text-[9px] font-semibold leading-[13px] text-white sm:hidden"
                >
                  {roots.length}
                </span>
              )}
            </span>
            {roots.length === 0 ? (
              <span className="hidden min-w-0 truncate sm:inline">
                {t('projectRoots.chooseFolder')}
              </span>
            ) : (
              <span className="hidden min-w-0 items-center gap-1 sm:inline-flex">
                {/* Capped at 120px (same as the agent pill's label) so a long
                    folder name ellipsizes instead of pushing the agent / mode /
                    policy pills off the toolbar row. */}
                <span className="min-w-0 max-w-[120px] truncate">{roots[0]?.name}</span>
                {roots.length > 1 && (
                  <span className="shrink-0 text-[11px] font-semibold text-neutral-400 dark:text-neutral-500">
                    +{roots.length - 1}
                  </span>
                )}
              </span>
            )}
            <ChevronDown
              aria-hidden="true"
              className={cn(
                'hidden h-3 w-3 shrink-0 text-neutral-400 transition-transform dark:text-neutral-500 sm:block',
                isRootsOpen && 'rotate-180'
              )}
            />
          </button>
        </PopoverTrigger>
        {/* Opens upward: the trigger lives at the bottom of the composer, so a
            downward popover would fall off the viewport. */}
        <PopoverContent
          side="top"
          align="start"
          sideOffset={8}
          className="w-[min(22rem,calc(100vw-2rem))] p-0"
        >
          <div className="max-h-72 overflow-y-auto p-1.5">
            {roots.length === 0 ? (
              <div className="px-2.5 py-3 text-xs leading-relaxed text-muted-foreground">
                {t('projectRoots.emptyHint')}
              </div>
            ) : (
              roots.map((root) => (
                <RootRow
                  key={root.id}
                  root={root}
                  onRemove={() => handleRemoveRoot(root)}
                  onRestorePermission={() => handleRestorePermission(root)}
                  onToggleReadOnly={() => handleToggleReadOnly(root.id)}
                  t={t}
                />
              ))
            )}
          </div>
          {canAddFolder && (
            <>
              <div className="h-px bg-neutral-100 dark:bg-neutral-800" aria-hidden="true" />
              {addFolderActions}
            </>
          )}
        </PopoverContent>
      </Popover>

      <ConfirmDialog
        open={!!pendingRemoval}
        anchor={triggerRef.current}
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
        tone="danger"
        extraAction={
          removalPendingCount === 'unknown' ||
          (typeof removalPendingCount === 'number' && removalPendingCount > 0)
            ? {
                label: t('projectRoots.reviewPendingBeforeRemove'),
                onClick: () => void handleReviewPendingFirst(),
              }
            : undefined
        }
        onOpenChange={(open) => {
          if (!open) {
            setPendingRemoval(null)
            setRemovalPendingCount(null)
          }
        }}
        onConfirm={handleConfirmRemove}
      />
    </div>
  )
}

/**
 * One authorized folder row. The row is informational; only the actions
 * button is interactive so the list never implies folder switching.
 */
function RootRow({
  root,
  onRemove,
  onRestorePermission,
  onToggleReadOnly,
  t,
}: {
  root: RootInfo
  onRemove: () => void
  onRestorePermission: () => void
  onToggleReadOnly: () => void
  t: (key: string, params?: Record<string, string>) => string
}) {
  const isReady = root.status === 'ready'
  const needsActivation = root.status === 'needs_user_activation'

  return (
    <div
      className={cn(
        'relative flex min-h-12 items-center gap-2 rounded-lg px-2.5 py-2',
        needsActivation ? 'bg-amber-50 dark:bg-amber-900/20' : 'hover:bg-muted/70'
      )}
    >
      <FolderOpen
        className={cn(
          'h-5 w-5 flex-shrink-0',
          isReady ? 'text-secondary' : needsActivation ? 'text-amber-600' : 'text-muted-foreground'
        )}
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5 text-sm text-foreground">
          <span className="truncate">{root.name}</span>
          {root.readOnly && <Lock className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />}
          {(root.backend ?? 'fsaccess') === 'native-host' ? (
            <span
              className="flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-sm bg-primary/10 text-primary-600 dark:text-primary-400"
              title={t('projectRoots.nativeHostBadge')}
              aria-label={t('projectRoots.nativeHostBadge')}
            >
              <HardDrive className="h-3 w-3" />
            </span>
          ) : (
            <span
              className="flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground"
              title={t('projectRoots.browserAccessBadge')}
              aria-label={t('projectRoots.browserAccessBadge')}
            >
              <Globe2 className="h-3 w-3" />
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <span
            className={cn(
              'h-1.5 w-1.5 rounded-full',
              isReady ? 'bg-success' : needsActivation ? 'bg-amber-400' : 'bg-gray-300'
            )}
          />
          <span>
            {needsActivation
              ? t('projectRoots.restorePermission')
              : root.readOnly
                ? t('projectRoots.readOnly')
                : t('projectRoots.title')}
          </span>
        </div>
      </div>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`${t('projectRoots.menuLabel')}: ${root.name}`}
            aria-haspopup="menu"
            className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={4} className="min-w-[170px]">
          {needsActivation && (
            <DropdownMenuItem
              onSelect={() => void onRestorePermission()}
              className="text-amber-700 focus:bg-amber-50 focus:text-amber-700 dark:text-amber-400 dark:focus:bg-amber-900/20 dark:focus:text-amber-400"
            >
              <RefreshCw className="h-4 w-4" />
              <span>{t('projectRoots.restorePermission')}</span>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => void onToggleReadOnly()}>
            <Lock className="h-4 w-4" />
            <span>
              {root.readOnly ? t('projectRoots.enableWrite') : t('projectRoots.makeReadOnly')}
            </span>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => void onRemove()}
            className="text-danger focus:bg-danger/10 focus:text-danger"
          >
            <X className="h-4 w-4" />
            <span>{t('projectRoots.removeRoot')}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
