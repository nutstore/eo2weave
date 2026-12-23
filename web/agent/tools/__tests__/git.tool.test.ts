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
const cloneRepoMock = vi.fn()
const diffRepoMock = vi.fn()
const checkoutRepoMock = vi.fn()
const addRepoMock = vi.fn()
const findByProjectMock = vi.fn()
const runtimeRoots = vi.hoisted(() => new Map<string, Set<string>>())

class DirtyWorktreeErrorMock extends Error {
  readonly code = 'dirty_worktree'

  constructor(readonly paths: string[]) {
    super(`Cannot merge: uncommitted changes would be overwritten in ${paths.join(', ')}.`)
    this.name = 'DirtyWorktreeError'
  }
}

class GitignoredFileErrorMock extends Error {
  readonly code = 'gitignored_path'

  constructor(readonly path: string) {
    super(`"${path}" is excluded by .gitignore — the agent is not allowed to read its contents.`)
    this.name = 'GitignoredFileError'
  }
}

vi.mock('@/opfs/git', () => ({
  abortMergeRepo: abortMergeRepoMock,
  addRepo: addRepoMock,
  authorizationFromToken: vi.fn(() => undefined),
  branchRepo: branchRepoMock,
  checkoutRepo: checkoutRepoMock,
  cloneRepo: cloneRepoMock,
  commitRepo: commitRepoMock,
  diffRepo: diffRepoMock,
  DirtyWorktreeError: DirtyWorktreeErrorMock,
  GitignoredFileError: GitignoredFileErrorMock,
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

vi.mock('@/native-fs', () => ({
  getRuntimeHandlesForProject: (projectId: string) =>
    new Map([...(runtimeRoots.get(projectId) ?? [])].map((name) => [name, {}])),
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
    diffRepoMock.mockReset()
    checkoutRepoMock.mockReset()
    addRepoMock.mockReset()
    findByProjectMock.mockResolvedValue([{ name: 'mounted-folder' }])
    runtimeRoots.clear()
    statusRepoMock.mockResolvedValue({ dir: 'repo', branch: 'main', clean: true, files: [] })
    branchRepoMock.mockResolvedValue({ dir: 'repo', created: 'feature' })
    initRepoMock.mockResolvedValue({ dir: 'repo', branch: 'main' })
  })

  it('rejects a folder that is mounted from local disk', async () => {
    const parsed = JSON.parse(
      await gitExecutor({ command: 'status', dir: 'mounted-folder' }, context)
    )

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

  it('refuses when the project is unknown rather than assuming the folder is browser-only', async () => {
    const parsed = JSON.parse(
      await gitExecutor({ command: 'init', dir: 'docs' }, { ...context, projectId: undefined })
    )

    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('ROOT_LOOKUP_FAILED')
    expect(findByProjectMock).not.toHaveBeenCalled()
    expect(initRepoMock).not.toHaveBeenCalled()
  })

  it('sees a mount whose project_roots row is missing, through the live handle', async () => {
    findByProjectMock.mockResolvedValue([])
    runtimeRoots.set('proj-1', new Set(['docs']))

    const parsed = JSON.parse(await gitExecutor({ command: 'init', dir: 'docs' }, context))

    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('MOUNTED_ROOT')
    expect(parsed.error.message).toContain('docs')
    expect(initRepoMock).not.toHaveBeenCalled()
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

  it('tells the agent to delete the folder and clone again when a clone fails', async () => {
    cloneRepoMock.mockRejectedValue(new Errors.HttpError(401, 'Unauthorized', ''))

    const parsed = JSON.parse(
      await gitExecutor(
        { command: 'clone', dir: 'repo', url: 'https://proxy.example/r.git' },
        context
      )
    )

    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('HTTP_ERROR')
    expect(parsed.error.hint).toContain('Check the token')
    // The retry belongs to the agent: delete the half-written folder, clone again.
    expect(parsed.error.hint).toContain('delete(path: "repo", recursive: true)')
    expect(parsed.error.hint).toContain('clone again')
  })

  it('passes checkout flags through and maps a conflict to CHECKOUT_CONFLICT', async () => {
    checkoutRepoMock.mockResolvedValue({ dir: 'repo', branch: 'feature', previous: 'main' })

    const ok = JSON.parse(
      await gitExecutor(
        { command: 'checkout', dir: 'repo', branch: 'feature', create: true },
        context
      )
    )
    expect(ok.ok).toBe(true)
    expect(checkoutRepoMock).toHaveBeenCalledWith(
      expect.objectContaining({ branch: 'feature', create: true, force: false })
    )

    checkoutRepoMock.mockRejectedValue(new Errors.CheckoutConflictError(['a.txt']))
    const conflict = JSON.parse(
      await gitExecutor({ command: 'checkout', dir: 'repo', branch: 'feature' }, context)
    )
    expect(conflict.error.code).toBe('CHECKOUT_CONFLICT')
    expect(conflict.error.details).toEqual({ files: ['a.txt'] })
    expect(conflict.error.hint).toContain('ask_user_question')

    checkoutRepoMock.mockRejectedValue(
      new Error(
        'Branch "nope" does not exist — pass create: true to create it at the current commit'
      )
    )
    const missing = JSON.parse(
      await gitExecutor({ command: 'checkout', dir: 'repo', branch: 'nope' }, context)
    )
    expect(missing.error.code).toBe('BRANCH_NOT_FOUND')

    const noBranch = JSON.parse(await gitExecutor({ command: 'checkout', dir: 'repo' }, context))
    expect(noBranch.error.code).toBe('INVALID_BRANCH')
  })

  it('passes the add path through and maps an ignored path to gitignored_path', async () => {
    addRepoMock.mockResolvedValue({ dir: 'repo', added: ['new.txt'], updated: [] })

    const ok = JSON.parse(
      await gitExecutor({ command: 'add', dir: 'repo', file: 'new.txt' }, context)
    )
    expect(ok.ok).toBe(true)
    expect(addRepoMock).toHaveBeenCalledWith(expect.objectContaining({ path: 'new.txt' }))

    // No file: stage everything that is not ignored.
    await gitExecutor({ command: 'add', dir: 'repo' }, context)
    expect(addRepoMock).toHaveBeenLastCalledWith(expect.objectContaining({ path: undefined }))

    addRepoMock.mockRejectedValue(new GitignoredFileErrorMock('secret.txt'))
    const ignored = JSON.parse(
      await gitExecutor({ command: 'add', dir: 'repo', file: 'secret.txt' }, context)
    )
    expect(ignored.error.code).toBe('gitignored_path')
  })

  it('passes `staged` through to diff and defaults it to false', async () => {
    diffRepoMock.mockResolvedValue({ dir: 'repo', from: 'HEAD', to: 'INDEX', files: [] })

    await gitExecutor({ command: 'diff', dir: 'repo', staged: true }, context)
    expect(diffRepoMock).toHaveBeenLastCalledWith(expect.objectContaining({ staged: true }))

    await gitExecutor({ command: 'diff', dir: 'repo' }, context)
    expect(diffRepoMock).toHaveBeenLastCalledWith(expect.objectContaining({ staged: false }))
  })

  it('maps a gitignored file in a diff to gitignored_path', async () => {
    diffRepoMock.mockRejectedValue(new GitignoredFileErrorMock('secret.txt'))

    const parsed = JSON.parse(
      await gitExecutor({ command: 'diff', dir: 'repo', file: 'secret.txt' }, context)
    )

    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('gitignored_path')
    expect(parsed.error.message).toContain('secret.txt')
    expect(parsed.error.hint).toContain('.gitignore')
  })

  it('maps a non-empty clone target to TARGET_NOT_EMPTY with delete-then-clone guidance', async () => {
    cloneRepoMock.mockRejectedValue(
      new Error('Target directory "repo" already exists and is not empty')
    )

    const parsed = JSON.parse(
      await gitExecutor(
        { command: 'clone', dir: 'repo', url: 'https://proxy.example/r.git' },
        context
      )
    )

    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('TARGET_NOT_EMPTY')
    expect(parsed.error.hint).toContain('delete(path: "repo", recursive: true)')
  })

  it('passes the `branch` argument when creating a branch', async () => {
    const parsed = JSON.parse(
      await gitExecutor({ command: 'branch', dir: 'repo', branch: 'feature' }, context)
    )

    expect(parsed.ok).toBe(true)
    expect(branchRepoMock).toHaveBeenCalledWith(expect.objectContaining({ name: 'feature' }))
  })

  it('refuses a merge over uncommitted edits as DIRTY_WORKTREE with the paths', async () => {
    mergeRepoMock.mockRejectedValue(new DirtyWorktreeErrorMock(['a.txt', 'notes.txt']))

    const parsed = JSON.parse(
      await gitExecutor({ command: 'merge', dir: 'repo', branch: 'feature' }, context)
    )

    expect(parsed.ok).toBe(false)
    expect(parsed.error.code).toBe('DIRTY_WORKTREE')
    expect(parsed.error.message).toContain('a.txt, notes.txt')
    expect(parsed.error.details.files).toEqual(['a.txt', 'notes.txt'])
    expect(parsed.error.hint).toContain('Commit them first')
  })

  it('reports a conflicting merge as MERGE_CONFLICT, not as success', async () => {
    mergeRepoMock.mockRejectedValue(new Errors.MergeConflictError(['a.txt'], ['a.txt'], [], []))

    const parsed = JSON.parse(
      await gitExecutor({ command: 'merge', dir: 'repo', branch: 'feature' }, context)
    )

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
