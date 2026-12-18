import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const mocks = vi.hoisted(() => ({
  sidePanel: true,
  requestPermission: vi.fn(),
  bind: vi.fn(),
  loadRoots: vi.fn(),
  agentState: vi.fn(),
  error: vi.fn(),
  adopt: vi.fn(),
  removeRoot: vi.fn(),
  refreshPendingChanges: vi.fn(),
  getPendingChanges: vi.fn(),
  showPreviewPanel: vi.fn(),
}))

vi.mock('@/agent/workspace-assistant-context', () => ({ isSidePanelMode: () => mocks.sidePanel }))
vi.mock('@/storage/runtime-capability', () => ({ getRuntimeCapability: () => ({ canPickDirectory: true }) }))
vi.mock('@/hooks/useNativeHostPing', () => ({ useNativeHostPing: () => 'unavailable' }))
vi.mock('@/i18n', () => ({ useT: () => (key: string) => key }))
vi.mock('@/native-fs', () => ({ bindRuntimeDirectoryHandle: mocks.bind }))
vi.mock('@/store/agent.store', () => ({ useAgentStore: { setState: mocks.agentState } }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: mocks.error } }))
vi.mock('@/store/workspace.store', () => ({
  useWorkspaceStore: {
    getState: () => ({
      refreshPendingChanges: mocks.refreshPendingChanges,
      getPendingChanges: mocks.getPendingChanges,
      showPreviewPanel: mocks.showPreviewPanel,
    }),
  },
}))
vi.mock('@/store/folder-access.store', () => ({
  useFolderAccessStore: () => ({
    roots: [{
      id: 'root-photos', name: 'photos', status: 'needs_user_activation', backend: 'fsaccess',
      persistedHandle: { requestPermission: mocks.requestPermission },
    }],
    activeProjectId: 'project-photos', loadRoots: mocks.loadRoots,
    addRoot: vi.fn(), adoptPickedRoot: mocks.adopt, addNativeHostRoot: vi.fn(),
    removeRoot: mocks.removeRoot, toggleReadOnly: vi.fn(),
  }),
}))

import { FolderSelector } from '../FolderSelector'

describe('FolderSelector permission restoration', () => {
  let channel: { onmessage: ((event: MessageEvent) => void) | null }
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.sidePanel = true
    mocks.loadRoots.mockResolvedValue(undefined)
    vi.spyOn(window, 'open').mockReturnValue(null)
    vi.stubGlobal('BroadcastChannel', class {
      onmessage = null
      close() {}
      constructor() { channel = this }
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function restore() {
    render(<FolderSelector />)
    const user = userEvent.setup()
    // Open the roots popover, then the per-root actions menu (PR #46 redesign
    // replaced the old chip dropdown with a DropdownMenu per root row), then
    // trigger "restore permission" for the needs-activation root.
    await user.click(screen.getByRole('button', { name: 'projectRoots.title' }))
    await user.click(screen.getByRole('button', { name: 'projectRoots.menuLabel: photos' }))
    const items = screen.getAllByText('projectRoots.restorePermission')
    // The row subtitle also reads "restore permission" — the action is the
    // dropdown item (last match inside the menu).
    await user.click(items[items.length - 1])
  }

  it('requests restoration in a full tab instead of prompting from the side panel', async () => {
    await restore()
    expect(window.open).toHaveBeenCalledWith(
      expect.stringContaining('/folder-pick?projectId=project-photos'), '_blank', 'noopener',
    )
    expect(mocks.requestPermission).not.toHaveBeenCalled()
    expect(mocks.bind).not.toHaveBeenCalled()
  })

  it('routes only the matching project handoff to adoption', () => {
    render(<FolderSelector />)
    const message = { type: 'folder-picked', name: 'photos', pickId: 'pick-photos', projectId: 'project-other' }
    channel.onmessage?.({ data: message } as MessageEvent)
    expect(mocks.adopt).not.toHaveBeenCalled()
    channel.onmessage?.({ data: { ...message, projectId: 'project-photos' } } as MessageEvent)
    expect(mocks.adopt).toHaveBeenCalledWith('photos', 'pick-photos', 'project-photos')
  })

  it('does not bind a directory when top-level permission is denied', async () => {
    mocks.sidePanel = false
    mocks.requestPermission.mockResolvedValue('denied')
    await restore()
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('projectRoots.permissionDenied'))
    expect(mocks.bind).not.toHaveBeenCalled()
    expect(mocks.agentState).not.toHaveBeenCalled()
  })

  it('binds a directory when top-level permission is explicitly granted', async () => {
    mocks.sidePanel = false
    mocks.requestPermission.mockResolvedValue('granted')
    await restore()
    await waitFor(() => expect(mocks.bind).toHaveBeenCalledWith(
      'project-photos', 'photos', expect.objectContaining({ requestPermission: mocks.requestPermission }),
    ))
    expect(window.open).not.toHaveBeenCalled()
  })
})

describe('FolderSelector removal confirmation', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.sidePanel = true
    mocks.loadRoots.mockResolvedValue(undefined)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  async function openRemoveConfirm() {
    render(<FolderSelector />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'projectRoots.title' }))
    await user.click(screen.getByRole('button', { name: 'projectRoots.menuLabel: photos' }))
    await user.click(screen.getByRole('menuitem', { name: 'projectRoots.removeRoot' }))
    return user
  }

  // The folder popover also renders role="dialog" (and stays mounted while its
  // exit animation runs), so target the confirm bubble by its accessible name.
  const confirmBubble = () => screen.getByRole('dialog', { name: 'projectRoots.removeRoot' })

  it('confirms removal in an app dialog instead of window.confirm', async () => {
    const nativeConfirm = vi.spyOn(window, 'confirm')
    const user = await openRemoveConfirm()

    expect(confirmBubble()).toHaveAttribute('data-state', 'open')
    expect(screen.getByText('projectRoots.confirmRemove')).toBeInTheDocument()
    expect(nativeConfirm).not.toHaveBeenCalled()
    expect(mocks.removeRoot).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'projectRoots.removeRoot' }))
    await waitFor(() => expect(mocks.removeRoot).toHaveBeenCalledWith('root-photos'))
  })

  it('spells out how many unsynced changes removal would discard, and offers to review them first', async () => {
    mocks.refreshPendingChanges.mockResolvedValue(undefined)
    mocks.getPendingChanges.mockReturnValue({
      changes: [
        { type: 'modify', path: 'photos/a.txt' },
        { type: 'add', path: 'photos/sub/b.txt' },
        { type: 'modify', path: 'other/c.txt' },
      ],
    })

    await openRemoveConfirm()

    await waitFor(() =>
      expect(confirmBubble().textContent).toContain('projectRoots.confirmRemovePending')
    )
    const review = screen.getByRole('button', { name: 'projectRoots.reviewPendingBeforeRemove' })
    await userEvent.setup().click(review)

    expect(mocks.showPreviewPanel).toHaveBeenCalled()
    expect(mocks.removeRoot).not.toHaveBeenCalled()
  })

  it('keeps the folder when the dialog is cancelled', async () => {
    const user = await openRemoveConfirm()
    await user.click(screen.getByRole('button', { name: 'common.cancel' }))
    await waitFor(() => expect(confirmBubble()).toHaveAttribute('data-state', 'closed'))
    expect(mocks.removeRoot).not.toHaveBeenCalled()
  })
})
