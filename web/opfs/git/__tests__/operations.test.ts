import { describe, it, expect } from 'vitest'
import * as git from 'isomorphic-git'
import { makeOpfsFs } from '../fs-adapter'
import {
  abortMergeRepo,
  branchRepo,
  cloneRepo,
  commitRepo,
  diffRepo,
  initRepo,
  logRepo,
  mergeRepo,
  pullRepo,
  pushRepo,
  statusRepo,
  undoRepo,
} from '../index'
import { makeOpfsRoot } from './opfs-mock'

const enc = (text: string) => new TextEncoder().encode(text)

async function setup() {
  const filesDir = makeOpfsRoot()
  const fs = makeOpfsFs(filesDir)
  const dir = 'my-app'
  await initRepo({ filesDir, dir })
  return { filesDir, fs, dir }
}

describe('git operations', () => {
  it('commitRepo stages new, modified and deleted files', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await fs.promises.writeFile('my-app/b.txt', enc('two'))
    const first = await commitRepo({ filesDir, dir, message: 'first' })
    expect(first.staged.sort()).toEqual(['a.txt', 'b.txt'])

    await fs.promises.writeFile('my-app/a.txt', enc('one-edited'))
    await fs.promises.unlink('my-app/b.txt')
    await fs.promises.writeFile('my-app/c.txt', enc('new'))
    const second = await commitRepo({ filesDir, dir, message: 'second' })
    expect(second.staged.sort()).toEqual(['a.txt', 'b.txt', 'c.txt'])

    const status = await statusRepo({ filesDir, dir })
    expect(status.clean).toBe(true)

    const log = await logRepo({ filesDir, dir })
    expect(log.commits.map((commit) => commit.message)).toEqual(['second', 'first'])
  })

  it('commitRepo reports nothing to commit instead of writing an empty commit', async () => {
    const { filesDir, fs, dir } = await setup()

    // A brand new repo with no files has nothing to record.
    const empty = await commitRepo({ filesDir, dir, message: 'nothing yet' })
    expect(empty.nothingToCommit).toBe(true)
    expect(empty.sha).toBeNull()
    expect(empty.staged).toEqual([])

    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    const first = await commitRepo({ filesDir, dir, message: 'first' })
    expect(first.nothingToCommit).toBeUndefined()
    expect(typeof first.sha).toBe('string')
    // The rejected attempt above left no commit behind.
    expect((await logRepo({ filesDir, dir })).commits.map((c) => c.message)).toEqual(['first'])

    // Committing again without touching anything must not add a commit.
    const repeat = await commitRepo({ filesDir, dir, message: 'repeat' })
    expect(repeat.nothingToCommit).toBe(true)
    expect(repeat.sha).toBeNull()
    expect((await logRepo({ filesDir, dir })).commits.map((c) => c.message)).toEqual(['first'])

    // Editing and reverting back to the committed bytes is also a no-op.
    await fs.promises.writeFile('my-app/a.txt', enc('two'))
    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    const reverted = await commitRepo({ filesDir, dir, message: 'reverted' })
    expect(reverted.nothingToCommit).toBe(true)
    expect((await logRepo({ filesDir, dir })).commits.map((c) => c.message)).toEqual(['first'])
  })

  it('logRepo returns an empty history on a branch with no commits', async () => {
    const { filesDir, dir } = await setup()

    // Freshly initialised: isomorphic-git throws "Could not find refs/heads/main".
    expect(await logRepo({ filesDir, dir })).toEqual({ dir, commits: [] })
    expect(await logRepo({ filesDir, dir, file: 'a.txt', limit: 5 })).toEqual({ dir, commits: [] })
  })

  it('statusRepo reports untracked, modified and deleted files', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitRepo({ filesDir, dir, message: 'first' })

    await fs.promises.writeFile('my-app/a.txt', enc('changed'))
    await fs.promises.writeFile('my-app/new.txt', enc('new'))

    const status = await statusRepo({ filesDir, dir })
    expect(status.clean).toBe(false)
    expect(status.files.find((file) => file.path === 'a.txt')?.status).toBe('modified')
    expect(status.files.find((file) => file.path === 'new.txt')?.status).toBe('untracked')
  })

  it('branchRepo creates and lists branches', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitRepo({ filesDir, dir, message: 'first' })

    const created = await branchRepo({ filesDir, dir, name: 'feature' })
    expect(created.created).toBe('feature')

    const listed = await branchRepo({ filesDir, dir })
    expect(listed.current).toBe('main')
    expect(listed.branches).toContain('feature')
  })

  it('undoRepo soft moves the branch and leaves the working tree alone', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitRepo({ filesDir, dir, message: 'first' })
    await fs.promises.writeFile('my-app/a.txt', enc('two'))
    await commitRepo({ filesDir, dir, message: 'second' })

    const soft = await undoRepo({ filesDir, dir })
    expect(soft.branch).toBe('main')
    expect(soft.mode).toBe('soft')
    expect((await logRepo({ filesDir, dir })).commits.map((commit) => commit.message)).toEqual(['first'])

    // A soft undo moves the branch only — the working tree still holds "two".
    const afterSoft = await fs.promises.readFile('my-app/a.txt', 'utf8')
    expect(afterSoft).toBe('two')
  })

  it('undoRepo hard also resets the working tree', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitRepo({ filesDir, dir, message: 'first' })
    await fs.promises.writeFile('my-app/a.txt', enc('two'))
    await commitRepo({ filesDir, dir, message: 'second' })

    const hard = await undoRepo({ filesDir, dir, mode: 'hard' })
    expect(hard.mode).toBe('hard')
    expect(await fs.promises.readFile('my-app/a.txt', 'utf8')).toBe('one')
  })

  it('undoRepo refuses when there is no earlier commit', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitRepo({ filesDir, dir, message: 'only' })

    await expect(undoRepo({ filesDir, dir })).rejects.toThrow('No previous commit to undo to')
  })

  it('pullRepo and pushRepo refuse when the repository has no remote', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitRepo({ filesDir, dir, message: 'first' })

    await expect(pullRepo({ filesDir, dir })).rejects.toThrow('No remote configured')
    await expect(pushRepo({ filesDir, dir })).rejects.toThrow('No remote configured')
  })

  it('mergeRepo surfaces a merge conflict instead of reporting success', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('base'))
    await commitRepo({ filesDir, dir, message: 'base' })

    await branchRepo({ filesDir, dir, name: 'feature' })
    await git.checkout({ fs, dir, ref: 'feature' })
    await fs.promises.writeFile('my-app/a.txt', enc('feature side'))
    await commitRepo({ filesDir, dir, message: 'feature' })

    await git.checkout({ fs, dir, ref: 'main' })
    await fs.promises.writeFile('my-app/a.txt', enc('main side'))
    await commitRepo({ filesDir, dir, message: 'main' })

    // A conflicting merge must reject, not resolve: the tool layer maps a
    // thrown MergeConflictError to MERGE_CONFLICT, and a resolved promise
    // would be reported to the agent as a successful merge.
    await expect(mergeRepo({ filesDir, dir, branch: 'feature' })).rejects.toBeInstanceOf(
      git.Errors.MergeConflictError
    )
    // The merge was aborted: main still holds its own commit only.
    expect((await logRepo({ filesDir, dir })).commits.map((commit) => commit.message)).toEqual([
      'main',
      'base',
    ])
  })

  it('commitRepo refuses to commit while conflict markers remain, then commits once resolved', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('base\n'))
    await commitRepo({ filesDir, dir, message: 'base' })
    await branchRepo({ filesDir, dir, name: 'feature' })
    await git.checkout({ fs, dir, ref: 'feature' })
    await fs.promises.writeFile('my-app/a.txt', enc('feature side\n'))
    await commitRepo({ filesDir, dir, message: 'feature' })
    await git.checkout({ fs, dir, ref: 'main' })
    await fs.promises.writeFile('my-app/a.txt', enc('main side\n'))
    await commitRepo({ filesDir, dir, message: 'main' })

    await expect(
      mergeRepo({ filesDir, dir, branch: 'feature', abortOnConflict: false })
    ).rejects.toBeInstanceOf(git.Errors.MergeConflictError)
    // The markers are in the working tree — that is what the agent edits away.
    expect(await fs.promises.readFile('my-app/a.txt', 'utf8')).toContain('<<<<<<< ')

    // Committing as-is would record the conflict block as the "resolution".
    await expect(commitRepo({ filesDir, dir, message: 'merge feature' })).rejects.toBeInstanceOf(
      git.Errors.UnmergedPathsError
    )
    // Refused twice in a row, too: a refused attempt must not quietly stage the
    // conflicted file and let the next one through.
    await expect(commitRepo({ filesDir, dir, message: 'merge feature' })).rejects.toBeInstanceOf(
      git.Errors.UnmergedPathsError
    )
    expect((await logRepo({ filesDir, dir })).commits.map((commit) => commit.message)).toEqual([
      'main',
      'base',
    ])

    // Once the markers are gone the same commit goes through.
    await fs.promises.writeFile('my-app/a.txt', enc('main side\nfeature side\n'))
    const result = await commitRepo({ filesDir, dir, message: 'merge feature' })
    expect(result.sha).toBeTruthy()
    expect(result.staged).toEqual(['a.txt'])
    expect((await logRepo({ filesDir, dir })).commits.map((commit) => commit.message)).toEqual([
      'merge feature',
      'main',
      'base',
    ])
    expect(await fs.promises.readFile('my-app/a.txt', 'utf8')).toBe('main side\nfeature side\n')
  })

  it('abortMergeRepo puts the working tree back to HEAD', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('line1\nbase\n'))
    await fs.promises.writeFile('my-app/c.txt', enc('clean base\n'))
    await commitRepo({ filesDir, dir, message: 'base' })
    await branchRepo({ filesDir, dir, name: 'feature' })
    await git.checkout({ fs, dir, ref: 'feature' })
    await fs.promises.writeFile('my-app/a.txt', enc('line1\nfeature\n'))
    await fs.promises.writeFile('my-app/c.txt', enc('clean feature\n'))
    await fs.promises.writeFile('my-app/d.txt', enc('added on feature\n'))
    await commitRepo({ filesDir, dir, message: 'feature' })
    await git.checkout({ fs, dir, ref: 'main' })
    await fs.promises.writeFile('my-app/a.txt', enc('line1\nmain\n'))
    await commitRepo({ filesDir, dir, message: 'main' })

    await expect(
      mergeRepo({ filesDir, dir, branch: 'feature', abortOnConflict: false })
    ).rejects.toBeInstanceOf(git.Errors.MergeConflictError)
    // The merge left three different things behind: markers (a.txt), a clean
    // merge (c.txt) and a file that only exists on the other branch (d.txt).
    expect(await fs.promises.readFile('my-app/a.txt', 'utf8')).toContain('<<<<<<< ')
    expect(await fs.promises.readFile('my-app/c.txt', 'utf8')).toBe('clean feature\n')

    const result = await abortMergeRepo({ filesDir, dir })
    expect(result).toEqual({ dir, aborted: true, restored: ['c.txt', 'd.txt'] })

    expect(await fs.promises.readFile('my-app/a.txt', 'utf8')).toBe('line1\nmain\n')
    expect(await fs.promises.readFile('my-app/c.txt', 'utf8')).toBe('clean base\n')
    await expect(fs.promises.readFile('my-app/d.txt', 'utf8')).rejects.toThrow()
    expect((await statusRepo({ filesDir, dir })).clean).toBe(true)
    expect((await logRepo({ filesDir, dir })).commits.map((commit) => commit.message)).toEqual([
      'main',
      'base',
    ])

    // Nothing left to abort: a second call is a no-op, not an error.
    expect(await abortMergeRepo({ filesDir, dir })).toEqual({ dir, aborted: false, restored: [] })
  })

  it('abortMergeRepo reports nothing to abort on a clean repository', async () => {
    const { filesDir, dir } = await setup()

    expect(await abortMergeRepo({ filesDir, dir })).toEqual({ dir, aborted: false, restored: [] })
  })

  it('cloneRepo refuses a target that is an existing file, and leaves the file alone', async () => {
    const filesDir = makeOpfsRoot()
    const fs = makeOpfsFs(filesDir)
    await fs.promises.writeFile('notes.md', enc('keep me'))

    // Throws before any network request: the url is never used.
    await expect(
      cloneRepo({ filesDir, dir: 'notes.md', url: 'https://example.invalid/repo.git' })
    ).rejects.toThrow('is a file, not a directory')

    expect(await fs.promises.readFile('notes.md', 'utf8')).toBe('keep me')
  })

  it('diffRepo lists files changed against HEAD', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitRepo({ filesDir, dir, message: 'first' })

    await fs.promises.writeFile('my-app/a.txt', enc('two'))
    await fs.promises.writeFile('my-app/b.txt', enc('new'))

    const diff = await diffRepo({ filesDir, dir })
    expect(diff.from).toBe('HEAD')
    expect(diff.files.map((file) => file.path).sort()).toEqual(['a.txt', 'b.txt'])
    expect(diff.files.find((file) => file.path === 'b.txt')?.status).toBe('added')
  })
})
