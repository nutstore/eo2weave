import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '../tool-types'

const statusRepoMock = vi.fn()
const branchRepoMock = vi.fn()
const initRepoMock = vi.fn()
const pullRepoMock = vi.fn()
const pushRepoMock = vi.fn()
const findByProjectMock = vi.fn()

vi.mock('@/opfs/git', () => ({
  authorizationFromToken: vi.fn(() => undefined),
  branchRepo: branchRepoMock,
  cloneRepo: vi.fn(),
  commitRepo: vi.fn(),
  diffRepo: vi.fn(),
  initRepo: initRepoMock,
  logRepo: vi.fn(),
  mergeRepo: vi.fn(),
  pullRepo: pullRepoMock,
  pushRepo: pushRepoMock,
  statusRepo: statusRepoMock,
  undoRepo: vi.fn(),
}))

vi.mock('@/opfs', () => ({
  getWorkspaceManager: async () => ({
    getWorkspace: async () => ({ getFilesDir: async () => ({}), getAssetsDir: async () => ({}) }),
  }),
}))

vi.mock('@/sqlite/repositories/project-root.repository', () => ({
  getProjectRootRepository: () => ({ findByProject: findByProjectMock }),
}))

const { gitExecutor } = await import('../git.tool')

const context: ToolContext = {
  directoryHandle: null,
  workspaceId: 'ws-1',
  projectId: 'proj-1',
}

describe('git tool', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    pullRepoMock.mockReset()
    pushRepoMock.mockReset()
    findByProjectMock.mockResolvedValue([{ name: 'mounted-folder' }])
    statusRepoMock.mockResolvedValue({ dir: 'repo', branch: 'main', clean: true, files: [] })
    branchRepoMock.mockResolvedValue({ dir: 'repo', created: 'feature' })
    initRepoMock.mockResolvedValue({ dir: 'repo', branch: 'main' })
  })

  it('rejects a folder that is mounted from local disk', async () => {
    const parsed = JSON.parse(await gitExecutor({ command: 'status', dir: 'mounted-folder' }, context))

    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('MOUNTED_ROOT')
    expect(parsed.error.message).toContain('mounted-folder')
    expect(parsed.error.details).toEqual({ dir: 'mounted-folder' })
    expect(statusRepoMock).not.toHaveBeenCalled()
  })

  it('still runs on a browser-only folder next to a mounted one', async () => {
    const parsed = JSON.parse(await gitExecutor({ command: 'status', dir: 'repo' }, context))

    expect(parsed.ok).toBe(true)
    expect(statusRepoMock).toHaveBeenCalledOnce()
  })

  it('never lets a path reach inside a mounted folder', async () => {
    const parsed = JSON.parse(
      await gitExecutor({ command: 'status', dir: 'mounted-folder/wordpress' }, context)
    )

    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('INVALID_DIR')
    expect(statusRepoMock).not.toHaveBeenCalled()
  })

  it('maps a missing remote on pull to NO_REMOTE with a hint', async () => {
    pullRepoMock.mockRejectedValue(
      new Error('No remote configured for this repository — only `clone` records one.')
    )

    const parsed = JSON.parse(await gitExecutor({ command: 'pull', dir: 'repo' }, context))

    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('NO_REMOTE')
    expect(parsed.error.hint).toContain('clone')
  })

  it('passes the `branch` argument when creating a branch', async () => {
    const parsed = JSON.parse(
      await gitExecutor({ command: 'branch', dir: 'repo', branch: 'feature' }, context)
    )

    expect(parsed.ok).toBe(true)
    expect(branchRepoMock).toHaveBeenCalledWith(expect.objectContaining({ name: 'feature' }))
  })

  it('lists branches when no branch name is given', async () => {
    await gitExecutor({ command: 'branch', dir: 'repo' }, context)

    expect(branchRepoMock).toHaveBeenCalledWith(expect.objectContaining({ name: undefined }))
  })
})
