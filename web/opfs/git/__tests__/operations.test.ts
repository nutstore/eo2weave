import { describe, it, expect, vi } from 'vitest'
import * as git from 'isomorphic-git'
import { makeOpfsFs } from '../fs-adapter'
import {
  abortMergeRepo,
  addRepo,
  branchRepo,
  checkoutRepo,
  cloneRepo,
  commitRepo,
  diffRepo,
  GitignoredFileError,
  initRepo,
  logRepo,
  mergeRepo,
  pullRepo,
  pushRepo,
  splitUrlCredentials,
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

/**
 * `add` everything new, then commit.
 *
 * The tests below that are not about staging itself use this so a `writeFile`
 * ends up in history the way it used to — `commit` alone now leaves untracked
 * files alone.
 */
async function commitAll(options: Parameters<typeof commitRepo>[0]) {
  await addRepo({ filesDir: options.filesDir, dir: options.dir, assetsDir: options.assetsDir })
  return commitRepo(options)
}

describe('git operations', () => {
  it('commitRepo commits tracked changes and leaves untracked files alone', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await fs.promises.writeFile('my-app/b.txt', enc('two'))
    // Neither file is tracked yet, so there is nothing to commit.
    const empty = await commitRepo({ filesDir, dir, message: 'nothing tracked' })
    expect(empty.nothingToCommit).toBe(true)
    expect(empty.staged).toEqual([])

    const added = await addRepo({ filesDir, dir })
    expect(added).toEqual({ dir, added: ['a.txt', 'b.txt'], updated: [] })
    const first = await commitRepo({ filesDir, dir, message: 'first' })
    expect(first.staged).toEqual(['a.txt', 'b.txt'])

    await fs.promises.writeFile('my-app/a.txt', enc('one-edited'))
    await fs.promises.unlink('my-app/b.txt')
    await fs.promises.writeFile('my-app/c.txt', enc('new'))
    const second = await commitRepo({ filesDir, dir, message: 'second' })
    // The tracked edit and deletion go in; the new file stays untracked.
    expect(second.staged).toEqual(['a.txt', 'b.txt'])
    expect((await statusRepo({ filesDir, dir })).files).toEqual([
      { path: 'c.txt', status: 'untracked' },
    ])

    expect((await addRepo({ filesDir, dir, path: 'c.txt' })).added).toEqual(['c.txt'])
    const third = await commitRepo({ filesDir, dir, message: 'third' })
    expect(third.staged).toEqual(['c.txt'])
    expect((await statusRepo({ filesDir, dir })).clean).toBe(true)

    const log = await logRepo({ filesDir, dir })
    expect(log.commits.map((commit) => commit.message)).toEqual(['third', 'second', 'first'])
  })

  it('addRepo stages a path, a directory, or everything, and refuses an ignored one', async () => {
    const { filesDir, fs, dir } = await setup()
    const appDir = await filesDir.getDirectoryHandle('my-app', { create: true })
    await appDir.getDirectoryHandle('sub', { create: true })
    await fs.promises.writeFile('my-app/.gitignore', enc('secret.txt\n'))
    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await fs.promises.writeFile('my-app/sub/b.txt', enc('two'))
    await fs.promises.writeFile('my-app/secret.txt', enc('hidden'))
    await commitAll({ filesDir, dir, message: 'first' })

    // A directory stages what lives under it, one level down included.
    await fs.promises.writeFile('my-app/sub/c.txt', enc('three'))
    await fs.promises.writeFile('my-app/d.txt', enc('four'))
    expect(await addRepo({ filesDir, dir, path: 'sub' })).toEqual({
      dir,
      added: ['sub/c.txt'],
      updated: [],
    })
    expect((await statusRepo({ filesDir, dir })).files.map((f) => f.path)).toContain('d.txt')

    // Everything that is not ignored, when no path is given.
    expect((await addRepo({ filesDir, dir })).added).toEqual(['d.txt'])
    // An ignored file cannot be staged, and one that is not there is not found.
    await expect(addRepo({ filesDir, dir, path: 'secret.txt' })).rejects.toBeInstanceOf(
      GitignoredFileError
    )
    await expect(addRepo({ filesDir, dir, path: 'nope.txt' })).rejects.toBeInstanceOf(
      git.Errors.NotFoundError
    )
    // Once the staged files are committed there is nothing left for add to do.
    await commitRepo({ filesDir, dir, message: 'second' })
    expect(await addRepo({ filesDir, dir })).toEqual({ dir, added: [], updated: [] })
  })

  it('commitRepo reports nothing to commit instead of writing an empty commit', async () => {
    const { filesDir, fs, dir } = await setup()

    // A brand new repo with no files has nothing to record.
    const empty = await commitAll({ filesDir, dir, message: 'nothing yet' })
    expect(empty.nothingToCommit).toBe(true)
    expect(empty.sha).toBeNull()
    expect(empty.staged).toEqual([])

    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    const first = await commitAll({ filesDir, dir, message: 'first' })
    expect(first.nothingToCommit).toBeUndefined()
    expect(typeof first.sha).toBe('string')
    // The rejected attempt above left no commit behind.
    expect((await logRepo({ filesDir, dir })).commits.map((c) => c.message)).toEqual(['first'])

    // Committing again without touching anything must not add a commit.
    const repeat = await commitAll({ filesDir, dir, message: 'repeat' })
    expect(repeat.nothingToCommit).toBe(true)
    expect(repeat.sha).toBeNull()
    expect((await logRepo({ filesDir, dir })).commits.map((c) => c.message)).toEqual(['first'])

    // Editing and reverting back to the committed bytes is also a no-op.
    await fs.promises.writeFile('my-app/a.txt', enc('two'))
    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    const reverted = await commitAll({ filesDir, dir, message: 'reverted' })
    expect(reverted.nothingToCommit).toBe(true)
    expect((await logRepo({ filesDir, dir })).commits.map((c) => c.message)).toEqual(['first'])
  })

  it('logRepo returns an empty history on a branch with no commits', async () => {
    const { filesDir, dir } = await setup()

    // Freshly initialised: isomorphic-git throws "Could not find refs/heads/main".
    expect(await logRepo({ filesDir, dir })).toEqual({ dir, commits: [] })
    expect(await logRepo({ filesDir, dir, file: 'a.txt', limit: 5 })).toEqual({ dir, commits: [] })
  })

  it('logRepo reports the parents of each commit', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitAll({ filesDir, dir, message: 'first' })
    await fs.promises.writeFile('my-app/a.txt', enc('two'))
    await commitAll({ filesDir, dir, message: 'second' })

    const [second, first] = (await logRepo({ filesDir, dir })).commits
    expect(second.parents).toEqual([first.sha])
    // The first commit has no parent, the way `git log --format=%P` is empty.
    expect(first.parents).toEqual([])
  })

  it('statusRepo reports untracked, modified and deleted files', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitAll({ filesDir, dir, message: 'first' })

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
    await commitAll({ filesDir, dir, message: 'first' })

    const created = await branchRepo({ filesDir, dir, name: 'feature' })
    expect(created.created).toBe('feature')

    const listed = await branchRepo({ filesDir, dir })
    expect(listed.current).toBe('main')
    expect(listed.branches).toContain('feature')
  })

  it('checkoutRepo switches branches and updates the working tree', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitAll({ filesDir, dir, message: 'first' })

    const created = await checkoutRepo({ filesDir, dir, branch: 'feature', create: true })
    expect(created).toEqual({ dir, branch: 'feature', previous: 'main', created: true })

    await fs.promises.writeFile('my-app/a.txt', enc('two'))
    await commitAll({ filesDir, dir, message: 'second' })

    const back = await checkoutRepo({ filesDir, dir, branch: 'main' })
    expect(back).toEqual({ dir, branch: 'main', previous: 'feature' })
    expect(await fs.promises.readFile('my-app/a.txt', 'utf8')).toBe('one')
    expect((await statusRepo({ filesDir, dir })).clean).toBe(true)
    expect((await logRepo({ filesDir, dir })).commits.map((commit) => commit.message)).toEqual([
      'first',
    ])
  })

  it('checkoutRepo refuses to switch over staged changes, and carries unstaged ones along', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/a.txt', enc('base\n'))
    await fs.promises.writeFile('my-app/b.txt', enc('same\n'))
    await commitAll({ filesDir, dir, message: 'base' })
    await checkoutRepo({ filesDir, dir, branch: 'feature', create: true })
    await fs.promises.writeFile('my-app/a.txt', enc('feature\n'))
    await commitAll({ filesDir, dir, message: 'feature' })
    await checkoutRepo({ filesDir, dir, branch: 'main' })

    // isomorphic-git only reports a path when the working tree differs from the
    // index, so staged work would be overwritten in silence — refuse it here.
    await fs.promises.writeFile('my-app/a.txt', enc('staged\n'))
    await fs.promises.writeFile('my-app/new.txt', enc('staged new\n'))
    await git.add({ fs, dir, filepath: 'a.txt' })
    await git.add({ fs, dir, filepath: 'new.txt' })

    await expect(checkoutRepo({ filesDir, dir, branch: 'feature' })).rejects.toBeInstanceOf(
      git.Errors.CheckoutConflictError
    )
    expect(await fs.promises.readFile('my-app/a.txt', 'utf8')).toBe('staged\n')
    expect(await fs.promises.readFile('my-app/new.txt', 'utf8')).toBe('staged new\n')

    const forced = await checkoutRepo({ filesDir, dir, branch: 'feature', force: true })
    expect(forced.discarded).toEqual(['a.txt', 'new.txt'])
    expect(await fs.promises.readFile('my-app/a.txt', 'utf8')).toBe('feature\n')
    await expect(fs.promises.readFile('my-app/new.txt', 'utf8')).rejects.toThrow()

    // An edit to a file the target branch does not touch comes along untouched.
    await fs.promises.writeFile('my-app/b.txt', enc('wip\n'))
    const carried = await checkoutRepo({ filesDir, dir, branch: 'main' })
    expect(carried).toEqual({ dir, branch: 'main', previous: 'feature' })
    expect(await fs.promises.readFile('my-app/b.txt', 'utf8')).toBe('wip\n')
  })

  it('checkoutRepo refuses to overwrite uncommitted changes unless forced', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitAll({ filesDir, dir, message: 'first' })
    await checkoutRepo({ filesDir, dir, branch: 'feature', create: true })
    await fs.promises.writeFile('my-app/a.txt', enc('two'))
    await commitAll({ filesDir, dir, message: 'second' })
    await checkoutRepo({ filesDir, dir, branch: 'main' })

    await fs.promises.writeFile('my-app/a.txt', enc('wip'))
    await expect(checkoutRepo({ filesDir, dir, branch: 'feature' })).rejects.toBeInstanceOf(
      git.Errors.CheckoutConflictError
    )
    // Still on main with the edit untouched.
    expect((await statusRepo({ filesDir, dir })).branch).toBe('main')
    expect(await fs.promises.readFile('my-app/a.txt', 'utf8')).toBe('wip')

    const forced = await checkoutRepo({ filesDir, dir, branch: 'feature', force: true })
    expect(forced.discarded).toEqual(['a.txt'])
    expect(await fs.promises.readFile('my-app/a.txt', 'utf8')).toBe('two')
  })

  it('checkoutRepo reports an unknown branch and a merge left in progress', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/a.txt', enc('base\n'))
    await commitAll({ filesDir, dir, message: 'base' })

    await expect(checkoutRepo({ filesDir, dir, branch: 'nope' })).rejects.toThrow(/does not exist/)

    await checkoutRepo({ filesDir, dir, branch: 'feature', create: true })
    await expect(
      checkoutRepo({ filesDir, dir, branch: 'feature', create: true })
    ).rejects.toBeInstanceOf(git.Errors.AlreadyExistsError)

    // A conflict-stopped merge leaves unmerged index entries; switching away
    // would carry them onto the other branch.
    await fs.promises.writeFile('my-app/a.txt', enc('feature side\n'))
    await commitAll({ filesDir, dir, message: 'feature' })
    await checkoutRepo({ filesDir, dir, branch: 'main' })
    await fs.promises.writeFile('my-app/a.txt', enc('main side\n'))
    await commitAll({ filesDir, dir, message: 'main' })
    await expect(
      mergeRepo({ filesDir, dir, branch: 'feature', abortOnConflict: false })
    ).rejects.toBeInstanceOf(git.Errors.MergeConflictError)

    await expect(checkoutRepo({ filesDir, dir, branch: 'feature' })).rejects.toThrow(
      /merge is still in progress/
    )
    await abortMergeRepo({ filesDir, dir })
    expect((await checkoutRepo({ filesDir, dir, branch: 'feature' })).branch).toBe('feature')
  })

  it('undoRepo soft moves the branch and leaves the working tree alone', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitAll({ filesDir, dir, message: 'first' })
    await fs.promises.writeFile('my-app/a.txt', enc('two'))
    await commitAll({ filesDir, dir, message: 'second' })

    const soft = await undoRepo({ filesDir, dir })
    expect(soft.branch).toBe('main')
    expect(soft.mode).toBe('soft')
    expect((await logRepo({ filesDir, dir })).commits.map((commit) => commit.message)).toEqual([
      'first',
    ])

    // A soft undo moves the branch only — the working tree still holds "two".
    const afterSoft = await fs.promises.readFile('my-app/a.txt', 'utf8')
    expect(afterSoft).toBe('two')
  })

  it('undoRepo hard also resets the working tree', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitAll({ filesDir, dir, message: 'first' })
    await fs.promises.writeFile('my-app/a.txt', enc('two'))
    await commitAll({ filesDir, dir, message: 'second' })

    const hard = await undoRepo({ filesDir, dir, mode: 'hard' })
    expect(hard.mode).toBe('hard')
    expect(await fs.promises.readFile('my-app/a.txt', 'utf8')).toBe('one')
  })

  it('undoRepo refuses when there is no earlier commit', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitAll({ filesDir, dir, message: 'only' })

    await expect(undoRepo({ filesDir, dir })).rejects.toThrow('No previous commit to undo to')
  })

  it('undoRepo refuses a revision expression instead of writing it into the branch', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitAll({ filesDir, dir, message: 'first' })
    await fs.promises.writeFile('my-app/a.txt', enc('two'))
    await commitAll({ filesDir, dir, message: 'second' })

    // `HEAD~1` is a revision expression, not a commit id. writeRef stores its
    // value verbatim, so accepting it would write the literal string into
    // refs/heads/main and every later command (log first) would fail on it.
    await expect(undoRepo({ filesDir, dir, commit: 'HEAD~1' })).rejects.toThrow(
      'is not a commit in this repository'
    )

    // The branch is untouched and still readable.
    expect((await logRepo({ filesDir, dir })).commits.map((commit) => commit.message)).toEqual([
      'second',
      'first',
    ])
  })

  it('undoRepo accepts an abbreviated commit id and returns the full one', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitAll({ filesDir, dir, message: 'first' })
    await fs.promises.writeFile('my-app/a.txt', enc('two'))
    await commitAll({ filesDir, dir, message: 'second' })
    const first = (await logRepo({ filesDir, dir })).commits[1]

    const undone = await undoRepo({ filesDir, dir, commit: first.sha.slice(0, 10) })
    expect(undone.commit).toBe(first.sha)
    expect((await logRepo({ filesDir, dir })).commits.map((commit) => commit.message)).toEqual([
      'first',
    ])
  })

  it('drops an index entry for a file staged earlier and deleted since', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitAll({ filesDir, dir, message: 'first' })

    // A merge can leave the index ahead of HEAD; deleting that file from the
    // working tree then gives the [0, 0, 3] shape (no HEAD entry, no file on
    // disk, still in the index). Committing it must not record the file.
    await fs.promises.writeFile('my-app/b.txt', enc('two'))
    await git.add({ fs, dir, filepath: 'b.txt' })
    await fs.promises.unlink('my-app/b.txt')
    expect((await git.statusMatrix({ fs, dir })).map(([p, h, w, s]) => [p, h, w, s])).toEqual([
      ['a.txt', 1, 1, 1],
      ['b.txt', 0, 0, 3],
    ])

    const result = await commitAll({ filesDir, dir, message: 'second' })

    expect(result.nothingToCommit).toBe(true)
    expect(await git.listFiles({ fs, dir, ref: 'HEAD' })).toEqual(['a.txt'])
  })

  it('serializes concurrent commits on the same repository', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/a.txt', enc('one'))

    // Both calls arrive before either finishes: the repo lock makes the second
    // one run after the first, where it finds a clean tree instead of staging
    // the same file twice and writing two overlapping commits.
    const [first, second] = await Promise.all([
      commitAll({ filesDir, dir, message: 'first' }),
      commitAll({ filesDir, dir, message: 'second' }),
    ])

    expect(first.sha).toBeTruthy()
    expect(second.nothingToCommit).toBe(true)
    expect((await logRepo({ filesDir, dir })).commits.map((commit) => commit.message)).toEqual([
      'first',
    ])
  })

  it('strips credentials out of a remote URL', () => {
    const withCreds = splitUrlCredentials('https://user:secret@p.example.com/me/repo.git')
    expect(withCreds.url).toBe('https://p.example.com/me/repo.git')
    expect(withCreds.authorization).toBe(`Basic ${btoa('user:secret')}`)
    // Never echoed, never persisted.
    expect(JSON.stringify(withCreds)).not.toContain('secret')

    const plain = splitUrlCredentials('https://p.example.com/me/repo.git')
    expect(plain).toEqual({ url: 'https://p.example.com/me/repo.git' })
  })

  it('pullRepo and pushRepo refuse when the repository has no remote', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitAll({ filesDir, dir, message: 'first' })

    await expect(pullRepo({ filesDir, dir })).rejects.toThrow('No remote configured')
    await expect(pushRepo({ filesDir, dir })).rejects.toThrow('No remote configured')
  })

  it('mergeRepo surfaces a merge conflict instead of reporting success', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('base'))
    await commitAll({ filesDir, dir, message: 'base' })

    await branchRepo({ filesDir, dir, name: 'feature' })
    await git.checkout({ fs, dir, ref: 'feature' })
    await fs.promises.writeFile('my-app/a.txt', enc('feature side'))
    await commitAll({ filesDir, dir, message: 'feature' })

    await git.checkout({ fs, dir, ref: 'main' })
    await fs.promises.writeFile('my-app/a.txt', enc('main side'))
    await commitAll({ filesDir, dir, message: 'main' })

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

  it('fast-forward merge checks the incoming files out into the working tree', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/a.txt', enc('base\n'))
    await commitAll({ filesDir, dir, message: 'base' })

    await branchRepo({ filesDir, dir, name: 'feature' })
    await git.checkout({ fs, dir, ref: 'feature' })
    await fs.promises.writeFile('my-app/g.txt', enc('from feature\n'))
    await commitAll({ filesDir, dir, message: 'feature' })
    await git.checkout({ fs, dir, ref: 'main' })

    // isomorphic-git's merge only moves the branch ref; without the checkout
    // that follows it g.txt would be missing from disk, status would call the
    // file deleted and the next commit would record that deletion.
    const merged = await mergeRepo({ filesDir, dir, branch: 'feature' })
    expect(merged.fastForward).toBe(true)
    expect(merged.sha).toBe((await logRepo({ filesDir, dir })).commits[0].sha)
    expect(await fs.promises.readFile('my-app/g.txt', 'utf8')).toBe('from feature\n')
    expect(await statusRepo({ filesDir, dir })).toMatchObject({ clean: true, files: [] })
    expect(await commitRepo({ filesDir, dir, message: 'nothing left' })).toMatchObject({
      nothingToCommit: true,
      staged: [],
    })
  })

  it('three-way merge checks the merged files out and closes with two parents', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/a.txt', enc('base\n'))
    await commitAll({ filesDir, dir, message: 'base' })
    await branchRepo({ filesDir, dir, name: 'br2' })
    await git.checkout({ fs, dir, ref: 'br2' })
    await fs.promises.writeFile('my-app/h.txt', enc('from br2\n'))
    await commitAll({ filesDir, dir, message: 'br2-1' })
    await git.checkout({ fs, dir, ref: 'main' })
    await fs.promises.writeFile('my-app/i.txt', enc('from main\n'))
    await commitAll({ filesDir, dir, message: 'main-2' })

    const merged = await mergeRepo({ filesDir, dir, branch: 'br2' })
    expect(merged.fastForward).toBe(false)
    const { commit } = await git.readCommit({ fs, dir, oid: merged.sha! })
    expect(commit.parent).toHaveLength(2)
    // Both sides' files are on disk and nothing looks half-merged to status.
    expect(await fs.promises.readFile('my-app/h.txt', 'utf8')).toBe('from br2\n')
    expect(await fs.promises.readFile('my-app/i.txt', 'utf8')).toBe('from main\n')
    expect(await statusRepo({ filesDir, dir })).toMatchObject({ clean: true, files: [] })
  })

  it('mergeRepo refuses to merge over uncommitted work', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/a.txt', enc('base\n'))
    await commitAll({ filesDir, dir, message: 'base' })
    await branchRepo({ filesDir, dir, name: 'feature' })
    await git.checkout({ fs, dir, ref: 'feature' })
    await fs.promises.writeFile('my-app/f.txt', enc('from feature\n'))
    await commitAll({ filesDir, dir, message: 'feature' })
    await git.checkout({ fs, dir, ref: 'main' })

    // An edit to a tracked file would be rewritten by the merge's checkout.
    await fs.promises.writeFile('my-app/a.txt', enc('wip\n'))
    await expect(mergeRepo({ filesDir, dir, branch: 'feature' })).rejects.toMatchObject({
      paths: ['a.txt'],
    })
    expect(await fs.promises.readFile('my-app/a.txt', 'utf8')).toBe('wip\n')
    expect((await logRepo({ filesDir, dir })).commits.map((c) => c.message)).toEqual(['base'])

    // A file the user wrote at a path the branch adds is in the way too.
    await commitAll({ filesDir, dir, message: 'main wip' })
    await fs.promises.writeFile('my-app/f.txt', enc('mine, never committed\n'))
    await expect(mergeRepo({ filesDir, dir, branch: 'feature' })).rejects.toMatchObject({
      paths: ['f.txt'],
    })
    expect(await fs.promises.readFile('my-app/f.txt', 'utf8')).toBe('mine, never committed\n')
  })

  it('a conflicted merge stages what the branch added, changed and deleted', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/a.txt', enc('base\n'))
    await fs.promises.writeFile('my-app/c.txt', enc('c-base\n'))
    await fs.promises.writeFile('my-app/d.txt', enc('d-base\n'))
    await commitAll({ filesDir, dir, message: 'base' })
    await branchRepo({ filesDir, dir, name: 'feature' })
    await git.checkout({ fs, dir, ref: 'feature' })
    await fs.promises.writeFile('my-app/a.txt', enc('feature side\n'))
    await fs.promises.writeFile('my-app/c.txt', enc('c-feature\n'))
    await fs.promises.unlink('my-app/d.txt')
    await fs.promises.writeFile('my-app/f.txt', enc('added on feature\n'))
    await commitAll({ filesDir, dir, message: 'feature' })
    await git.checkout({ fs, dir, ref: 'main' })
    await fs.promises.writeFile('my-app/a.txt', enc('main side\n'))
    await commitAll({ filesDir, dir, message: 'main' })

    await expect(
      mergeRepo({ filesDir, dir, branch: 'feature', abortOnConflict: false })
    ).rejects.toBeInstanceOf(git.Errors.MergeConflictError)

    // isomorphic-git updates the index only for the conflicted path. Left like
    // that the resolution commit would drop f.txt (untracked), miss c.txt and
    // keep d.txt alive.
    const status = await statusRepo({ filesDir, dir })
    const statusOf = (path: string) => status.files.find((file) => file.path === path)?.status
    expect(statusOf('a.txt')).toBe('modified')
    expect(statusOf('c.txt')).toBe('modified')
    expect(statusOf('d.txt')).toBe('deleted')
    expect(statusOf('f.txt')).toBe('added')

    await fs.promises.writeFile('my-app/a.txt', enc('resolved\n'))
    const result = await commitRepo({ filesDir, dir, message: 'merge feature' })
    expect(result.staged).toEqual(['a.txt', 'c.txt', 'd.txt', 'f.txt'])
    expect(await git.listFiles({ fs, dir, ref: 'HEAD' })).toEqual(['a.txt', 'c.txt', 'f.txt'])
    expect(await fs.promises.readFile('my-app/c.txt', 'utf8')).toBe('c-feature\n')
    expect(await statusRepo({ filesDir, dir })).toMatchObject({ clean: true, files: [] })
  })

  it('names the missing repository instead of reporting an empty log', async () => {
    const filesDir = makeOpfsRoot()

    await expect(statusRepo({ filesDir, dir: 'nope' })).rejects.toThrow(
      'Could not find a git repository in "nope".'
    )
    await expect(logRepo({ filesDir, dir: 'nope' })).rejects.toBeInstanceOf(
      git.Errors.NotFoundError
    )
  })

  it('commitRepo refuses to commit while conflict markers remain, then commits once resolved', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('base\n'))
    await commitAll({ filesDir, dir, message: 'base' })
    await branchRepo({ filesDir, dir, name: 'feature' })
    await git.checkout({ fs, dir, ref: 'feature' })
    await fs.promises.writeFile('my-app/a.txt', enc('feature side\n'))
    await commitAll({ filesDir, dir, message: 'feature' })
    await git.checkout({ fs, dir, ref: 'main' })
    await fs.promises.writeFile('my-app/a.txt', enc('main side\n'))
    await commitAll({ filesDir, dir, message: 'main' })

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
    // The resolution closes the merge: both tips are parents, so the branch that
    // came in is part of the history (and is not offered for merging again).
    const { commit: mergeCommit } = await git.readCommit({ fs, dir, oid: result.sha! })
    expect(mergeCommit.parent).toHaveLength(2)
    const merged = (await logRepo({ filesDir, dir })).commits
    expect(merged.map((commit) => commit.message)).toEqual([
      'merge feature',
      'main',
      'feature',
      'base',
    ])
    // `log` carries the parents the way `git log`'s `Merge:` line does.
    expect(merged[0].parents).toEqual(mergeCommit.parent)
    expect(await fs.promises.readFile('my-app/a.txt', 'utf8')).toBe('main side\nfeature side\n')
  })

  it('abortMergeRepo puts the working tree back to HEAD', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('line1\nbase\n'))
    await fs.promises.writeFile('my-app/c.txt', enc('clean base\n'))
    await commitAll({ filesDir, dir, message: 'base' })
    await branchRepo({ filesDir, dir, name: 'feature' })
    await git.checkout({ fs, dir, ref: 'feature' })
    await fs.promises.writeFile('my-app/a.txt', enc('line1\nfeature\n'))
    await fs.promises.writeFile('my-app/c.txt', enc('clean feature\n'))
    await fs.promises.writeFile('my-app/d.txt', enc('added on feature\n'))
    await commitAll({ filesDir, dir, message: 'feature' })
    await git.checkout({ fs, dir, ref: 'main' })
    await fs.promises.writeFile('my-app/a.txt', enc('line1\nmain\n'))
    await commitAll({ filesDir, dir, message: 'main' })

    await expect(
      mergeRepo({ filesDir, dir, branch: 'feature', abortOnConflict: false })
    ).rejects.toBeInstanceOf(git.Errors.MergeConflictError)
    // The merge left three different things behind: markers (a.txt), a clean
    // merge (c.txt) and a file that only exists on the other branch (d.txt).
    expect(await fs.promises.readFile('my-app/a.txt', 'utf8')).toContain('<<<<<<< ')
    expect(await fs.promises.readFile('my-app/c.txt', 'utf8')).toBe('clean feature\n')

    const result = await abortMergeRepo({ filesDir, dir })
    // Every path whose working-tree content the abort changed: the conflicted
    // file, the edit the merge made cleanly and the file it added.
    expect(result).toEqual({ dir, aborted: true, restored: ['a.txt', 'c.txt', 'd.txt'] })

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

  it('abortMergeRepo leaves untracked files alone', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('line1\nbase\n'))
    await commitAll({ filesDir, dir, message: 'base' })
    await branchRepo({ filesDir, dir, name: 'feature' })
    await git.checkout({ fs, dir, ref: 'feature' })
    await fs.promises.writeFile('my-app/a.txt', enc('line1\nfeature\n'))
    await commitAll({ filesDir, dir, message: 'feature' })
    await git.checkout({ fs, dir, ref: 'main' })
    await fs.promises.writeFile('my-app/a.txt', enc('line1\nmain\n'))
    await commitAll({ filesDir, dir, message: 'main' })

    await expect(
      mergeRepo({ filesDir, dir, branch: 'feature', abortOnConflict: false })
    ).rejects.toBeInstanceOf(git.Errors.MergeConflictError)
    // Never committed anywhere: the user's only copy is this file. The merge
    // did not write it, so aborting it must not delete it.
    await fs.promises.writeFile('my-app/notes.txt', enc('mine'))

    const result = await abortMergeRepo({ filesDir, dir })
    expect(result.aborted).toBe(true)
    expect(result.restored).not.toContain('notes.txt')
    expect(await fs.promises.readFile('my-app/notes.txt', 'utf8')).toBe('mine')
    // The conflicted file is still put back to HEAD.
    expect(await fs.promises.readFile('my-app/a.txt', 'utf8')).toBe('line1\nmain\n')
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

  it('cloneRepo leaves a failed clone behind — cleanup belongs to the agent', async () => {
    const filesDir = makeOpfsRoot()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down')
      })
    )
    try {
      await expect(
        cloneRepo({ filesDir, dir: 'half-clone', url: 'https://example.invalid/repo.git' })
      ).rejects.toThrow()
    } finally {
      vi.unstubAllGlobals()
    }

    // No rollback from our side: the folder the clone created stays put, so the
    // agent sees it in ls, deletes it and clones again. isomorphic-git drops
    // its own `.git` on failure (issue #1283) — the directory is what remains.
    const dirHandle = await filesDir.getDirectoryHandle('half-clone')
    const names: string[] = []
    for await (const name of (
      dirHandle as unknown as { keys(): AsyncIterableIterator<string> }
    ).keys()) {
      names.push(name)
    }
    expect(names).toEqual([])
  })

  it('diffRepo compares the index with the working tree, like `git diff`', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitAll({ filesDir, dir, message: 'first' })

    await fs.promises.writeFile('my-app/a.txt', enc('two'))
    await fs.promises.writeFile('my-app/b.txt', enc('new'))

    // Untracked files are not a diff — `status` is where they show up.
    const unstaged = await diffRepo({ filesDir, dir })
    expect(unstaged.from).toBe('INDEX')
    expect(unstaged.to).toBeNull()
    expect(unstaged.files.map((file) => file.path)).toEqual(['a.txt'])

    // Adding b.txt stages it, so it leaves the unstaged diff and turns up in
    // the staged one — what the next commit would record.
    await addRepo({ filesDir, dir })
    expect((await diffRepo({ filesDir, dir })).files).toEqual([])
    const staged = await diffRepo({ filesDir, dir, staged: true })
    expect(staged.from).toBe('HEAD')
    expect(staged.to).toBe('INDEX')
    expect(staged.files.map((file) => file.path).sort()).toEqual(['a.txt', 'b.txt'])
    expect(staged.files.find((file) => file.path === 'b.txt')?.status).toBe('added')

    // A named commit compares that commit against the working tree, untracked
    // files still left out.
    await fs.promises.writeFile('my-app/c.txt', enc('later'))
    const againstHead = await diffRepo({ filesDir, dir, from: 'HEAD' })
    expect(againstHead.from).toBe('HEAD')
    expect(againstHead.files.map((file) => file.path).sort()).toEqual(['a.txt', 'b.txt'])
  })

  it('diffRepo leaves out files covered by .gitignore and refuses to diff one by name', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/.gitignore', enc('secret.txt\n'))
    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitAll({ filesDir, dir, message: 'first' })

    await fs.promises.writeFile('my-app/a.txt', enc('two'))
    await fs.promises.writeFile('my-app/secret.txt', enc('TOP-SECRET'))

    const diff = await diffRepo({ filesDir, dir })
    // A diff is content: the ignored file must not leak through it, while the
    // ordinary edit is still reported.
    expect(diff.files.map((file) => file.path)).toEqual(['a.txt'])
    expect(JSON.stringify(diff)).not.toContain('TOP-SECRET')

    await expect(diffRepo({ filesDir, dir, file: 'secret.txt' })).rejects.toBeInstanceOf(
      GitignoredFileError
    )
  })

  it('diffRepo keeps a tracked file out once .gitignore covers it', async () => {
    const { filesDir, fs, dir } = await setup()

    await fs.promises.writeFile('my-app/a.txt', enc('one'))
    await commitAll({ filesDir, dir, message: 'first' })

    await fs.promises.writeFile('my-app/.gitignore', enc('a.txt\n'))
    await addRepo({ filesDir, dir, path: '.gitignore' })
    await commitRepo({ filesDir, dir, message: 'ignore a' })
    await fs.promises.writeFile('my-app/a.txt', enc('two'))

    // Tracked or not, a path `.gitignore` covers has no business in a diff.
    expect((await diffRepo({ filesDir, dir })).files).toEqual([])
    expect((await diffRepo({ filesDir, dir, staged: true })).files).toEqual([])
  })
})
