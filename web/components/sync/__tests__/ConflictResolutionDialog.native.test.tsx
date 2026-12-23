import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ConflictDetail } from '@/opfs/types/opfs-types'

const mocks = vi.hoisted(() => ({
  readFile: vi.fn(),
  getWorkspace: vi.fn(),
  activeReadFile: vi.fn(),
}))
const t = (key: string) => key
vi.mock('@/i18n', () => ({ useT: () => t }))
vi.mock('@/store/conversation-context.store', () => ({
  getActiveConversation: async () => ({
    conversationId: 'another-workspace',
    conversation: { getNativeDirectoryHandle: async () => null, readFile: mocks.activeReadFile },
  }),
}))
vi.mock('@/opfs', () => ({
  getWorkspaceManager: async () => ({ getWorkspace: mocks.getWorkspace }),
  readFileFromOPFS: async (_workspaceId: string, path: string) => `opfs:${path}`,
  isImageFile: () => false,
}))
import { ConflictResolutionDialog } from '../ConflictResolutionDialog'

const conflict = (path = 'repo/main.ts'): ConflictDetail => ({
  path,
  opfsVersion: { workspaceId: 'pinned-workspace', mtime: 1 },
  nativeVersion: { exists: true, mtime: 2 },
})
beforeEach(() => {
  vi.resetAllMocks()
  mocks.readFile.mockResolvedValue({ source: 'native', content: 'disk-v1' })
  mocks.getWorkspace.mockResolvedValue({
    readFile: mocks.readFile,
    getNativeDirectoryHandle: async () => null,
  })
})
afterEach(cleanup)

it('shows both versions using the conflict workspace runtime with no browser handle', async () => {
  render(<ConflictResolutionDialog conflict={conflict()} onResolve={vi.fn()} onCancel={vi.fn()} />)
  await screen.findByText('opfs:repo/main.ts')
  expect(screen.getByText('disk-v1')).toBeInTheDocument()
  expect(mocks.getWorkspace).toHaveBeenCalledWith('pinned-workspace')
  expect(mocks.readFile).toHaveBeenCalledWith('repo/main.ts', undefined, {
    policy: 'prefer_native',
  })
  expect(mocks.activeReadFile).not.toHaveBeenCalled()
  expect(screen.queryByText('settings.syncPanel.conflictResolution.nativeNotConnected')).toBeNull()
})

it('does not fall back to another workspace when the pinned runtime is unavailable', async () => {
  mocks.getWorkspace.mockResolvedValue(null)
  render(<ConflictResolutionDialog conflict={conflict()} onResolve={vi.fn()} onCancel={vi.fn()} />)
  await screen.findByText('opfs:repo/main.ts')
  expect(
    screen.getByText('settings.syncPanel.conflictResolution.nativeNotConnected')
  ).toBeInTheDocument()
  expect(mocks.activeReadFile).not.toHaveBeenCalled()
  expect(mocks.readFile).not.toHaveBeenCalled()
})

it('rejects OPFS fallback content as the native baseline', async () => {
  mocks.readFile.mockResolvedValue({ source: 'opfs', content: 'not-the-disk' })
  render(<ConflictResolutionDialog conflict={conflict()} onResolve={vi.fn()} onCancel={vi.fn()} />)
  await screen.findByText('opfs:repo/main.ts')
  expect(screen.queryByText('not-the-disk')).toBeNull()
  expect(
    screen.getByText('settings.syncPanel.conflictResolution.nativeNotConnected')
  ).toBeInTheDocument()
})

it('ignores an old preview completion after changing files', async () => {
  let release!: (result: { source: string; content: string }) => void
  mocks.readFile.mockReturnValueOnce(
    new Promise((resolve) => {
      release = resolve
    })
  )
  const view = render(
    <ConflictResolutionDialog
      conflict={conflict('first.ts')}
      onResolve={vi.fn()}
      onCancel={vi.fn()}
    />
  )
  await waitFor(() =>
    expect(mocks.readFile).toHaveBeenCalledWith('first.ts', undefined, { policy: 'prefer_native' })
  )
  view.rerender(
    <ConflictResolutionDialog
      conflict={conflict('second.ts')}
      onResolve={vi.fn()}
      onCancel={vi.fn()}
    />
  )
  await screen.findByText('opfs:second.ts')
  await act(async () => {
    release({ source: 'native', content: 'stale-first-disk' })
  })
  expect(screen.queryByText('opfs:first.ts')).toBeNull()
  expect(screen.queryByText('stale-first-disk')).toBeNull()
  expect(screen.getByText('disk-v1')).toBeInTheDocument()
})
