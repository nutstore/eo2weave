/**
 * Contract tests for the node-level context menu actions added on top of
 * "Copy Path": reference in chat, show in file manager, open in terminal.
 *
 * Contract under test: the tree only *renders* these items when the caller
 * passes the matching handler (the caller owns the native-host / ping gate),
 * "open in terminal" is directory-only, and the tree hands the node's
 * root-relative path plus the node itself to the handler so the caller can
 * prefix the path for the chat reference.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FileTreePanel } from '../FileTreePanel'

const mockOpfsState = {
  pendingChanges: [] as Array<{ type: 'create' | 'modify' | 'delete'; path: string }>,
  approvedNotSyncedPaths: new Set<string>(),
  cachedPaths: [] as string[],
}

const mockWorkspaceState = {
  activeWorkspaceId: 'ws-test' as string | null,
}

vi.mock('@/store/opfs.store', () => ({
  useOPFSStore: (selector: (state: typeof mockOpfsState) => unknown) => selector(mockOpfsState),
}))

vi.mock('@/store/workspace.store', () => ({
  useWorkspaceStore: (selector: (state: typeof mockWorkspaceState) => unknown) =>
    selector(mockWorkspaceState),
}))

// Render translation keys so assertions can name them directly.
vi.mock('@/i18n', () => ({ useT: () => (key: string) => key }))

type MenuHandlers = {
  onReferenceInChat?: ReturnType<typeof vi.fn>
  onRevealInFileManager?: ReturnType<typeof vi.fn>
  onOpenInTerminal?: ReturnType<typeof vi.fn>
}

/** Render the OPFS tree with a folder + a nested file, then expand it. */
async function mountTree(handlers: MenuHandlers = {}) {
  mockOpfsState.cachedPaths = ['notes/todo.md']
  const user = userEvent.setup()
  render(
    <FileTreePanel
      directoryHandle={null}
      onFileSelect={vi.fn()}
      onReferenceInChat={handlers.onReferenceInChat}
      onRevealInFileManager={handlers.onRevealInFileManager}
      onOpenInTerminal={handlers.onOpenInTerminal}
    />
  )
  await user.click(await screen.findByText('notes'))
  await screen.findByText('todo.md')
  return user
}

async function openMenu(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.pointer({ keys: '[MouseRight]', target: screen.getByText(name) })
}

describe('FileTreePanel — node context menu actions', () => {
  beforeEach(() => {
    mockOpfsState.cachedPaths = []
    mockOpfsState.pendingChanges = []
    mockOpfsState.approvedNotSyncedPaths = new Set()
    mockWorkspaceState.activeWorkspaceId = 'ws-test'
  })

  it('omits the new actions when the caller passes no handlers', async () => {
    const user = await mountTree()

    await openMenu(user, 'todo.md')

    expect(screen.getByText('fileTree.copyPath')).toBeInTheDocument()
    expect(screen.queryByText('fileTree.referenceInChat')).not.toBeInTheDocument()
    expect(screen.queryByText('fileTree.revealInFileManager')).not.toBeInTheDocument()
    expect(screen.queryByText('fileTree.openInTerminal')).not.toBeInTheDocument()
  })

  it('references a nested file with its root-relative path', async () => {
    const onReferenceInChat = vi.fn()
    const user = await mountTree({ onReferenceInChat })

    await openMenu(user, 'todo.md')
    await user.click(screen.getByText('fileTree.referenceInChat'))

    expect(onReferenceInChat).toHaveBeenCalledWith(
      'notes/todo.md',
      expect.objectContaining({ kind: 'file', name: 'todo.md' })
    )
  })

  it('hands a directory node to reveal and terminal with kind directory', async () => {
    const onRevealInFileManager = vi.fn()
    const onOpenInTerminal = vi.fn()
    const user = await mountTree({ onRevealInFileManager, onOpenInTerminal })

    await openMenu(user, 'notes')
    await user.click(screen.getByText('fileTree.revealInFileManager'))
    expect(onRevealInFileManager).toHaveBeenCalledWith(
      'notes',
      expect.objectContaining({ kind: 'directory', name: 'notes' })
    )

    await openMenu(user, 'notes')
    await user.click(screen.getByText('fileTree.openInTerminal'))
    expect(onOpenInTerminal).toHaveBeenCalledWith(
      'notes',
      expect.objectContaining({ kind: 'directory', name: 'notes' })
    )
  })

  it('never offers "open in terminal" for a file node', async () => {
    const onRevealInFileManager = vi.fn()
    const onOpenInTerminal = vi.fn()
    const user = await mountTree({ onRevealInFileManager, onOpenInTerminal })

    await openMenu(user, 'todo.md')

    // A file still gets "show in file manager", but no terminal item: there is
    // no directory to open a shell in.
    expect(screen.getByText('fileTree.revealInFileManager')).toBeInTheDocument()
    expect(screen.queryByText('fileTree.openInTerminal')).not.toBeInTheDocument()
    expect(onOpenInTerminal).not.toHaveBeenCalled()
  })
})
