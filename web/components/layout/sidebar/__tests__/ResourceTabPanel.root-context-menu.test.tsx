import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { RootInfo } from '@/types/folder-access'

const mocks = vi.hoisted(() => ({
  removeRoot: vi.fn(),
  toggleReadOnly: vi.fn(),
  loadRoots: vi.fn(),
  refreshPendingChanges: vi.fn(),
  getPendingChanges: vi.fn(),
  showPreviewPanel: vi.fn(),
  countRootPendingChanges: vi.fn(),
  restoreRootPermission: vi.fn(),
  revealRoot: vi.fn(),
  openTerminalAt: vi.fn(),
  toastError: vi.fn(),
  pingState: 'unavailable' as 'probing' | 'available' | 'unavailable',
  // Per-test directory listings for the native-host tree (root path '' first).
  listDirImpl: async (_rootId: string, _path: string): Promise<unknown[]> => [],
  opfsCachedPaths: [] as string[],
}))

vi.mock('@/hooks/useNativeHostPing', () => ({ useNativeHostPing: () => mocks.pingState }))
// The root row reads its labels through useT(); render keys so assertions can
// name them directly (same approach as FolderSelector.test.tsx).
vi.mock('@/i18n', () => ({ useT: () => (key: string) => key }))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError, success: vi.fn() } }))
// Native host executor: the reveal / terminal wrappers are the ones under
// test; the read-only stubs let a native-host root's tree mount in jsdom.
vi.mock('@/opfs/native-disk/executor-native-host', () => ({
  NativeHostExecutor: class {
    revealRoot = mocks.revealRoot
    openTerminalAt = mocks.openTerminalAt
    // Plain functions (not vi.fn): beforeEach calls vi.resetAllMocks(), which
    // would wipe the implementations and make listDir resolve to undefined.
    listDir = (rootId: string, path: string) => mocks.listDirImpl(rootId, path)
    stat = async () => null
    read = async () => ({ content: '', size: 0 })
    listRoots = async () => []
  },
}))
vi.mock('@/lib/folder-permission', () => ({
  restoreRootPermission: mocks.restoreRootPermission,
}))
vi.mock('@/opfs/workspace/root-mirror-cleanup', () => ({
  countRootPendingChanges: mocks.countRootPendingChanges,
}))
// The workspace store is read both reactively (activeWorkspaceId by the tree)
// and imperatively (getState().refreshPendingChanges in the removal counter),
// so the mock has to be a callable hook that also exposes getState. Keep
// activeWorkspaceId null so the tree never kicks off real OPFS workspace reads.
vi.mock('@/store/workspace.store', () => {
  const state = {
    activeWorkspaceId: null as string | null,
    refreshPendingChanges: mocks.refreshPendingChanges,
    getPendingChanges: mocks.getPendingChanges,
    showPreviewPanel: mocks.showPreviewPanel,
  }
  const useWorkspaceStore = (selector?: (s: typeof state) => unknown) =>
    selector ? selector(state) : state
  ;(useWorkspaceStore as unknown as { getState: () => typeof state }).getState = () => state
  return { useWorkspaceStore }
})
vi.mock('@/store/folder-access.store', () => {
  const state = {
    addRoot: vi.fn(),
    adoptPickedRoot: vi.fn(),
    addNativeHostRoot: vi.fn(),
    removeRoot: mocks.removeRoot,
    toggleReadOnly: mocks.toggleReadOnly,
    loadRoots: mocks.loadRoots,
  }
  return {
    useFolderAccessStore: (selector?: (s: typeof state) => unknown) =>
      selector ? selector(state) : state,
  }
})
vi.mock('@/store/opfs.store', () => ({
  useOPFSStore: (selector: (s: unknown) => unknown) =>
    selector({
      pendingChanges: [],
      cachedPaths: mocks.opfsCachedPaths,
      approvedNotSyncedPaths: new Set(),
    }),
}))

import { ResourceTabPanel } from '../ResourceTabPanel'
import { useComposerInsertStore } from '@/store/composer-insert.store'

const readyRoot: RootInfo = {
  id: 'root-photos',
  name: 'photos',
  isDefault: false,
  readOnly: false,
  backend: 'fsaccess',
  scopeId: null,
  handle: null,
  persistedHandle: null,
  status: 'ready',
}

/** A mounted Native Host root — has a real disk scope behind it. */
const nativeHostRoot: RootInfo = {
  id: 'root-docs',
  name: 'docs',
  isDefault: false,
  readOnly: false,
  backend: 'native-host',
  scopeId: 'scope-docs',
  handle: null,
  persistedHandle: null,
  status: 'ready',
}

function renderPanel(roots: RootInfo[], activeProjectId: string | null = null) {
  return render(
    <ResourceTabPanel
      resourceTab="files"
      onTabChange={() => {}}
      roots={roots}
      selectedFilePath={null}
      rootsLength={roots.length}
      onFileSelect={() => {}}
      onFileDelete={() => {}}
      activeProjectId={activeProjectId}
      t={(key) => key}
    />
  )
}

async function openRootMenu(user: ReturnType<typeof userEvent.setup>, name = 'photos') {
  // Right-click anywhere on the root row (the name is the row's own label)
  await user.pointer({ keys: '[MouseRight]', target: screen.getByText(name) })
  await screen.findByRole('menu')
}

describe('ResourceTabPanel — root-row context menu', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.pingState = 'unavailable'
    mocks.listDirImpl = async () => []
    mocks.opfsCachedPaths = []
    mocks.countRootPendingChanges.mockResolvedValue(0)
    mocks.refreshPendingChanges.mockResolvedValue(undefined)
    mocks.getPendingChanges.mockReturnValue(undefined)
    useComposerInsertStore.getState().clearInsert()
  })

  afterEach(() => {
    cleanup()
  })

  it('copies the root folder name to the clipboard', async () => {
    const user = userEvent.setup()
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    renderPanel([readyRoot])
    await openRootMenu(user)
    await user.click(screen.getByRole('menuitem', { name: 'projectRoots.copyName' }))
    expect(writeText).toHaveBeenCalledWith('photos')
  })

  it('offers the read-only toggle that matches the current mode', async () => {
    const user = userEvent.setup()
    renderPanel([readyRoot])
    await openRootMenu(user)
    // Writable root → the action offered is to make it read-only
    expect(screen.queryByRole('menuitem', { name: 'projectRoots.enableWrite' })).toBeNull()
    await user.click(screen.getByRole('menuitem', { name: 'projectRoots.makeReadOnly' }))
    expect(mocks.toggleReadOnly).toHaveBeenCalledWith('root-photos')
  })

  it('shows "enable write" for a read-only root', async () => {
    const user = userEvent.setup()
    renderPanel([{ ...readyRoot, readOnly: true }])
    await openRootMenu(user)
    expect(screen.getByRole('menuitem', { name: 'projectRoots.enableWrite' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'projectRoots.makeReadOnly' })).toBeNull()
  })

  it('reports a failed read-only toggle instead of failing silently', async () => {
    mocks.toggleReadOnly.mockRejectedValueOnce(new Error('db update failed: boom'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const user = userEvent.setup()
    renderPanel([readyRoot])
    await openRootMenu(user)
    await user.click(screen.getByRole('menuitem', { name: 'projectRoots.makeReadOnly' }))
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('projectRoots.toggleFailed'))
  })

  it('hides permission restoration when no project is active', async () => {
    const user = userEvent.setup()
    renderPanel([{ ...readyRoot, status: 'needs_user_activation' }], null)
    await openRootMenu(user)
    expect(screen.queryByRole('menuitem', { name: 'projectRoots.restorePermission' })).toBeNull()
  })

  it('offers permission restoration only for roots that need activation', async () => {
    const user = userEvent.setup()
    mocks.restoreRootPermission.mockResolvedValue(true)
    renderPanel([{ ...readyRoot, status: 'needs_user_activation' }], 'project-photos')
    await openRootMenu(user)
    await user.click(screen.getByRole('menuitem', { name: 'projectRoots.restorePermission' }))
    await waitFor(() => expect(mocks.restoreRootPermission).toHaveBeenCalled())
    expect(mocks.restoreRootPermission.mock.calls[0][0]).toMatchObject({
      projectId: 'project-photos',
      root: { id: 'root-photos', name: 'photos' },
      sidePanel: expect.any(Boolean),
    })
  })

  it('hides permission restoration for a healthy root', async () => {
    const user = userEvent.setup()
    renderPanel([readyRoot], 'project-photos')
    await openRootMenu(user)
    expect(screen.queryByRole('menuitem', { name: 'projectRoots.restorePermission' })).toBeNull()
  })

  it('confirms removal in the app dialog and warns about unsynced changes', async () => {
    const user = userEvent.setup()
    mocks.countRootPendingChanges.mockResolvedValue(2)
    renderPanel([readyRoot], 'project-photos')
    await openRootMenu(user)
    await user.click(screen.getByRole('menuitem', { name: 'projectRoots.removeRoot' }))
    // Never window.confirm: the removal goes through the shared app dialog
    await screen.findByRole('dialog', { name: 'projectRoots.removeRoot' })
    await waitFor(() =>
      expect(mocks.countRootPendingChanges).toHaveBeenCalledWith('project-photos', 'photos')
    )
    // The dialog spells out how many unsynced changes the removal discards
    await screen.findByText(/projectRoots\.confirmRemovePending/)
    // …and offers reviewing them first
    expect(screen.getByText('projectRoots.reviewPendingBeforeRemove')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'projectRoots.removeRoot' }))
    await waitFor(() => expect(mocks.removeRoot).toHaveBeenCalledWith('root-photos'))
  })

  it('does not remove the root until the unsynced-change count finishes', async () => {
    const user = userEvent.setup()
    let finishCount!: (count: number) => void
    mocks.countRootPendingChanges.mockImplementation(
      () => new Promise<number>((resolve) => (finishCount = resolve))
    )
    renderPanel([readyRoot], 'project-photos')
    await openRootMenu(user)
    await user.click(screen.getByRole('menuitem', { name: 'projectRoots.removeRoot' }))
    const confirm = screen.getByRole('button', { name: 'projectRoots.removeRoot' })
    expect(confirm).toBeDisabled()
    await waitFor(() => expect(mocks.countRootPendingChanges).toHaveBeenCalled())
    expect(mocks.removeRoot).not.toHaveBeenCalled()

    finishCount(2)
    await waitFor(() => expect(confirm).toBeEnabled())
    expect(screen.getByText(/projectRoots\.confirmRemovePending/)).toBeInTheDocument()
    await user.click(confirm)
    await waitFor(() => expect(mocks.removeRoot).toHaveBeenCalledWith('root-photos'))
  })

  it('keeps the root when the removal dialog is cancelled', async () => {
    const user = userEvent.setup()
    renderPanel([readyRoot], 'project-photos')
    await openRootMenu(user)
    await user.click(screen.getByRole('menuitem', { name: 'projectRoots.removeRoot' }))
    const dialog = await screen.findByRole('dialog', { name: 'projectRoots.removeRoot' })
    await user.click(screen.getByRole('button', { name: 'common.cancel' }))
    // Radix keeps the bubble mounted while it animates out — the closed state
    // is what says the dialog was dismissed (same assertion as FolderSelector).
    await waitFor(() => expect(dialog).toHaveAttribute('data-state', 'closed'))
    expect(mocks.removeRoot).not.toHaveBeenCalled()
  })

  it('references the root in chat by queueing a # reference only', async () => {
    const user = userEvent.setup()
    renderPanel([readyRoot])
    await openRootMenu(user)
    await user.click(screen.getByRole('menuitem', { name: 'projectRoots.referenceInChat' }))
    // Only the reference is queued — no prompt text is prefilled.
    const request = useComposerInsertStore.getState().request
    expect(request?.mentionPath).toBe('photos')
    expect(request?.mentionName).toBeUndefined()
  })

  it('reveals and opens a terminal for a reachable native-host root', async () => {
    mocks.pingState = 'available'
    const user = userEvent.setup()
    renderPanel([nativeHostRoot])
    await openRootMenu(user, 'docs')
    await user.click(screen.getByRole('menuitem', { name: 'projectRoots.revealInFileManager' }))
    await waitFor(() => expect(mocks.revealRoot).toHaveBeenCalledWith('scope-docs'))

    await openRootMenu(user, 'docs')
    await user.click(screen.getByRole('menuitem', { name: 'projectRoots.openInTerminal' }))
    await waitFor(() => expect(mocks.openTerminalAt).toHaveBeenCalledWith('scope-docs'))
  })

  it('reports a failed reveal instead of failing silently', async () => {
    mocks.pingState = 'available'
    mocks.revealRoot.mockRejectedValueOnce(new Error('reveal_path failed: boom'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const user = userEvent.setup()
    renderPanel([nativeHostRoot])
    await openRootMenu(user, 'docs')
    await user.click(screen.getByRole('menuitem', { name: 'projectRoots.revealInFileManager' }))
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('projectRoots.revealFailed'))
  })

  it('hides reveal/terminal for a browser-authorized root (no disk path)', async () => {
    mocks.pingState = 'available'
    const user = userEvent.setup()
    renderPanel([readyRoot])
    await openRootMenu(user)
    expect(screen.queryByRole('menuitem', { name: 'projectRoots.revealInFileManager' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'projectRoots.openInTerminal' })).toBeNull()
  })

  it('hides reveal/terminal while the native host is unreachable', async () => {
    mocks.pingState = 'unavailable'
    const user = userEvent.setup()
    renderPanel([nativeHostRoot])
    await openRootMenu(user, 'docs')
    expect(screen.queryByRole('menuitem', { name: 'projectRoots.revealInFileManager' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'projectRoots.openInTerminal' })).toBeNull()
  })

  it('references a tree node with the root-name prefix', async () => {
    mocks.listDirImpl = async (_rootId, path) =>
      path === ''
        ? [
            {
              name: 'README.md',
              kind: 'file',
              stat: { size: 10, mtime: 1, contentType: 'text', isFile: true },
            },
          ]
        : []
    const user = userEvent.setup()
    renderPanel([nativeHostRoot])

    await user.pointer({
      keys: '[MouseRight]',
      target: await screen.findByText('README.md'),
    })
    await user.click(screen.getByText('fileTree.referenceInChat'))

    expect(useComposerInsertStore.getState().request?.mentionPath).toBe('docs/README.md')
  })

  it('reveals a nested node with its path inside the scope', async () => {
    mocks.pingState = 'available'
    mocks.listDirImpl = async (_rootId, path) =>
      path === ''
        ? [{ name: 'src', kind: 'directory' }]
        : [
            {
              name: 'App.tsx',
              kind: 'file',
              stat: { size: 8, mtime: 1, contentType: 'text', isFile: true },
            },
          ]
    const user = userEvent.setup()
    renderPanel([nativeHostRoot])

    await user.click(await screen.findByText('src'))
    await user.pointer({
      keys: '[MouseRight]',
      target: await screen.findByText('App.tsx'),
    })
    await user.click(screen.getByText('fileTree.revealInFileManager'))

    await waitFor(() => expect(mocks.revealRoot).toHaveBeenCalledWith('scope-docs', 'src/App.tsx'))
  })

  it('offers "open in terminal" on a folder node only, never on a file', async () => {
    mocks.pingState = 'available'
    mocks.listDirImpl = async () => [
      { name: 'src', kind: 'directory' },
      {
        name: 'README.md',
        kind: 'file',
        stat: { size: 10, mtime: 1, contentType: 'text', isFile: true },
      },
    ]
    const user = userEvent.setup()
    renderPanel([nativeHostRoot])

    // A file has no "here" to open a shell in — no terminal item, but the
    // reveal action is still offered.
    await user.pointer({
      keys: '[MouseRight]',
      target: await screen.findByText('README.md'),
    })
    expect(screen.getByText('fileTree.revealInFileManager')).toBeInTheDocument()
    expect(screen.queryByText('fileTree.openInTerminal')).toBeNull()

    await user.pointer({ keys: '[MouseRight]', target: screen.getByText('src') })
    await user.click(screen.getByText('fileTree.openInTerminal'))
    await waitFor(() => expect(mocks.openTerminalAt).toHaveBeenCalledWith('scope-docs', 'src'))
  })

  it('offers no node-level OS actions for a browser-authorized root', async () => {
    mocks.pingState = 'available'
    mocks.opfsCachedPaths = ['photos/report.md']
    const user = userEvent.setup()
    renderPanel([readyRoot])

    await user.pointer({
      keys: '[MouseRight]',
      target: await screen.findByText('report.md'),
    })

    expect(screen.getByText('fileTree.referenceInChat')).toBeInTheDocument()
    expect(screen.queryByText('fileTree.revealInFileManager')).toBeNull()
    expect(screen.queryByText('fileTree.openInTerminal')).toBeNull()
  })
})
