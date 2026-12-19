import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Errors } from 'isomorphic-git'
import type { ToolContext } from '../tool-types'

const statusRepoMock = vi.fn()
const branchRepoMock = vi.fn()
const initRepoMock = vi.fn()
const pullRepoMock = vi.fn()
const pushRepoMock = vi.fn()
const mergeRepoMock = vi.fn()
const abortMergeRepoMock = vi.fn()
const commitRepoMock = vi.fn()
const findByProjectMock = vi.fn()

vi.mock('@/opfs/git', () => ({
  abortMergeRepo: abortMergeRepoMock,
  authorizationFromToken: vi.fn(() => undefined),
  branchRepo: branchRepoMock,
  cloneRepo: vi.fn(),
  commitRepo: commitRepoMock,
  diffRepo: vi.fn(),
  initRepo: initRepoMock,
  logRepo: vi.fn(),
  mergeRepo: mergeRepoMock,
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
    mergeRepoMock.mockReset()
    abortMergeRepoMock.mockReset()
    commitRepoMock.mockReset()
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

  it('reports a conflicting merge as MERGE_CONFLICT, not as success', async () => {
    mergeRepoMock.mockRejectedValue(new Errors.MergeConflictError(['a.txt'], ['a.txt'], [], []))

    const parsed = JSON.parse(await gitExecutor({ command: 'merge', dir: 'repo', branch: 'feature' }, context))

    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('MERGE_CONFLICT')
    // The agent is the one who resolves this, so it must be told which files.
    expect(parsed.error.message).toContain('a.txt')
    expect(parsed.error.details.files).toEqual(['a.txt'])
    expect(parsed.error.details.bothModified).toEqual(['a.txt'])
    expect(parsed.error.details.conflictMarkersWritten).toBe(false)
    // Default merge aborted: the hint says how to get the markers instead.
    expect(parsed.error.hint).toContain('abort_on_conflict: false')
  })

  it('tells the agent to edit the markers when the merge left them in the tree', async () => {
    mergeRepoMock.mockRejectedValue(new Errors.MergeConflictError(['a.txt'], ['a.txt'], [], []))

    const parsed = JSON.parse(
      await gitExecutor(
        { command: 'merge', dir: 'repo', branch: 'feature', abort_on_conflict: false },
        context
      )
    )

    expect(parsed.error.code).toBe('MERGE_CONFLICT')
    expect(parsed.error.details.conflictMarkersWritten).toBe(true)
    expect(parsed.error.hint).toContain('<<<<<<<')
    expect(parsed.error.hint).toContain('a.txt')
    // The escape hatch exists and the hint names it.
    expect(parsed.error.hint).toContain('abort: true')
  })

  it('reports an unresolved merge on commit as UNMERGED_PATHS with the files', async () => {
    commitRepoMock.mockRejectedValue(new Errors.UnmergedPathsError(['a.txt']))

    const parsed = JSON.parse(
      await gitExecutor({ command: 'commit', dir: 'repo', message: 'merge feature' }, context)
    )

    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('UNMERGED_PATHS')
    expect(parsed.error.message).toContain('a.txt')
    expect(parsed.error.details.files).toEqual(['a.txt'])
    expect(parsed.error.hint).toContain('commit again')
  })

  it('hands merge with abort: true to abortMergeRepo, without needing a branch', async () => {
    abortMergeRepoMock.mockResolvedValue({ dir: 'repo', aborted: true, restored: ['a.txt'] })

    const parsed = JSON.parse(
      await gitExecutor({ command: 'merge', dir: 'repo', abort: true }, context)
    )

    expect(parsed.ok).toBe(true)
    expect(parsed.data).toEqual({ dir: 'repo', aborted: true, restored: ['a.txt'] })
    expect(abortMergeRepoMock).toHaveBeenCalledWith(expect.objectContaining({ dir: 'repo' }))
    expect(mergeRepoMock).not.toHaveBeenCalled()
  })

  it('still requires a branch when merge is not an abort', async () => {
    const parsed = JSON.parse(await gitExecutor({ command: 'merge', dir: 'repo' }, context))

    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('INVALID_BRANCH')
    expect(abortMergeRepoMock).not.toHaveBeenCalled()
  })

  it('maps a non-fast-forward push rejection to NOT_FAST_FORWARD', async () => {
    // A non-fast-forward push throws PushRejectedError, not FastForwardError.
    pushRepoMock.mockRejectedValue(new Errors.PushRejectedError('not-fast-forward'))

    const parsed = JSON.parse(await gitExecutor({ command: 'push', dir: 'repo' }, context))

    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('NOT_FAST_FORWARD')
    expect(parsed.error.message).toContain('remote branch has commits you do not have')
    expect(parsed.error.hint).toContain('Pull first')
    expect(parsed.error.details.reason).toBe('not-fast-forward')
  })

  it('does not tell the agent to pull again when an ff_only pull is refused', async () => {
    pullRepoMock.mockRejectedValue(new Errors.FastForwardError())

    const parsed = JSON.parse(
      await gitExecutor({ command: 'pull', dir: 'repo', ff_only: true }, context)
    )

    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('NOT_FAST_FORWARD')
    expect(parsed.error.hint).toContain('ff_only')
    expect(parsed.error.hint).not.toContain('Pull first')
  })

  it('refuses to guess when the mounted-root lookup fails', async () => {
    findByProjectMock.mockRejectedValue(new Error('db down'))

    const parsed = JSON.parse(await gitExecutor({ command: 'status', dir: 'repo' }, context))

    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('ROOT_LOOKUP_FAILED')
    expect(parsed.error.details.dir).toBe('repo')
  })

  it('lists branches when no branch name is given', async () => {
    await gitExecutor({ command: 'branch', dir: 'repo' }, context)

    expect(branchRepoMock).toHaveBeenCalledWith(expect.objectContaining({ name: undefined }))
  })
})
