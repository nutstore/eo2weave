import { describe, it, expect, vi, beforeEach } from 'vitest'

const useOPFSStoreMock = vi.hoisted(() => ({ getState: vi.fn() }))
const useWorkspaceStoreMock = vi.hoisted(() => ({ getState: vi.fn() }))
const getWorkspaceManagerMock = vi.hoisted(() => vi.fn())
const resolveNativeDirectoryHandleMock = vi.hoisted(() => vi.fn())

vi.mock('@/store/opfs.store', () => ({ useOPFSStore: useOPFSStoreMock }))
vi.mock('@/store/workspace.store', () => ({ useWorkspaceStore: useWorkspaceStoreMock }))
vi.mock('@/opfs', () => ({ getWorkspaceManager: getWorkspaceManagerMock }))
vi.mock('@/agent/tools/tool-utils', () => ({
  resolveNativeDirectoryHandle: resolveNativeDirectoryHandleMock,
}))

import { WorkspaceBackend } from '@/agent/tools/backends/workspace-backend'
import { GITIGNORED_PATH_ERROR_CODE, GitignoredPathError } from '@/agent/tools/gitignore-gate'

function createBackendWithWorkspace(workspace: unknown): WorkspaceBackend {
  const backend = new WorkspaceBackend('ws-test', null, 'project-test')
  ;(
    backend as unknown as { getWorkspaceForBackend: () => Promise<unknown> }
  ).getWorkspaceForBackend = async () => ({ workspace, workspaceId: 'ws-test' })
  return backend
}

describe('WorkspaceBackend.readFile — .gitignore gate', () => {
  const readFileMock = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    useWorkspaceStoreMock.getState.mockReturnValue({ activeWorkspaceId: 'ws-test' })
    resolveNativeDirectoryHandleMock.mockResolvedValue(null)
    useOPFSStoreMock.getState.mockReturnValue({ readFile: readFileMock })
  })

  it('refuses to read a gitignored file and never touches the store', async () => {
    const workspace = {
      resolvePath: vi.fn(async () => ({
        rootName: 'my-root',
        rootId: 'project-test:my-root',
        backend: 'fsaccess' as const,
        relativePath: 'pkg/debug.log',
        readOnly: false,
      })),
      isGitIgnoredPath: vi.fn(async () => true),
    }
    getWorkspaceManagerMock.mockResolvedValue({ getWorkspace: vi.fn(async () => workspace) })

    const backend = createBackendWithWorkspace(workspace)

    await expect(backend.readFile('my-root/pkg/debug.log')).rejects.toBeInstanceOf(
      GitignoredPathError
    )
    await expect(backend.readFile('my-root/pkg/debug.log')).rejects.toMatchObject({
      code: GITIGNORED_PATH_ERROR_CODE,
    })
    expect(readFileMock).not.toHaveBeenCalled()
  })

  it('reads the file when it is not ignored', async () => {
    const workspace = {
      resolvePath: vi.fn(async () => ({
        rootName: 'my-root',
        rootId: 'project-test:my-root',
        backend: 'fsaccess' as const,
        relativePath: 'src/app.ts',
        readOnly: false,
      })),
      isGitIgnoredPath: vi.fn(async () => false),
    }
    getWorkspaceManagerMock.mockResolvedValue({ getWorkspace: vi.fn(async () => workspace) })
    readFileMock.mockResolvedValue({
      content: 'export {}',
      metadata: { size: 9, contentType: 'text', mtime: 1 },
      source: 'opfs',
    })

    const backend = createBackendWithWorkspace(workspace)
    const result = await backend.readFile('my-root/src/app.ts')

    expect(result.content).toBe('export {}')
    expect(readFileMock).toHaveBeenCalledTimes(1)
  })
})
