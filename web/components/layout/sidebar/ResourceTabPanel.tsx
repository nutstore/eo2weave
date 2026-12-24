import { useState, useCallback, useMemo, useRef, memo } from 'react'
import { Terminal } from 'lucide-react'
import { toast } from 'sonner'
import { Icon } from '@/components/icons/hgi'
import {
  BrandButton,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@creatorweave/ui'
import { useOPFSStore } from '@/store/opfs.store'
import { useWorkspaceStore } from '@/store/workspace.store'
import { useFolderAccessStore } from '@/store/folder-access.store'
import { useSkillsStore } from '@/store/skills.store'
import { isSidePanelMode } from '@/agent/workspace-assistant-context'
import { useNativeHostPing } from '@/hooks/useNativeHostPing'
import { getRuntimeCapability } from '@/storage/runtime-capability'
import { FileTreePanel } from '@/components/file-viewer/FileTreePanel'
import { GitBranchBadge } from '@/components/file-viewer/GitBranchBadge'
import { useGitBranch } from '@/hooks/useGitBranch'
import { useOpfsGitBranches } from '@/hooks/useOpfsGitBranches'
import { SnapshotList } from '@/components/sync/SnapshotList'
import { useT } from '@/i18n'
import { NativeHostExecutor } from '@/opfs/native-disk/executor-native-host'
import { useRootRemovalConfirmation } from '@/components/layout/useRootRemovalConfirmation'
import { RootRemovalConfirmDialog } from '@/components/layout/RootRemovalConfirmDialog'
import type { RootInfo } from '@/types/folder-access'
import { useComposerInsertStore } from '@/store/composer-insert.store'

// 'pending' is intentionally absent: pending changes are reviewed in the
// conversation axis (the strip above the composer + the docked diff pane), not
// in a sidebar tab that duplicates the same fact on the far left.
export type ResourceTab = 'files' | 'plugins' | 'snapshots'

/** Shared read-only executor used by Native Host-backed file trees. */
const nativeHostTreeExecutor = new NativeHostExecutor()

/** Memoized wrapper for FileTreePanel with stable callbacks per root */
const RootFileTreePanel = memo(function RootFileTreePanel({
  root,
  selectedFilePath,
  revealTargetPath,
  rootsLength,
  onFileSelect,
  onInspect,
  onFileDelete,
  onRevealComplete,
  onRemoveRoot,
  onToggleReadOnly,
  onRestorePermission,
  activeProjectId,
  nativeHostAvailable,
  collapsed,
  onToggleCollapse,
}: {
  root: RootInfo
  selectedFilePath?: string | null
  revealTargetPath?: string | null
  rootsLength: number
  onFileSelect: (fullPath: string, handle: FileSystemFileHandle | null) => void
  onInspect?: ((fullPath: string, handle: FileSystemFileHandle | null) => void) | undefined
  onFileDelete?: (
    rootName: string,
    path: string,
    node: {
      kind: 'file' | 'directory'
      handle: FileSystemFileHandle | FileSystemDirectoryHandle | null
    },
    pos: { x: number; y: number }
  ) => void
  onRevealComplete?: (() => void) | undefined
  /** Ask the panel to confirm removal in the app dialog (never window.confirm) */
  onRemoveRoot: (root: RootInfo, anchor: HTMLElement | null) => void
  onToggleReadOnly: (root: RootInfo) => void
  onRestorePermission: (root: RootInfo) => void
  /** Gates the restore item: restoring needs the project the root belongs to */
  activeProjectId: string | null
  /** Whether the native host answered its last ping (gates OS-level actions) */
  nativeHostAvailable: boolean
  collapsed: boolean
  onToggleCollapse: (rootName: string) => void
}) {
  const t = useT()
  // Anchor for the removal confirmation bubble: the row stays mounted while
  // the bubble is open, so it never loses its anchor.
  const rowRef = useRef<HTMLDivElement>(null)
  const needsActivation = root.status === 'needs_user_activation'
  /** Copy the root's workspace path (its name prefix) to the clipboard */
  const handleCopyRootPath = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(root.name)
    } catch (error) {
      console.error('[ResourceTabPanel] Failed to copy root path:', error)
    }
  }, [root.name])
  /**
   * "Reference in chat": insert a `#rootName` chip into the composer — the
   * reference only, no prompt text, so the user stays the one who decides
   * what to ask.
   */
  const handleReferenceInChat = useCallback(() => {
    // Tag with the active conversation so a pending request can never be
    // consumed by another conversation's composer after a switch.
    useComposerInsertStore
      .getState()
      .requestMention(root.name, undefined, useWorkspaceStore.getState().activeWorkspaceId)
  }, [root.name])
  // Reveal / terminal act on a real disk path: only Native Host roots have one
  // (an FS Access root sits behind a browser handle the host cannot touch),
  // and the action is only offered while the host answers its ping.
  const canOpenInSystem = root.backend === 'native-host' && !!root.scopeId && nativeHostAvailable
  const handleRevealInFileManager = useCallback(async () => {
    if (!root.scopeId) return
    try {
      await nativeHostTreeExecutor.revealRoot(root.scopeId)
    } catch (error) {
      console.error('[ResourceTabPanel] Failed to reveal root in file manager:', error)
      toast.error(
        t('projectRoots.revealFailed', {
          error: error instanceof Error ? error.message : String(error),
        })
      )
    }
  }, [root.scopeId, t])
  const handleOpenInTerminal = useCallback(async () => {
    if (!root.scopeId) return
    try {
      await nativeHostTreeExecutor.openTerminalAt(root.scopeId)
    } catch (error) {
      console.error('[ResourceTabPanel] Failed to open root in terminal:', error)
      toast.error(
        t('projectRoots.openInTerminalFailed', {
          error: error instanceof Error ? error.message : String(error),
        })
      )
    }
  }, [root.scopeId, t])
  // Multi-root mode hides the tree's own header, so the branch badge has to
  // live in this heading — the hook also covers Native Host roots, which have
  // no directory handle and read through the executor instead.
  const nativeHostBacked = root.backend === 'native-host'
  const gitBranch = useGitBranch({
    handle: root.handle,
    executor: nativeHostBacked ? nativeHostTreeExecutor : null,
    rootId: nativeHostBacked ? root.scopeId : null,
  })
  // Per-root external refresh signal: the tree's built-in header (with its
  // refresh button) is hidden in multi-root mode, so expose refresh here.
  const [refreshSignal, setRefreshSignal] = useState(0)
  // The panel's own refresh used to bump this; the root row is the only
  // refresh affordance now, so it must rescan project skills too (issue #234).
  const bumpSkillsScanVersion = useSkillsStore((s) => s.bumpSkillsScanVersion)
  const handleFileSelect = useCallback(
    (path: string, handle: FileSystemFileHandle | null) => {
      // Virtual OPFS root: paths in cachedPaths are already workspace-relative
      // (no rootName prefix), so pass through unchanged.
      const fullPath = root.id === '__opfs__' ? path : `${root.name}/${path}`
      onFileSelect(fullPath, handle)
    },
    [onFileSelect, root.name, root.id]
  )

  const handleInspect = useCallback<(path: string, handle: FileSystemFileHandle | null) => void>(
    onInspect
      ? (path, handle) => {
          const fullPath = root.id === '__opfs__' ? path : `${root.name}/${path}`
          onInspect(fullPath, handle)
        }
      : () => {},
    [onInspect, root.name, root.id]
  )

  const handleDelete = useCallback(
    (
      path: string,
      node: {
        kind: 'file' | 'directory'
        handle: FileSystemFileHandle | FileSystemDirectoryHandle | null
      },
      pos: { x: number; y: number }
    ) => {
      // Pass '__opfs__' sentinel for virtual root so the delete handler knows
      // not to prepend rootName to the path.
      onFileDelete?.(root.id === '__opfs__' ? '__opfs__' : root.name, path, node, pos)
    },
    [onFileDelete, root.name, root.id]
  )

  /**
   * Node-level "reference in chat": same path prefixing rule as selection, and
   * reference only — no prompt text, so the user decides what to ask.
   */
  const handleReferenceNode = useCallback(
    (path: string) => {
      const fullPath = root.id === '__opfs__' ? path : `${root.name}/${path}`
      useComposerInsertStore
        .getState()
        .requestMention(fullPath, undefined, useWorkspaceStore.getState().activeWorkspaceId)
    },
    [root.id, root.name]
  )
  // Node-level OS actions: same native-host gate as the root row, with the node
  // path resolved inside the scope (the host rejects anything that escapes it).
  const handleRevealNode = useCallback(
    async (path: string) => {
      if (!root.scopeId) return
      try {
        await nativeHostTreeExecutor.revealRoot(root.scopeId, path)
      } catch (error) {
        console.error('[ResourceTabPanel] Failed to reveal node in file manager:', error)
        toast.error(
          t('projectRoots.revealFailed', {
            error: error instanceof Error ? error.message : String(error),
          })
        )
      }
    },
    [root.scopeId, t]
  )
  // Terminal is offered for directory nodes only (the tree never shows it on a
  // file), so the node path already is the directory to open.
  const handleOpenNodeInTerminal = useCallback(
    async (path: string) => {
      if (!root.scopeId) return
      try {
        await nativeHostTreeExecutor.openTerminalAt(root.scopeId, path)
      } catch (error) {
        console.error('[ResourceTabPanel] Failed to open node in terminal:', error)
        toast.error(
          t('projectRoots.openInTerminalFailed', {
            error: error instanceof Error ? error.message : String(error),
          })
        )
      }
    },
    [root.scopeId, t]
  )

  const rootRevealTarget = useMemo(() => {
    if (!revealTargetPath) return null
    // The OPFS root only owns the reveal target when no real root is mounted:
    // GoToFile resolves its relative path against the mounted roots, so a
    // stray OPFS file with the same relative name must not steal the reveal.
    if (root.id === '__opfs__') return rootsLength === 0 ? revealTargetPath : null
    if (selectedFilePath?.startsWith(`${root.name}/`)) return revealTargetPath
    if (rootsLength === 1) return revealTargetPath
    return null
  }, [revealTargetPath, selectedFilePath, root.name, root.id, rootsLength])

  const rootSelectedPath =
    root.id === '__opfs__'
      ? (selectedFilePath ?? null)
      : selectedFilePath?.startsWith(`${root.name}/`)
        ? selectedFilePath.slice(root.name.length + 1)
        : null

  // Auto-expand when there's a revealTarget for this root
  const shouldReveal = rootRevealTarget !== null

  return (
    <div className="flex-shrink-0">
      {/* ONE root row shape for every case: a single mounted root used to
          render a different header (uppercase title + branch + refresh), so
          the panel changed appearance purely because a second root was
          mounted. The list now always renders root rows. */}
      {/* Vertical breathing room lives on this wrapper, not on the row: the
          row needs a hover background spanning its full width, and padding on
          the same element would inset that background instead. */}
      <div className="px-2 pt-1.5">
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              ref={rowRef}
              className="hover:bg-hover flex w-full items-center gap-1.5 rounded-md text-xs font-semibold text-secondary transition-colors"
            >
              {/* The toggle button owns the whole row — name AND branch badge — so
              a click anywhere on the row expands/collapses the root. The badge
              used to sit outside the button and swallowed most of the row's
              hit area whenever the branch name was long. Only the refresh
              button keeps its own hit area. */}
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1.5 text-left"
                aria-expanded={!collapsed || shouldReveal}
                onClick={() => onToggleCollapse(root.name)}
              >
                {/* Chevron slot + icon sizes mirror TreeNodeRow exactly: the OPFS
                entries render through the same tree component at the panel's
                top level, so a root row and an OPFS folder row must sit at
                the same x and use the same icon size. */}
                <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                  {collapsed && !shouldReveal ? (
                    <Icon name="chevronRight" className="text-tertiary h-3.5 w-3.5" />
                  ) : (
                    <Icon name="chevronDown" className="text-tertiary h-3.5 w-3.5" />
                  )}
                </span>
                <Icon name="folder" className="h-3.5 w-3.5 shrink-0 text-warning" />
                <span className="truncate">{root.name}</span>
                {/* "Local" marker: this row is a folder on the user's own machine
                (browser FS Access or Native Host). OPFS entries sit at the
                same level without a badge, so this is what tells them apart. */}
                <span
                  className="border-subtle text-tertiary shrink-0 rounded border px-1 text-[10px] font-normal leading-4"
                  title={t('fileTree.localRoot')}
                >
                  {t('fileTree.localRoot')}
                </span>
                {/* The name takes the remaining width and is what truncates; the
                branch badge keeps its natural size because this row is the only
                place the branch is shown, so cutting it off loses information
                the name can recover from the tooltip. */}
                <GitBranchBadge
                  info={gitBranch}
                  className="min-w-0 shrink-0 justify-end overflow-hidden"
                />
              </button>
              <button
                type="button"
                className="text-tertiary mr-1.5 shrink-0 rounded p-1 transition-colors hover:bg-border hover:text-secondary"
                title={t('common.refresh')}
                aria-label={t('common.refresh')}
                onClick={() => {
                  // The tree panel's own refresh used to rescan project skills; the
                  // root row is now the only refresh affordance (issue #234 review).
                  setRefreshSignal((s) => s + 1)
                  bumpSkillsScanVersion()
                }}
              >
                <Icon name="refresh" className="h-3 w-3" />
              </button>
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent className="w-48">
            <ContextMenuItem onClick={() => void handleCopyRootPath()}>
              <Icon name="copy" className="mr-2 h-3.5 w-3.5" />
              {t('projectRoots.copyName')}
            </ContextMenuItem>
            <ContextMenuItem onClick={handleReferenceInChat}>
              <Icon name="hashtag" className="mr-2 h-3.5 w-3.5" />
              {t('projectRoots.referenceInChat')}
            </ContextMenuItem>
            <ContextMenuSeparator />
            {needsActivation && !!activeProjectId && (
              <ContextMenuItem
                onClick={() => void onRestorePermission(root)}
                className="text-amber-700 focus:bg-amber-50 focus:text-amber-700 dark:text-amber-400 dark:focus:bg-amber-900/20 dark:focus:text-amber-400"
              >
                <Icon name="refresh" className="mr-2 h-3.5 w-3.5" />
                {t('projectRoots.restorePermission')}
              </ContextMenuItem>
            )}
            <ContextMenuItem onClick={() => onToggleReadOnly(root)}>
              <Icon name="lockKey" className="mr-2 h-3.5 w-3.5" />
              {root.readOnly ? t('projectRoots.enableWrite') : t('projectRoots.makeReadOnly')}
            </ContextMenuItem>
            {canOpenInSystem && (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem onClick={() => void handleRevealInFileManager()}>
                  <Icon name="folderOpen" className="mr-2 h-3.5 w-3.5" />
                  {t('projectRoots.revealInFileManager')}
                </ContextMenuItem>
                <ContextMenuItem onClick={() => void handleOpenInTerminal()}>
                  <Terminal className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
                  {t('projectRoots.openInTerminal')}
                </ContextMenuItem>
              </>
            )}
            <ContextMenuSeparator />
            <ContextMenuItem
              onClick={() => onRemoveRoot(root, rowRef.current)}
              className="text-danger focus:bg-danger/10 focus:text-danger"
            >
              <Icon name="delete" className="mr-2 h-3.5 w-3.5" />
              {t('projectRoots.removeRoot')}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </div>
      <div hidden={collapsed && !shouldReveal}>
        <FileTreePanel
          directoryHandle={root.handle}
          diskRootId={root.backend === 'native-host' ? root.scopeId : null}
          diskExecutor={root.backend === 'native-host' ? nativeHostTreeExecutor : null}
          rootName={root.name}
          // Virtual OPFS-only root: don't filter cachedPaths by name prefix
          // (files were written without any rootName prefix in pure-OPFS mode).
          pathPrefix={root.id === '__opfs__' ? null : root.name}
          onFileSelect={handleFileSelect}
          selectedPath={rootSelectedPath}
          onInspect={handleInspect}
          onDelete={handleDelete}
          onReferenceInChat={handleReferenceNode}
          // Only a disk-backed root has a path the OS can open; an FS Access
          // root sits behind a browser handle the native host cannot touch.
          onRevealInFileManager={canOpenInSystem ? handleRevealNode : undefined}
          onOpenInTerminal={canOpenInSystem ? handleOpenNodeInTerminal : undefined}
          revealTarget={rootRevealTarget}
          onRevealComplete={onRevealComplete}
          showHeader={false}
          gitBranch={gitBranch}
          refreshSignal={refreshSignal}
        />
      </div>
    </div>
  )
})

/**
 * Top-level OPFS entries: files the AI wrote straight into browser storage.
 *
 * They are siblings of the mounted roots, not children of a synthetic root,
 * so this renders the tree with no root row and at the root-row indent
 * (indentBase 0).
 */
const OpfsFileTree = memo(function OpfsFileTree({
  selectedFilePath,
  revealTargetPath,
  rootsLength,
  excludeTopLevelNames,
  onFileSelect,
  onInspect,
  onFileDelete,
  onRevealComplete,
}: {
  selectedFilePath?: string | null
  revealTargetPath?: string | null
  rootsLength: number
  /** Mounted root names: their OPFS mirrors are shown as root rows, not here. */
  excludeTopLevelNames?: string[]
  onFileSelect: (fullPath: string, handle: FileSystemFileHandle | null) => void
  onInspect?: ((fullPath: string, handle: FileSystemFileHandle | null) => void) | undefined
  onFileDelete?: (
    rootName: string,
    path: string,
    node: {
      kind: 'file' | 'directory'
      handle: FileSystemFileHandle | FileSystemDirectoryHandle | null
    },
    pos: { x: number; y: number }
  ) => void
  onRevealComplete?: (() => void) | undefined
}) {
  const handleDelete = useCallback(
    (
      path: string,
      node: {
        kind: 'file' | 'directory'
        handle: FileSystemFileHandle | FileSystemDirectoryHandle | null
      },
      pos: { x: number; y: number }
    ) => {
      // '__opfs__' sentinel: the delete handler must not prepend a root name.
      onFileDelete?.('__opfs__', path, node, pos)
    },
    [onFileDelete]
  )

  // These entries have no root row, so the branch badge has to come from the
  // node itself: read `.git/HEAD` for the workspace's top-level OPFS folders.
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)
  const gitBranches = useOpfsGitBranches(workspaceId)
  // OPFS entries carry workspace-relative paths already (no root prefix).
  const handleReference = useCallback(
    (path: string) => {
      useComposerInsertStore.getState().requestMention(path, undefined, workspaceId)
    },
    [workspaceId]
  )

  return (
    <FileTreePanel
      directoryHandle={null}
      rootName={undefined}
      pathPrefix={null}
      excludeTopLevelNames={excludeTopLevelNames}
      indentBase={0}
      gitBranches={gitBranches}
      onFileSelect={onFileSelect}
      selectedPath={selectedFilePath ?? null}
      onInspect={onInspect}
      onDelete={handleDelete}
      onReferenceInChat={handleReference}
      revealTarget={rootsLength === 0 ? (revealTargetPath ?? null) : null}
      onRevealComplete={onRevealComplete}
      showHeader={false}
    />
  )
})

/**
 * ResourceTabPanel — isolated from conversation state to avoid re-rendering
 * during agent streaming. Only re-renders when its own props change.
 */
export const ResourceTabPanel = memo(function ResourceTabPanel({
  resourceTab,
  onTabChange,
  roots,
  selectedFilePath,
  revealTargetPath,
  rootsLength,
  onFileSelect,
  onInspect,
  onFileDelete,
  onRevealComplete,
  activeProjectId,
  t,
}: {
  resourceTab: ResourceTab
  onTabChange: (tab: ResourceTab) => void
  roots: (RootInfo | { id: string; name: string; handle: FileSystemDirectoryHandle | null })[]
  selectedFilePath?: string | null
  revealTargetPath?: string | null
  rootsLength: number
  onFileSelect: (fullPath: string, handle: FileSystemFileHandle | null) => void
  onInspect?: ((fullPath: string, handle: FileSystemFileHandle | null) => void) | undefined
  onFileDelete?: (
    rootName: string,
    path: string,
    node: {
      kind: 'file' | 'directory'
      handle: FileSystemFileHandle | FileSystemDirectoryHandle | null
    },
    pos: { x: number; y: number }
  ) => void
  onRevealComplete?: (() => void) | undefined
  activeProjectId: string | null
  t: (key: string, params?: Record<string, string | number>) => string
}) {
  // Root collapse state for multi-root file tree
  const [collapsedRoots, setCollapsedRoots] = useState<Set<string>>(new Set())

  // The virtual OPFS root is not a real root: its entries are top-level
  // workspace files, siblings of the mounted folders. Render them flat (no
  // root row) so the panel does not invent a level that does not exist.
  const mountedRoots = useMemo(
    () => roots.filter((r): r is RootInfo => r.id !== '__opfs__'),
    [roots]
  )
  const hasOpfsRoot = useMemo(() => roots.some((r) => r.id === '__opfs__'), [roots])
  // A mounted root is mirrored under files/<rootName>/ and already has its own
  // root row, so those paths are not flat OPFS content.
  const mountedRootNames = useMemo(() => new Set(mountedRoots.map((r) => r.name)), [mountedRoots])
  const isMountedMirrorPath = useCallback(
    (path: string) => mountedRootNames.has(path.split('/')[0]),
    [mountedRootNames]
  )

  const opfsPendingChanges = useOPFSStore((s) => s.pendingChanges)
  const opfsCachedPaths = useOPFSStore((s) => s.cachedPaths)
  // The tree only renders pending creates/modifies + cached paths — pure
  // deletion records produce no nodes, so they must not count as content.
  const opfsDisplayableCount =
    opfsPendingChanges.filter((c) => c.type !== 'delete' && !isMountedMirrorPath(c.path)).length +
    opfsCachedPaths.filter((p) => !isMountedMirrorPath(p)).length

  // "Choose local folder" empty-state button (#82): same entry as the topbar
  // FolderSelector's addFolder. In a side panel the in-panel
  // showDirectoryPicker is unreliable (crbug 40240444 family), so this
  // handler mirrors FolderSelector and hands off to the full-tab
  // /folder-pick page instead of calling addRoot() directly.
  const canPickDirectory = getRuntimeCapability().canPickDirectory
  // Same full-chain probe the topbar FolderSelector uses. With the native host
  // answering there are two ways to authorize a folder — the browser picker
  // and a host-authorized real disk path — so the empty-state CTA becomes a
  // dropdown (same two entries as the folder popover). With only the browser
  // picker available it stays a plain button.
  const nativeHostAvailable = useNativeHostPing() === 'available'
  const canAddFolder = canPickDirectory || nativeHostAvailable
  const isSidePanel = isSidePanelMode()
  const addRoot = useFolderAccessStore((s) => s.addRoot)
  const addNativeHostRoot = useFolderAccessStore((s) => s.addNativeHostRoot)
  const [isAddingFolder, setIsAddingFolder] = useState(false)
  const handleChooseLocalFolder = useCallback(
    async (route: 'browser' | 'native-host') => {
      if (!canAddFolder || isAddingFolder) return
      setIsAddingFolder(true)
      try {
        if (route === 'native-host') {
          await addNativeHostRoot()
          return
        }
        if (isSidePanel) {
          const url = new URL(window.location.href)
          url.hash = ''
          url.search = activeProjectId ? `?projectId=${encodeURIComponent(activeProjectId)}` : ''
          url.pathname = '/folder-pick'
          window.open(url.toString(), '_blank', 'noopener')
          return
        }
        await addRoot()
      } catch (error) {
        console.error('[Sidebar] Failed to open folder:', error)
      } finally {
        setIsAddingFolder(false)
      }
    },
    [addNativeHostRoot, addRoot, activeProjectId, canAddFolder, isAddingFolder, isSidePanel]
  )

  const handleToggleCollapse = useCallback((rootName: string) => {
    setCollapsedRoots((prev) => {
      const next = new Set(prev)
      if (next.has(rootName)) {
        next.delete(rootName)
      } else {
        next.add(rootName)
      }
      return next
    })
  }, [])

  // ---- Root-row context menu actions -----------------------------------
  // Same behaviors as FolderSelector's per-root actions menu; the removal
  // confirmation state machine is shared (useRootRemovalConfirmation) so both
  // entries count unsynced changes and word the warning identically.
  const removeRootAction = useFolderAccessStore((s) => s.removeRoot)
  const toggleReadOnlyAction = useFolderAccessStore((s) => s.toggleReadOnly)
  const loadRootsAction = useFolderAccessStore((s) => s.loadRoots)
  const removalConfirmation = useRootRemovalConfirmation({
    activeProjectId,
    removeRoot: removeRootAction,
    t,
  })
  // Anchor for the removal confirmation bubble — the row that opened the
  // context menu stays mounted while the bubble shows.
  const [removalAnchor, setRemovalAnchor] = useState<HTMLElement | null>(null)

  const handleRemoveRoot = useCallback(
    (root: RootInfo, anchor: HTMLElement | null) => {
      setRemovalAnchor(anchor)
      removalConfirmation.requestRemoval(root)
    },
    [removalConfirmation]
  )

  const handleToggleReadOnly = useCallback(
    async (root: RootInfo) => {
      try {
        await toggleReadOnlyAction(root.id)
      } catch (error) {
        console.error('[ResourceTabPanel] Failed to toggle read-only:', error)
        toast.error(
          t('projectRoots.toggleFailed', {
            error: error instanceof Error ? error.message : String(error),
          })
        )
      }
    },
    [toggleReadOnlyAction, t]
  )

  const handleRestorePermission = useCallback(
    async (root: RootInfo) => {
      if (!activeProjectId) return
      // Dynamic import keeps the native-fs chain out of the sidebar's static
      // module graph — only this explicit action needs it.
      const { restoreRootPermission } = await import('@/lib/folder-permission')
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
        loadRoots: loadRootsAction,
      })
    },
    [activeProjectId, isSidePanel, loadRootsAction, t]
  )

  return (
    <div className="border-subtle flex h-full flex-col overflow-hidden border-t dark:bg-card">
      {/* Tab buttons — pill row, no divider under it: the design separates the
          two panels, not the tab bar from its content. */}
      <div className="mb-0.5 flex shrink-0 items-center gap-1 px-1.5 pt-1">
        <BrandButton
          variant="ghost"
          className={`h-9 gap-1.5 rounded-lg px-2 text-[13px] ${
            resourceTab === 'files'
              ? 'bg-hover font-semibold text-foreground'
              : 'text-tertiary hover:bg-hover hover:text-secondary'
          }`}
          onClick={() => onTabChange('files')}
        >
          <Icon name="folder" className="h-3.5 w-3.5" />
          {t('sidebar.files')}
        </BrandButton>
        <BrandButton
          variant="ghost"
          className={`h-9 gap-1.5 rounded-lg px-2 text-[13px] ${
            resourceTab === 'snapshots'
              ? 'bg-hover font-semibold text-foreground'
              : 'text-tertiary hover:bg-hover hover:text-secondary'
          }`}
          onClick={() => onTabChange('snapshots')}
        >
          <Icon name="clock" className="h-3.5 w-3.5" />
          {t('sidebar.snapshots')}
        </BrandButton>
        {/* Plugins tab hidden for now */}
        {/* <BrandButton
          variant="ghost"
          className={`h-7 gap-1 px-2 py-1 text-xs ${
            resourceTab === 'plugins'
              ? 'bg-primary-50 text-primary-700 dark:bg-primary-100/30 dark:text-primary-700'
              : ''
          }`}
          onClick={() => onTabChange('plugins')}
        >
          <Puzzle className="h-3 w-3" />
          {t('sidebar.plugins')}
        </BrandButton> */}
      </div>

      {/* Tab content */}
      <div
        className="border-subtle flex-1 overflow-hidden border-t bg-white dark:border-border dark:bg-card"
        data-tour="file-tree"
      >
        {resourceTab === 'files' &&
          (mountedRoots.length === 0 && opfsDisplayableCount === 0 ? (
            <div className="flex h-full flex-col justify-center px-4 py-5">
              <div className="w-full max-w-sm">
                {/* text-balance: keeps the two bullets from leaving an orphan
                    character on the last line of a narrow sidebar. */}
                <h3 className="mb-2.5 w-full text-balance text-center text-[13px] font-semibold leading-5 text-secondary">
                  {t('sidebar.localFilesEmpty.title')}
                </h3>
                <ul className="w-full list-disc pl-[18px] text-[13px] leading-[1.65] text-muted-foreground">
                  <li>{t('sidebar.localFilesEmpty.aiHint')}</li>
                  <li className="mt-1">{t('sidebar.localFilesEmpty.localHint')}</li>
                </ul>
                {/* Real mount entry (#82): the folder popover's add-folder
                    actions, surfaced where an empty workspace needs them.
                    Two routes (browser picker + native host) collapse into a
                    dropdown; a single route stays a plain button. Hides when
                    neither is available (sandbox / mobile). */}
                {canAddFolder && (
                  <div className="mt-4 flex justify-center">
                    {nativeHostAvailable && canPickDirectory ? (
                      <DropdownMenu modal={false}>
                        <DropdownMenuTrigger asChild>
                          <BrandButton
                            variant="outline"
                            className="h-9 gap-2 px-4 text-sm"
                            disabled={isAddingFolder}
                            aria-haspopup="menu"
                          >
                            {isAddingFolder ? (
                              <Icon name="loading" className="h-4 w-4 animate-spin" />
                            ) : (
                              <Icon name="folderOpen" className="h-4 w-4" />
                            )}
                            {t('projectRoots.chooseLocalFolder')}
                            <Icon name="chevronDown" className="h-3.5 w-3.5 opacity-60" />
                          </BrandButton>
                        </DropdownMenuTrigger>
                        {/* Opens upward: the CTA sits low in the empty state, and
                            Radix still flips it down if there is no room above. */}
                        <DropdownMenuContent
                          align="center"
                          side="top"
                          sideOffset={4}
                          collisionPadding={8}
                          className="min-w-[200px]"
                        >
                          <DropdownMenuItem
                            onSelect={() => void handleChooseLocalFolder('browser')}
                          >
                            <Icon name="folderOpen" className="h-4 w-4" />
                            <span>{t('projectRoots.openLocalFolder')}</span>
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() => void handleChooseLocalFolder('native-host')}
                          >
                            <Icon name="folderOpen" className="h-4 w-4" />
                            <span>{t('projectRoots.openViaNativeHost')}</span>
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : (
                      <BrandButton
                        variant="outline"
                        className="h-9 gap-2 px-4 text-sm"
                        onClick={() =>
                          void handleChooseLocalFolder(
                            nativeHostAvailable ? 'native-host' : 'browser'
                          )
                        }
                        disabled={isAddingFolder}
                      >
                        {isAddingFolder ? (
                          <Icon name="loading" className="h-4 w-4 animate-spin" />
                        ) : (
                          <Icon name="folderOpen" className="h-4 w-4" />
                        )}
                        {t('projectRoots.chooseLocalFolder')}
                      </BrandButton>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="custom-scrollbar flex h-full flex-col overflow-y-auto">
              {mountedRoots.map((root) => (
                <RootFileTreePanel
                  key={root.id}
                  root={root}
                  selectedFilePath={selectedFilePath}
                  revealTargetPath={revealTargetPath}
                  rootsLength={rootsLength}
                  onFileSelect={onFileSelect}
                  onInspect={onInspect}
                  onFileDelete={onFileDelete}
                  onRevealComplete={onRevealComplete}
                  onRemoveRoot={handleRemoveRoot}
                  onToggleReadOnly={handleToggleReadOnly}
                  onRestorePermission={handleRestorePermission}
                  activeProjectId={activeProjectId}
                  nativeHostAvailable={nativeHostAvailable}
                  collapsed={collapsedRoots.has(root.name)}
                  onToggleCollapse={handleToggleCollapse}
                />
              ))}
              {/* OPFS entries ride at the panel's top level, not under a root
                  row: they are siblings of the mounted folders. Skip the tree
                  when it has nothing to show so an empty OPFS area does not
                  print its empty-state hint under the mounted roots. */}
              {hasOpfsRoot && opfsDisplayableCount > 0 && (
                <OpfsFileTree
                  selectedFilePath={selectedFilePath}
                  revealTargetPath={revealTargetPath}
                  rootsLength={rootsLength}
                  excludeTopLevelNames={mountedRoots.map((root) => root.name)}
                  onFileSelect={onFileSelect}
                  onInspect={onInspect}
                  onFileDelete={onFileDelete}
                  onRevealComplete={onRevealComplete}
                />
              )}
            </div>
          ))}

        {/* Plugins tab content hidden for now */}
        {/* resourceTab === 'plugins' && (
          <div className="flex h-full flex-col">
            <SidebarPanelHeader title={t('sidebar.pluginTitle')} />
            <div className="flex flex-1 items-center justify-center p-4">
              <p className="text-xs text-secondary">
                {t('sidebar.pluginManagerHint')}
              </p>
            </div>
          </div>
        ) */}

        {resourceTab === 'snapshots' && (
          <div className="h-full overflow-hidden">
            <SnapshotList limit={300} fullHeight />
          </div>
        )}
      </div>

      <RootRemovalConfirmDialog anchor={removalAnchor} confirmation={removalConfirmation} t={t} />
    </div>
  )
})
