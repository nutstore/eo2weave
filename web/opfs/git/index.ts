/**
 * Git operations over an OPFS directory, backed by isomorphic-git.
 *
 * Every command takes a `dir` that is a directory name under the workspace
 * `files/` root (`files/<dir>/.git`). The `fs` client is rooted at `files/`
 * rather than at the repo, because isomorphic-git joins `dir` with every
 * relative path it reads.
 */

import * as git from 'isomorphic-git'
import { FILE_HEADERS_ONLY, formatPatch, structuredPatch } from 'diff'
import { listDirectoryNames, makeOpfsFs } from './fs-adapter'
import { makeGitHttp } from './http-client'

export interface GitAuthor {
  name: string
  email: string
}

export interface GitRepoRef {
  /** The workspace `files/` directory handle. */
  filesDir: FileSystemDirectoryHandle
  /** Directory name under `files/` — the repo root. */
  dir: string
  /** Value for the Authorization header (e.g. `Bearer <token>`). */
  authorization?: string
  /** Aborts in-flight network requests (clone/pull/push). */
  signal?: AbortSignal
  /**
   * The workspace `assets/` directory. Spilled diffs go there, outside any
   * repository, and are handed to the agent as `vfs://assets/...` paths.
   */
  assetsDir?: FileSystemDirectoryHandle
}

export interface GitRepoOptions extends GitRepoRef {
  author?: GitAuthor
}

/** Used when the caller does not pass an author — git refuses to commit without one. */
export const DEFAULT_AUTHOR: GitAuthor = { name: 'EO2Weave AI', email: 'ai@eo2weave.local' }

/**
 * A diff asked for a file that `.gitignore` covers.
 *
 * The agent read gate already refuses to hand over such a file's contents
 * (code `gitignored_path`); a diff is content too, so it gets the same answer
 * instead of quietly skipping the file the caller named.
 */
export class GitignoredFileError extends Error {
  readonly code = 'gitignored_path'

  constructor(readonly path: string) {
    super(`"${path}" is excluded by .gitignore — the agent is not allowed to read its contents.`)
    this.name = 'GitignoredFileError'
  }
}

/**
 * A merge refuses to start when the working tree holds edits it would destroy.
 *
 * isomorphic-git's merge checks nothing: it rewrites the working tree (and we
 * refresh the index after it) whatever is on disk, so an uncommitted edit to a
 * file the merge touches would vanish without a word.
 */
export class DirtyWorktreeError extends Error {
  readonly code = 'dirty_worktree'

  constructor(readonly paths: string[]) {
    super(`Cannot merge: uncommitted changes would be overwritten in ${paths.join(', ')}.`)
    this.name = 'DirtyWorktreeError'
  }
}

/**
 * `"Could not find HEAD."` is what isomorphic-git says for a folder that is not
 * a repository at all, which reads like a branch problem. Name the real cause.
 */
async function assertRepoExists(fs: ReturnType<typeof makeOpfsFs>, dir: string): Promise<void> {
  const found = await fs.promises.readFile(`${dir}/.git/HEAD`, 'utf8').then(
    () => true,
    () => false
  )
  if (!found) throw new git.Errors.NotFoundError(`a git repository in "${dir}"`)
}

/**
 * isomorphic-git's own answer to a missing remote is
 * `The function requires a "remote OR url" parameter but none was provided.`,
 * which says nothing about how a repo gets a remote in the first place. Say it
 * plainly instead: only `clone` records one.
 */
async function assertHasRemote(fs: ReturnType<typeof makeOpfsFs>, dir: string): Promise<void> {
  const remotes = await git.listRemotes({ fs, dir })
  if (remotes.length === 0) {
    throw new Error('No remote configured for this repository — only `clone` records one.')
  }
}

function context(ref: GitRepoRef) {
  return {
    fs: makeOpfsFs(ref.filesDir),
    dir: ref.dir,
    http: makeGitHttp({ authorization: ref.authorization, signal: ref.signal }),
  }
}

/**
 * Per-repository mutex.
 *
 * One message's tool calls run sequentially, but two conversations — or a
 * subagent and its parent — can drive the same repository at once: a `status`
 * landing inside a `commit`, an `abortMerge` inside another merge, two `diff`s
 * sharing one spill file. Serialize everything that touches one directory.
 *
 * Keyed by files-dir handle and then directory name, so two workspaces that
 * both have a `repo` folder do not block each other.
 */
const repoLocks = new WeakMap<FileSystemDirectoryHandle, Map<string, Promise<void>>>()

function withRepoLock<T>(
  filesDir: FileSystemDirectoryHandle,
  dir: string,
  task: () => Promise<T>,
  options: { requireRepo?: boolean } = {}
): Promise<T> {
  let byDir = repoLocks.get(filesDir)
  if (!byDir) {
    byDir = new Map()
    repoLocks.set(filesDir, byDir)
  }
  const previous = byDir.get(dir) ?? Promise.resolve()
  // Every command but `init` and `clone` runs inside an existing repository;
  // say so plainly instead of letting isomorphic-git report "Could not find HEAD."
  const requireRepo = options.requireRepo !== false
  const run = previous.then(async () => {
    if (requireRepo) await assertRepoExists(makeOpfsFs(filesDir), dir)
    return task()
  })
  const settled = run.then(
    () => undefined,
    () => undefined
  )
  byDir.set(dir, settled)
  return run.finally(() => {
    if (byDir!.get(dir) === settled) byDir!.delete(dir)
  })
}

function basicAuthHeader(username: string, password: string): string {
  const raw = `${decodeURIComponent(username)}:${decodeURIComponent(password)}`
  let binary = ''
  for (const byte of new TextEncoder().encode(raw)) binary += String.fromCharCode(byte)
  return `Basic ${btoa(binary)}`
}

/**
 * Split credentials out of a remote URL.
 *
 * `https://user:token@host/repo.git` authenticates one call, but isomorphic-git
 * persists the url into `.git/config` and echoes it back in the result — the
 * token would end up stored in the repository and shown to the agent. Use the
 * userinfo for the Authorization header of this call instead and keep only the
 * credential-free URL.
 *
 * Exported for tests.
 */
export function splitUrlCredentials(url: string): { url: string; authorization?: string } {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { url }
  }
  if (!parsed.username && !parsed.password) return { url }
  const authorization = basicAuthHeader(parsed.username, parsed.password)
  parsed.username = ''
  parsed.password = ''
  return { url: parsed.toString(), authorization }
}

/** Build the Authorization header value for a bearer token. */
export function authorizationFromToken(token?: string): string | undefined {
  if (!token) return undefined
  const trimmed = token.trim()
  if (!trimmed) return undefined
  return /^Bearer\s+/i.test(trimmed) ? trimmed : `Bearer ${trimmed}`
}

/**
 * Check that `dir` is a usable clone target: either nothing is there yet, or an
 * empty directory. Throws for anything that must not be written into: a
 * non-empty directory, and — the reason for the second probe — an existing
 * *file* with that name. `getDirectoryHandle` reports a file as a
 * TypeMismatchError, and treating that like "missing" would let the clone write
 * into it.
 */
async function assertTargetEmpty(filesDir: FileSystemDirectoryHandle, dir: string): Promise<void> {
  let existing: FileSystemDirectoryHandle | null = null
  try {
    existing = await filesDir.getDirectoryHandle(dir)
  } catch {
    existing = null
  }
  if (existing) {
    const names = await listDirectoryNames(existing)
    if (names.length > 0) {
      throw new Error(`Target directory "${dir}" already exists and is not empty`)
    }
    return
  }
  try {
    await filesDir.getFileHandle(dir)
  } catch {
    // Nothing by that name — the clone may create the directory.
    return
  }
  throw new Error(`Target "${dir}" already exists and is a file, not a directory`)
}

// ---------------------------------------------------------------------------
// init
// ---------------------------------------------------------------------------

export interface InitOptions extends GitRepoOptions {
  /** Default branch name. Defaults to `main`. */
  branch?: string
}

export function initRepo(options: InitOptions) {
  return withRepoLock(options.filesDir, options.dir, () => initRepoLocked(options), {
    requireRepo: false,
  })
}

async function initRepoLocked(options: InitOptions) {
  const { fs, dir } = context(options)
  await git.init({ fs, dir, defaultBranch: options.branch ?? 'main' })
  return { dir, branch: options.branch ?? 'main' }
}

// ---------------------------------------------------------------------------
// clone / pull / push
// ---------------------------------------------------------------------------

export interface CloneOptions extends GitRepoOptions {
  url: string
  depth?: number
}

export function cloneRepo(options: CloneOptions) {
  return withRepoLock(options.filesDir, options.dir, () => cloneRepoLocked(options), {
    requireRepo: false,
  })
}

async function cloneRepoLocked(options: CloneOptions) {
  // Credentials in the URL also become the Authorization header for this call
  // (an explicit `token` still wins), and never reach `.git/config`.
  const { url, authorization } = splitUrlCredentials(options.url)
  const fs = makeOpfsFs(options.filesDir)
  const dir = options.dir
  const http = makeGitHttp({
    authorization: authorization ?? options.authorization,
    signal: options.signal,
  })
  await assertTargetEmpty(options.filesDir, dir)
  // No cleanup on failure: isomorphic-git removes its own `.git` when a clone
  // fails, but the directory (and any files it checked out before dying) stays.
  // Removing it here would hide from the agent what the human sees in the file
  // tree; deleting the folder and cloning again is the agent's job — the git
  // tool's failure hint says so.
  await git.clone({
    fs,
    http,
    dir,
    url,
    ...(options.depth ? { depth: options.depth, singleBranch: true } : {}),
  })
  const branch = await git.currentBranch({ fs, dir })
  return { dir, url, branch: branch ?? null }
}

export interface PullOptions extends GitRepoOptions {
  ffOnly?: boolean
}

export function pullRepo(options: PullOptions) {
  return withRepoLock(options.filesDir, options.dir, () => pullRepoLocked(options))
}

async function pullRepoLocked(options: PullOptions) {
  const { fs, http, dir } = context(options)
  const author = options.author ?? DEFAULT_AUTHOR
  await assertHasRemote(fs, dir)
  await git.pull({
    fs,
    http,
    dir,
    author,
    ...(options.ffOnly ? { fastForwardOnly: true } : {}),
  })
  const branch = await git.currentBranch({ fs, dir })
  return { dir, branch: branch ?? null }
}

export interface PushOptions extends GitRepoOptions {
  branch?: string
  force?: boolean
}

export function pushRepo(options: PushOptions) {
  return withRepoLock(options.filesDir, options.dir, () => pushRepoLocked(options))
}

async function pushRepoLocked(options: PushOptions) {
  const { fs, http, dir } = context(options)
  const branch = options.branch ?? (await git.currentBranch({ fs, dir })) ?? 'main'
  await assertHasRemote(fs, dir)
  await git.push({
    fs,
    http,
    dir,
    remote: 'origin',
    ref: branch,
    force: Boolean(options.force),
    ...(options.signal ? { signal: options.signal } : {}),
  })
  return { dir, branch }
}

// ---------------------------------------------------------------------------
// commit / status / log
// ---------------------------------------------------------------------------

/**
 * Stage every file git already tracks.
 *
 * A file neither HEAD nor the index knows about stays untracked — `add` is how
 * one gets tracked, so `commit` can never sweep up files the user never asked
 * to version. `git.add` cannot handle a deleted file (it throws NotFoundError),
 * so files missing from the working tree go through `git.remove` instead. Doing
 * it this way round also keeps the index in sync when a file was staged and
 * then deleted.
 */
async function stageTracked(fs: ReturnType<typeof makeOpfsFs>, dir: string): Promise<void> {
  const matrix = await git.statusMatrix({ fs, dir })
  for (const [filepath, head, workdir, stage] of matrix) {
    if (head === 1 && workdir === 1 && stage === 1) continue
    // Untracked: only `add` brings it in.
    if (head === 0 && stage === 0) continue
    if (workdir === 0) {
      // Either HEAD tracks it (a deletion) or the index still holds an entry
      // without a HEAD counterpart — a file staged earlier (a merge leaves the
      // index in that shape) and deleted from the working tree since. Skipping
      // the second case would leave the entry staged and `git.commit` would
      // record the deleted file as still present.
      if (head === 1 || stage !== 0) await git.remove({ fs, dir, filepath })
      continue
    }
    await git.add({ fs, dir, filepath })
  }
}

export interface AddOptions extends GitRepoOptions {
  /** File or directory inside the repo. Omitted, everything not covered by .gitignore is staged. */
  path?: string
}

export interface AddResult {
  dir: string
  /** Paths that were untracked and are tracked now. */
  added: string[]
  /** Tracked paths whose staged content was refreshed. */
  updated: string[]
}

export function addRepo(options: AddOptions): Promise<AddResult> {
  return withRepoLock(options.filesDir, options.dir, () => addRepoLocked(options))
}

async function addRepoLocked(options: AddOptions): Promise<AddResult> {
  const { fs, dir } = context(options)
  const raw = (options.path ?? '.').trim() || '.'
  const target = raw.replace(/^\.\//, '').replace(/\/+$/, '')
  const everything = target === '' || target === '.'
  const matrix = await git.statusMatrix({ fs, dir })
  const matches = matrix.filter(
    ([filepath]) => everything || filepath === target || filepath.startsWith(`${target}/`)
  )
  if (matches.length === 0) {
    if (everything) return { dir, added: [], updated: [] }
    // statusMatrix leaves out untracked files that .gitignore covers, so a path
    // matching nothing is either ignored or not there at all.
    if (await isIgnoredPath(fs, dir, target)) throw new GitignoredFileError(target)
    throw new git.Errors.NotFoundError(`path "${target}" in "${dir}"`)
  }
  const added: string[] = []
  const updated: string[] = []
  for (const [filepath, head, workdir, stage] of matches) {
    if (head === 1 && workdir === 1 && stage === 1) continue
    const untracked = head === 0 && stage === 0
    if (workdir === 0) {
      if (head === 1 || stage !== 0) {
        await git.remove({ fs, dir, filepath })
        updated.push(filepath)
      }
      continue
    }
    await git.add({ fs, dir, filepath })
    ;(untracked ? added : updated).push(filepath)
  }
  added.sort()
  updated.sort()
  return { dir, added, updated }
}

export interface CommitOptions extends GitRepoOptions {
  message: string
}

/**
 * Do these file contents still hold a merge conflict block?
 *
 * isomorphic-git writes the usual three markers (`<<<<<<< ours`, `=======`,
 * `>>>>>>> theirs`); a merge only counts as resolved once they are gone.
 */
function hasConflictMarkers(text: string): boolean {
  let stage = 0
  for (const line of text.split('\n')) {
    if (stage === 0) {
      if (/^<{7} /.test(line)) stage = 1
    } else if (stage === 1) {
      if (/^={7}$/.test(line)) stage = 2
      else if (/^<{7} /.test(line)) stage = 1
    } else if (/^>{7} /.test(line)) {
      return true
    }
  }
  return false
}

/**
 * Paths left unmerged in the index by a merge that stopped on conflicts.
 *
 * isomorphic-git refuses to commit an index with unmerged entries, and a dry-run
 * commit is the public way to ask it: it throws `UnmergedPathsError` (which
 * carries the paths) before writing anything. Any other failure here — no HEAD
 * yet, empty index — is not about merge conflicts, so it reads as "none".
 */
async function unmergedPaths(
  fs: ReturnType<typeof makeOpfsFs>,
  dir: string,
  author: GitAuthor
): Promise<string[]> {
  try {
    await git.commit({ fs, dir, message: 'unmerged check', author, dryRun: true })
    return []
  } catch (error) {
    if (error instanceof git.Errors.UnmergedPathsError) {
      return (error as unknown as { data?: { filepaths?: string[] } }).data?.filepaths ?? []
    }
    return []
  }
}

/**
 * Paths that exist in `branch` but not in HEAD — exactly what merging that
 * branch adds to the working tree.
 *
 * `statusMatrix` cannot tell such a file from a file the user never committed:
 * both are `[0, 2, 0]` (and isomorphic-git writes no MERGE_HEAD to read). The
 * branch tree is what separates them, so the caller records the branch name
 * when the merge stops on conflicts.
 */
async function branchAddedPaths(
  fs: ReturnType<typeof makeOpfsFs>,
  dir: string,
  branch: string
): Promise<Set<string>> {
  try {
    const [headFiles, branchFiles] = await Promise.all([
      git.listFiles({ fs, dir, ref: 'HEAD' }),
      git.listFiles({ fs, dir, ref: branch }),
    ])
    const inHead = new Set(headFiles)
    return new Set(branchFiles.filter((path) => !inHead.has(path)))
  } catch {
    return new Set()
  }
}

export interface CommitResult {
  dir: string
  /** Commit sha, or null when the working tree already matched HEAD. */
  sha: string | null
  /** Files staged for this commit — empty when there was nothing to commit. */
  staged: string[]
  /** Set when there was nothing to commit; no commit was created. */
  nothingToCommit?: true
}

export function commitRepo(options: CommitOptions): Promise<CommitResult> {
  return withRepoLock(options.filesDir, options.dir, () => commitRepoLocked(options))
}

async function commitRepoLocked(options: CommitOptions): Promise<CommitResult> {
  const { fs, dir } = context(options)
  const author = options.author ?? DEFAULT_AUTHOR
  // Read the conflicted paths BEFORE staging: the staging pass calls `git.add`
  // on every tracked path, and that clears the unmerged flag — afterwards there
  // is nothing left to notice. The check also has to happen before staging (not
  // after) so a refused commit leaves the index unmerged, and the next attempt
  // is judged the same way.
  const conflicted = await unmergedPaths(fs, dir, author)
  // A merge is only resolved once the markers are gone: staging would happily
  // record a file that still holds `<<<<<<<` and record the conflict block as the
  // resolution. Send it back instead.
  const unresolved: string[] = []
  for (const path of conflicted) {
    try {
      const text = String(await fs.promises.readFile(`${dir}/${path}`, 'utf8'))
      if (hasConflictMarkers(text)) unresolved.push(path)
    } catch {
      // Gone from the working tree — deleting a conflicted file is a resolution.
    }
  }
  if (unresolved.length > 0) throw new git.Errors.UnmergedPathsError(unresolved)
  await stageTracked(fs, dir)
  // `git.commit` cheerfully writes an empty commit, so check the staged tree
  // against HEAD first. Read the matrix after staging: that also catches
  // changes staged by an earlier command (e.g. `add`, or a merge that left the
  // index ahead of HEAD) and conversations that end where they started. Rows
  // where HEAD and the index still agree — untracked files included — are not
  // part of the commit.
  const matrix = await git.statusMatrix({ fs, dir })
  const staged = matrix
    .filter(([, head, , stage]) => head !== stage)
    .map(([filepath]) => filepath)
    .sort()
  if (staged.length === 0) return { dir, sha: null, staged: [], nothingToCommit: true }

  // A commit that closes a merge needs both parents. isomorphic-git writes no
  // MERGE_HEAD, so the branch that came in sits in our own marker (written when
  // the merge stopped on conflicts); without this the resolution would look
  // like an ordinary commit on top of HEAD and the branch merged in would be
  // forgotten.
  const incomingBranch = await readMergeMarker(fs, dir)
  let mergeParent: string[] | undefined
  if (incomingBranch) {
    const own = await git.resolveRef({ fs, dir, ref: 'HEAD' }).catch(() => null)
    const incoming = await git.resolveRef({ fs, dir, ref: incomingBranch }).catch(() => null)
    if (own && incoming && own !== incoming) mergeParent = [own, incoming]
  }

  const sha = await git.commit({
    fs,
    dir,
    message: options.message,
    author,
    ...(mergeParent ? { parent: mergeParent } : {}),
  })
  if (incomingBranch) await removeMergeMarker(fs, dir)
  // The diff is now empty; a spill from an earlier truncated diff is stale.
  if (options.assetsDir) await clearFullDiff(makeOpfsFs(options.assetsDir), dir)
  return { dir, sha, staged }
}

export type FileStatus = 'added' | 'modified' | 'deleted' | 'untracked' | 'staged' | 'changed'

function classifyStatus(head: number, workdir: number, stage: number): FileStatus {
  if (head === 0 && workdir === 2 && stage === 0) return 'untracked'
  if (head === 0) return 'added'
  if (workdir === 0) return 'deleted'
  if (workdir === 2) return 'modified'
  if (stage === 2 || stage === 3) return 'staged'
  return 'changed'
}

export function statusRepo(options: GitRepoOptions) {
  return withRepoLock(options.filesDir, options.dir, () => statusRepoLocked(options))
}

async function statusRepoLocked(options: GitRepoOptions) {
  const { fs, dir } = context(options)
  const branch = (await git.currentBranch({ fs, dir })) ?? null
  const matrix = await git.statusMatrix({ fs, dir })
  const files = matrix
    .filter(([, head, workdir, stage]) => !(head === 1 && workdir === 1 && stage === 1))
    .map(([filepath, head, workdir, stage]) => ({
      path: filepath,
      status: classifyStatus(head, workdir, stage),
    }))
  return { dir, branch, clean: files.length === 0, files }
}

export interface LogOptions extends GitRepoOptions {
  limit?: number
  file?: string
}

export function logRepo(options: LogOptions) {
  return withRepoLock(options.filesDir, options.dir, () => logRepoLocked(options))
}

async function logRepoLocked(options: LogOptions) {
  const { fs, dir } = context(options)
  let commits: Awaited<ReturnType<typeof git.log>>
  try {
    commits = await git.log({
      fs,
      dir,
      depth: options.limit ?? 20,
      ...(options.file ? { filepath: options.file } : {}),
    })
  } catch (error) {
    // A branch with no commits yet has no ref to walk. Every other NotFound
    // (a bad repo dir, a missing ref) should still surface.
    if (error instanceof git.Errors.NotFoundError) {
      const head = await git.resolveRef({ fs, dir, ref: 'HEAD' }).catch(() => null)
      if (head === null) return { dir, commits: [] }
    }
    throw error
  }
  return {
    dir,
    commits: commits.map((entry) => ({
      sha: entry.oid,
      message: entry.commit.message.trim(),
      author: entry.commit.author.name,
      email: entry.commit.author.email,
      date: new Date(entry.commit.author.timestamp * 1000).toISOString(),
      // Git prints these next to a merge (`Merge: a1b2c3d 4e5f6a7`): one id for
      // an ordinary commit, two for a merge, none for the root commit.
      parents: [...(entry.commit.parent ?? [])],
    })),
  }
}

// ---------------------------------------------------------------------------
// branch / merge / undo / diff
// ---------------------------------------------------------------------------

export interface BranchOptions extends GitRepoOptions {
  name?: string
}

export function branchRepo(options: BranchOptions) {
  return withRepoLock(options.filesDir, options.dir, () => branchRepoLocked(options))
}

async function branchRepoLocked(options: BranchOptions) {
  const { fs, dir } = context(options)
  if (options.name) {
    await git.branch({ fs, dir, ref: options.name })
    return { dir, created: options.name }
  }
  const branches = await git.listBranches({ fs, dir })
  const current = (await git.currentBranch({ fs, dir })) ?? null
  return { dir, current, branches }
}

export interface CheckoutOptions extends GitRepoOptions {
  /** Branch to switch to. */
  branch: string
  /** Create the branch at the current commit first. */
  create?: boolean
  /** Overwrite uncommitted changes instead of refusing. Destructive. */
  force?: boolean
}

export interface CheckoutResult {
  dir: string
  /** Branch HEAD points at now. */
  branch: string
  /** Branch HEAD pointed at before, or null for a detached HEAD. */
  previous: string | null
  /** Set when the branch was created here. */
  created?: true
  /** Uncommitted changes `force` overwrote — only reported with `force`. */
  discarded?: string[]
}

export function checkoutRepo(options: CheckoutOptions): Promise<CheckoutResult> {
  return withRepoLock(options.filesDir, options.dir, () => checkoutRepoLocked(options))
}

/**
 * Uncommitted paths a switch to `branch` would destroy.
 *
 * isomorphic-git's own conflict check only looks at a path when the working tree
 * differs from the index, so an edit that was *staged* (index and working tree
 * agree, both differ from the target) is overwritten — or, for a staged new file
 * missing from the target, deleted — without a word. Ask the question directly
 * instead: a dirty path survives only when the target already holds its content.
 */
async function checkoutLosses(
  fs: ReturnType<typeof makeOpfsFs>,
  dir: string,
  branch: string
): Promise<string[]> {
  const dirty = new Set<string>()
  for (const [filepath, head, workdir, stage] of await git.statusMatrix({ fs, dir })) {
    if (head === 1 && workdir === 1 && stage === 1) continue
    // A file that was never added is left where it is by any checkout.
    if (head === 0 && stage === 0) continue
    dirty.add(filepath)
  }
  if (dirty.size === 0) return []

  const lost = new Set<string>()
  await git.walk({
    fs,
    dir,
    trees: [git.TREE({ ref: branch }), git.STAGE(), git.WORKDIR()],
    map: async (filepath, entries) => {
      if (!dirty.has(filepath)) return undefined
      const [target, stage, work] = entries
      const oidOf = async (entry: typeof target): Promise<string | null> =>
        entry && (await entry.type()) === 'blob' ? entry.oid() : null
      const targetOid = await oidOf(target)
      const stageOid = await oidOf(stage)
      const workOid = await oidOf(work)
      if (targetOid !== null && stageOid === targetOid) return undefined
      if (targetOid !== null && workOid === targetOid) return undefined
      if (targetOid === null && workOid === null) return undefined
      lost.add(filepath)
      return undefined
    },
  })
  return [...lost].sort()
}

async function checkoutRepoLocked(options: CheckoutOptions): Promise<CheckoutResult> {
  const { fs, dir } = context(options)
  const branch = options.branch
  const previous = (await git.currentBranch({ fs, dir })) ?? null
  // A merge stopped on conflicts leaves unmerged entries in the index; switching
  // away would carry them onto the other branch. Send the caller back to finish
  // or abort the merge first.
  if ((await unmergedPaths(fs, dir, options.author ?? DEFAULT_AUTHOR)).length > 0) {
    throw new Error(
      'A merge is still in progress — commit the resolution, or run merge with abort: true, before switching branches'
    )
  }
  const branches = await git.listBranches({ fs, dir })
  const exists = branches.includes(branch)
  if (!exists && !options.create) {
    throw new Error(
      `Branch "${branch}" does not exist — pass create: true to create it at the current commit, or list branches with the branch command`
    )
  }
  if (exists && options.create) {
    throw new git.Errors.AlreadyExistsError('branch', branch, false)
  }
  if (!exists) {
    // A new branch starts at HEAD, so the working tree already matches it and
    // only HEAD has to move.
    await git.branch({ fs, dir, ref: branch, checkout: true })
    return { dir, branch, previous, created: true }
  }
  // Work out what the switch would destroy before touching anything: `force`
  // overwrites it, otherwise the caller has to commit or discard it first.
  const losses = await checkoutLosses(fs, dir, branch)
  if (losses.length > 0 && !options.force) {
    throw new git.Errors.CheckoutConflictError(losses)
  }
  let discarded: string[] | undefined
  if (options.force) {
    discarded = losses
  }
  await git.checkout({ fs, dir, ref: branch, force: Boolean(options.force) })
  // A spilled full diff described the branch we just left.
  if (options.assetsDir) await clearFullDiff(makeOpfsFs(options.assetsDir), dir)
  return { dir, branch, previous, ...(discarded ? { discarded } : {}) }
}

export interface MergeOptions extends GitRepoOptions {
  branch: string
  abortOnConflict?: boolean
}

export function mergeRepo(options: MergeOptions) {
  return withRepoLock(options.filesDir, options.dir, () => mergeRepoLocked(options))
}

/**
 * Split what is dirty in the working tree into tracked edits and files git
 * never saw. `statusMatrix` rows: `[path, head, workdir, stage]`, where a row
 * is clean only as `1,1,1`, and `head 0 / stage 0` means untracked.
 */
async function dirtyWorktreePaths(
  fs: ReturnType<typeof makeOpfsFs>,
  dir: string
): Promise<{ tracked: string[]; untracked: string[] }> {
  const tracked: string[] = []
  const untracked: string[] = []
  for (const [filepath, head, workdir, stage] of await git.statusMatrix({ fs, dir })) {
    if (head === 1 && workdir === 1 && stage === 1) continue
    if (head === 0 && stage === 0) {
      untracked.push(filepath)
      continue
    }
    tracked.push(filepath)
  }
  return { tracked: tracked.sort(), untracked: untracked.sort() }
}

/**
 * Rebuild the index (and the deletions) a conflicted merge left behind.
 *
 * With `abortOnConflict: false` isomorphic-git writes the merged content into
 * the working tree but updates the index only for the conflicted paths and for
 * files both branches changed: a file the incoming branch added stays untracked,
 * one it deleted stays on disk and in the index, and a file only it changed has
 * the new content on disk with the old blob the index still points at. Left
 * like that, the resolution commit would record only the resolved conflicts.
 */
async function stageMergeResult(
  fs: ReturnType<typeof makeOpfsFs>,
  dir: string,
  branch: string,
  author: GitAuthor
): Promise<void> {
  const unmerged = new Set(await unmergedPaths(fs, dir, author))
  const [ours, theirs] = await Promise.all([
    git.listFiles({ fs, dir, ref: 'HEAD' }),
    git.listFiles({ fs, dir, ref: branch }),
  ])
  const inTheirs = new Set(theirs)

  // Deleted by the incoming branch: the merge leaves the file on disk.
  for (const filepath of ours) {
    if (inTheirs.has(filepath) || unmerged.has(filepath)) continue
    await git.remove({ fs, dir, filepath }).catch(() => {})
    await fs.promises.unlink(`${dir}/${filepath}`).catch(() => {})
  }
  // Added or changed by the incoming branch: content is there, the index is not.
  for (const [filepath, head, workdir, stage] of await git.statusMatrix({ fs, dir })) {
    if (unmerged.has(filepath)) continue
    if (head === 1 && workdir === 1 && stage === 1) continue
    if (head === 0 && stage === 0 && !inTheirs.has(filepath)) continue
    if (workdir === 0) {
      await git.remove({ fs, dir, filepath }).catch(() => {})
      continue
    }
    await git.add({ fs, dir, filepath }).catch(() => {})
  }
}

async function mergeRepoLocked(options: MergeOptions) {
  const { fs, dir } = context(options)
  const author = options.author ?? DEFAULT_AUTHOR
  const ours = await git.currentBranch({ fs, dir })
  if (!ours) throw new Error('Not on a branch — cannot merge')
  if ((await unmergedPaths(fs, dir, author)).length > 0) {
    throw new Error(
      'A merge is still in progress — commit the resolution, or run merge with abort: true, before merging again'
    )
  }
  // isomorphic-git's merge rewrites the working tree (see the checkout below)
  // without looking at what is in it: anything uncommitted the merge writes
  // over would be gone. Refuse that up front.
  const { tracked, untracked } = await dirtyWorktreePaths(fs, dir)
  const incoming = await branchAddedPaths(fs, dir, options.branch)
  const blocked = [
    ...new Set([...tracked, ...untracked.filter((filepath) => incoming.has(filepath))]),
  ].sort()
  if (blocked.length > 0) throw new DirtyWorktreeError(blocked)
  // A conflict comes out of here as a thrown MergeConflictError (isomorphic-git
  // throws the object mergeTree returns), which the tool layer maps to
  // MERGE_CONFLICT. The regression test pins that down.
  let merged: { oid?: string; fastForward?: boolean; alreadyMerged?: boolean }
  try {
    merged = (await git.merge({
      fs,
      dir,
      ours,
      theirs: options.branch,
      author,
      abortOnConflict: options.abortOnConflict !== false,
    })) as { oid?: string; fastForward?: boolean; alreadyMerged?: boolean }
  } catch (error) {
    // Remember which branch came in: when the merge stops on conflicts, the
    // working tree holds files from it that look untracked to statusMatrix.
    // `abortMergeRepo` needs the branch name to tell them apart from files the
    // user never committed.
    if (options.abortOnConflict === false) {
      await writeMergeMarker(fs, dir, options.branch)
      await stageMergeResult(fs, dir, options.branch, author)
    }
    throw error
  }
  // isomorphic-git's merge stops at the ref: a fast-forward only moves the
  // branch, and a merge commit is written from the merged tree without ever
  // touching the index or the working tree. Check the branch out again to make
  // the files match — the tree is clean, so nothing is overwritten.
  await git.checkout({ fs, dir, ref: ours, force: true })
  if (options.assetsDir) await clearFullDiff(makeOpfsFs(options.assetsDir), dir)
  return {
    dir,
    ours,
    theirs: options.branch,
    sha: merged.oid ?? null,
    fastForward: merged.fastForward === true,
  }
}

/** Name of the file under .git that records the branch being merged, if any. */
const MERGE_MARKER = 'CW_INCOMING_BRANCH'

async function writeMergeMarker(
  fs: ReturnType<typeof makeOpfsFs>,
  dir: string,
  branch: string
): Promise<void> {
  try {
    await fs.promises.writeFile(`${dir}/.git/${MERGE_MARKER}`, branch)
  } catch {
    // Best effort: abortMergeRepo then falls back to the index-only rule.
  }
}

async function readMergeMarker(
  fs: ReturnType<typeof makeOpfsFs>,
  dir: string
): Promise<string | null> {
  try {
    const value = await fs.promises.readFile(`${dir}/.git/${MERGE_MARKER}`, 'utf8')
    return typeof value === 'string' && value.length > 0 ? value : null
  } catch {
    return null
  }
}

async function removeMergeMarker(fs: ReturnType<typeof makeOpfsFs>, dir: string): Promise<void> {
  try {
    await fs.promises.unlink(`${dir}/.git/${MERGE_MARKER}`)
  } catch {
    // Already gone.
  }
}

export interface AbortMergeResult {
  dir: string
  /** False when no merge was in progress, so nothing was touched. */
  aborted: boolean
  /**
   * Paths the abort put back to their HEAD state (or removed, when HEAD has
   * none): the conflicted files plus anything else the merge had written —
   * everything whose content in the working tree changed, as `git merge
   * --abort` leaves it.
   */
  restored: string[]
}

/**
 * Undo a merge that stopped on conflicts, leaving the repository as it was
 * before the merge. Returns `aborted: false` instead of throwing when there is
 * nothing to undo — asking twice is not an error.
 *
 * Like `git merge --abort`, this throws away every working-tree change relative
 * to HEAD, not only the conflicted hunk — `restored` lists the paths that were
 * touched so the caller can say so. Files git does not track at all (never in
 * the index) are left alone, as with the real command.
 */
export function abortMergeRepo(options: GitRepoOptions): Promise<AbortMergeResult> {
  return withRepoLock(options.filesDir, options.dir, () => abortMergeRepoLocked(options))
}

async function abortMergeRepoLocked(options: GitRepoOptions): Promise<AbortMergeResult> {
  const { fs, dir } = context(options)
  const conflicted = await unmergedPaths(fs, dir, options.author ?? DEFAULT_AUTHOR)
  if (conflicted.length === 0) {
    return { dir, aborted: false, restored: [] }
  }
  // What the working tree looked like before the abort: `git.abortMerge`
  // resets more than the conflicted paths, and a file it puts back that way
  // still belongs in `restored`.
  const dirtyBefore = new Set(
    (await git.statusMatrix({ fs, dir }))
      .filter(([, head, workdir, stage]) => !(head === 1 && workdir === 1 && stage === 1))
      .map(([filepath]) => filepath as string)
  )
  // Remember what the incoming branch brought in: a path that exists only
  // there was written into the working tree by this merge and must go, while
  // a path in no tree is the user's own uncommitted file and must survive.
  const branch = await readMergeMarker(fs, dir)
  const incoming = branch ? await branchAddedPaths(fs, dir, branch) : new Set<string>()
  // Resets the conflicted paths in both the index and the working tree.
  await git.abortMerge({ fs, dir })
  // `git.abortMerge` only touches conflicted paths, so files the merge wrote
  // cleanly would stay half-merged behind it. Put those back as well: restore
  // what HEAD has, drop what the merge added.
  const matrix = await git.statusMatrix({ fs, dir })
  const dirty = matrix
    .filter(([, head, workdir, stage]) => !(head === 1 && workdir === 1 && stage === 1))
    .map(([filepath, head, , stage]) => ({
      filepath: filepath as string,
      inHead: head !== 0,
      // Untracked files (`git status` "??") are in no index at all: stage 0.
      // Drop only what is staged or came from the merge branch.
      drop: head === 0 && (stage !== 0 || incoming.has(filepath as string)),
    }))
  const restore = dirty.filter((file) => file.inHead).map((file) => file.filepath)
  const drop = dirty.filter((file) => !file.inHead && file.drop).map((file) => file.filepath)
  // Paths that were dirty before the abort and are clean now: `git.abortMerge`
  // put them back itself, so the scan above no longer sees them.
  const resetByAbort = [...dirtyBefore].filter(
    (filepath) => !dirty.some((file) => file.filepath === filepath)
  )
  if (restore.length > 0) {
    await git.checkout({ fs, dir, ref: 'HEAD', force: true, filepaths: restore })
  }
  for (const filepath of drop) {
    // The merge may have staged it (`stageMergeResult`), so clear the index too.
    await git.remove({ fs, dir, filepath }).catch(() => {})
    try {
      await fs.promises.unlink(`${dir}/${filepath}`)
    } catch {
      // Already gone — nothing to drop.
    }
  }
  await removeMergeMarker(fs, dir)
  // Conflicted paths (and whatever else `git.abortMerge` reset itself) are not
  // in `restore`/`drop`; add them so the list names every path whose content in
  // the working tree changed.
  return {
    dir,
    aborted: true,
    restored: [...new Set([...conflicted, ...resetByAbort, ...restore, ...drop])].sort(),
  }
}

export interface UndoOptions extends GitRepoOptions {
  /** Commit to move the branch to. Defaults to HEAD~1. */
  commit?: string
  /** `soft` moves the branch only; `hard` also resets the working tree. */
  mode?: 'soft' | 'hard'
}

export function undoRepo(options: UndoOptions) {
  return withRepoLock(options.filesDir, options.dir, () => undoRepoLocked(options))
}

async function undoRepoLocked(options: UndoOptions) {
  const { fs, dir } = context(options)
  const branch = await git.currentBranch({ fs, dir })
  if (!branch) throw new Error('Not on a branch — cannot undo')
  let target = options.commit
  if (!target) {
    const commits = await git.log({ fs, dir, depth: 2 })
    target = commits[1]?.oid
    if (!target) throw new Error('No previous commit to undo to')
  }
  // `commit` is caller input and writeRef stores it verbatim: a name like
  // `HEAD~1` would be written into refs/heads/<branch> and every later command
  // would fail reading that ref. Accept only a commit id that resolves here.
  const targetOid = await git.expandOid({ fs, dir, oid: target }).catch(() => null)
  if (!targetOid) {
    throw new Error(
      `undo: "${target}" is not a commit in this repository — pass a commit id from log`
    )
  }
  await git.writeRef({ fs, dir, ref: `refs/heads/${branch}`, value: targetOid, force: true })
  if (options.mode === 'hard') {
    await git.checkout({ fs, dir, ref: branch, force: true })
  }
  return { dir, branch, commit: targetOid, mode: options.mode ?? 'soft' }
}

export interface DiffOptions extends GitRepoOptions {
  /** Compare HEAD against the index — what the next commit would record (`git diff --staged`). */
  staged?: boolean
  /**
   * Commit to compare from. Defaults to HEAD when `to` or `staged` is given,
   * and to the index otherwise.
   */
  from?: string
  /** Commit to compare to. Omit to compare against the working tree. */
  to?: string
  file?: string
  /** Lines of context around each change. Defaults to 3. */
  context?: number
  /** Characters of patch text to return. Defaults to 30000, capped at 150000. */
  maxChars?: number
}

/** Why a changed file came back without a patch. */
export type DiffNoPatchReason = 'binary' | 'too_large' | 'budget_exhausted'

export interface DiffFile {
  path: string
  status: 'added' | 'deleted' | 'modified'
  /** Unified diff (`---`/`+++` plus `@@` hunks), for text files within the output budget. */
  patch?: string
  /** The patch above was cut off at the per-call output budget. */
  patchTruncated?: true
  /** Set when no patch could be produced for this file. */
  noPatch?: DiffNoPatchReason
}

export interface DiffResult {
  dir: string
  /** `INDEX` for the default (unstaged) diff, otherwise the commit given or HEAD. */
  from: string
  /** `INDEX` with `staged`, otherwise the commit given; null when a working tree is involved. */
  to: string | null
  files: DiffFile[]
  /**
   * Workspace-relative path of the full diff, written only when some patch had
   * to be cut. Kept outside the repository so git never sees it; overwritten
   * by the next diff and removed as soon as a diff fits or a commit is made.
   */
  fullDiffPath?: string
  /** The spill file itself hit its size cap. */
  fullDiffTruncated?: true
}

/**
 * Git's own binary probe: a NUL byte within the first 8000 bytes means binary
 * (`buffer_is_binary` in git's xdiff-interface). The extension is never used.
 */
const BINARY_PROBE_BYTES = 8000
/**
 * Git stops diffing a file above `core.bigFileThreshold` (512 MiB by default) —
 * far too generous for a browser tab, where the whole blob has to be decoded and
 * run through the diff in memory. Cut off at 1 MiB instead and say so.
 */
const MAX_PATCH_SOURCE_BYTES = 1024 * 1024
/**
 * Total patch text one `diff` call returns by default. 30k characters is the
 * shell-tool output cap in mainstream coding agents (Claude Code's
 * BASH_MAX_OUTPUT_LENGTH defaults to 30000), so a diff never eats more of the
 * model's context than a command's output would.
 */
const DEFAULT_MAX_PATCH_CHARS = 30_000
/**
 * Callers may ask for more with `maxChars`, up to the same 150k ceiling Claude
 * Code allows BASH_MAX_OUTPUT_LENGTH to be raised to.
 */
const MAX_PATCH_CHARS_CEILING = 150_000
/** Below this much budget left, a truncated patch is not worth emitting. */
const MIN_TRUNCATED_PATCH_CHARS = 200
/**
 * Folder inside the workspace assets directory holding spilled diffs. Assets
 * live outside every repository, so git never sees these files, and they are
 * ordinary assets the agent can read, search and delete as `vfs://assets/...`.
 * One file per repo — every diff overwrites or removes it.
 */
const SPILL_DIR = 'git-diffs'
/** How the agent addresses the spill. */
const SPILL_VFS_PREFIX = `vfs://assets/${SPILL_DIR}`
/** Cap on the spill file so a huge diff cannot eat the OPFS quota. */
const MAX_FULL_DIFF_CHARS = 5_000_000

const NO_BYTES = new Uint8Array(0)

/** Decode blob bytes as UTF-8, or null when they look like binary content. */
function decodePatchText(bytes: Uint8Array): string | null {
  const probe = bytes.subarray(0, Math.min(bytes.length, BINARY_PROBE_BYTES))
  for (let index = 0; index < probe.length; index += 1) {
    if (probe[index] === 0) return null
  }
  return new TextDecoder('utf-8').decode(bytes)
}

/** Default 30k, callers may raise it up to the 150k ceiling. */
function resolvePatchBudget(maxChars: number | undefined): number {
  if (maxChars === undefined || !Number.isFinite(maxChars)) return DEFAULT_MAX_PATCH_CHARS
  return Math.min(Math.max(Math.floor(maxChars), 1), MAX_PATCH_CHARS_CEILING)
}

/** Cut a patch at a line boundary so it fits in `limit` characters. */
function truncatePatch(patch: string, limit: number): { text: string; omitted: number } {
  if (patch.length <= limit) return { text: patch, omitted: 0 }
  const cut = patch.lastIndexOf('\n', limit)
  const head = cut > 0 ? patch.slice(0, cut + 1) : patch.slice(0, limit)
  const omitted = patch.length - head.length
  return { text: `${head}... (patch truncated: ${omitted} characters omitted)\n`, omitted }
}

/** Path of the spilled diff for `dir`, both inside assets and agent-facing. */
function fullDiffFileFor(dir: string): string {
  return `${SPILL_DIR}/${dir}.patch`
}
function fullDiffPathFor(dir: string): string {
  return `${SPILL_VFS_PREFIX}/${dir}.patch`
}

/** Create every missing directory along `path`, ignoring ones that exist. */
async function ensureDirectories(fs: ReturnType<typeof makeOpfsFs>, path: string): Promise<void> {
  let current = ''
  for (const segment of path.split('/')) {
    current = current ? `${current}/${segment}` : segment
    try {
      await fs.promises.mkdir(current)
    } catch (error) {
      if ((error as { code?: string }).code !== 'EEXIST') throw error
    }
  }
}

/**
 * Drop the spill from an earlier truncated diff, if there is one. Called when
 * a diff no longer needs it and when a commit is made, so the file only lives
 * for as long as an uncommitted diff is being inspected.
 */
async function clearFullDiff(assetsFs: ReturnType<typeof makeOpfsFs>, dir: string): Promise<void> {
  try {
    await assetsFs.promises.unlink(fullDiffFileFor(dir))
  } catch {
    // Nothing spilled — the usual case.
    return
  }
  // The folder is shared by every repo, so only drop it while empty.
  try {
    await assetsFs.promises.rmdir(SPILL_DIR)
  } catch {
    // Other repos still have a spill there.
  }
}

/** Unified diff of one file, with `/dev/null` on whichever side does not exist. */
function buildUnifiedPatch(
  filepath: string,
  status: DiffFile['status'],
  before: string,
  after: string,
  contextLines: number
): string {
  const oldName = status === 'added' ? '/dev/null' : `a/${filepath}`
  const newName = status === 'deleted' ? '/dev/null' : `b/${filepath}`
  const patch = structuredPatch(oldName, newName, before, after, undefined, undefined, {
    context: contextLines,
  })
  if (!patch.hunks.length) return ''
  return formatPatch(patch, FILE_HEADERS_ONLY)
}

/**
 * `.gitignore` coverage for a repository path, using git's own rules (root and
 * nested `.gitignore` plus `.git/info/exclude`). Fails open the way the agent
 * read gate does: when the rules cannot be read at all, the path is not treated
 * as ignored.
 */
async function isIgnoredPath(
  fs: ReturnType<typeof makeOpfsFs>,
  dir: string,
  filepath: string
): Promise<boolean> {
  try {
    return await git.isIgnored({ fs, dir, filepath })
  } catch {
    return false
  }
}

export function diffRepo(options: DiffOptions): Promise<DiffResult> {
  return withRepoLock(options.filesDir, options.dir, () => diffRepoLocked(options))
}

/**
 * Content of one walk entry. `TREE()` and `WORKDIR()` entries bring theirs
 * along; a `STAGE()` entry carries only the oid, so the blob is read out of the
 * object store — where `add` already put it.
 */
async function entryContent(
  fs: ReturnType<typeof makeOpfsFs>,
  dir: string,
  entry: { content: () => Promise<Uint8Array | void> },
  oid: string | undefined
): Promise<Uint8Array> {
  const content = await entry.content()
  if (content) return content
  if (oid) {
    try {
      return (await git.readBlob({ fs, dir, oid })).blob
    } catch {
      // The index points at an object that is not in the store — report the
      // side as empty rather than failing the whole diff.
    }
  }
  return NO_BYTES
}

async function diffRepoLocked(options: DiffOptions): Promise<DiffResult> {
  const { fs, dir } = context(options)
  const assetsFs = options.assetsDir ? makeOpfsFs(options.assetsDir) : null
  const contextLines = options.context ?? 3
  const budget = resolvePatchBudget(options.maxChars)
  // The same three comparisons git itself offers: nothing named is the index
  // against the working tree (unstaged changes), `staged` is HEAD against the
  // index (what a commit would record), a commit is that commit against the
  // working tree, and `from` + `to` compares two commits.
  const staged = options.staged === true
  const from = options.from ?? (staged || options.to ? 'HEAD' : 'INDEX')
  const trees = options.to
    ? [git.TREE({ ref: from }), git.TREE({ ref: options.to })]
    : staged
      ? [git.TREE({ ref: from }), git.STAGE()]
      : options.from
        ? [git.TREE({ ref: options.from }), git.WORKDIR()]
        : [git.STAGE(), git.WORKDIR()]
  // A walk over the working tree also sees files git knows nothing about.
  // `git diff` never lists untracked files — `status` does — so drop the paths
  // that are not in the index.
  const trackedInIndex =
    !options.to && !staged
      ? new Set(
          (await git.statusMatrix({ fs, dir }))
            .filter(([, , , stage]) => stage !== 0)
            .map(([filepath]) => filepath as string)
        )
      : null
  const files: DiffFile[] = []
  let patchChars = 0
  let fullDiff = ''
  let fullDiffTruncated = false

  // Naming an ignored file is refused outright — returning an empty diff would
  // read as "nothing changed".
  if (options.file && (await isIgnoredPath(fs, dir, options.file))) {
    throw new GitignoredFileError(options.file)
  }

  await git.walk({
    fs,
    dir,
    trees,
    map: async (filepath, entries) => {
      if (filepath === '.') return undefined
      // WORKDIR() walks everything on disk, including the repository itself.
      if (filepath === '.git' || filepath.startsWith('.git/')) return undefined
      // A diff carries file contents, so it is subject to the same rule as
      // `read`: files covered by `.gitignore` are left out, tracked or not.
      if (await isIgnoredPath(fs, dir, filepath)) return undefined
      if (trackedInIndex && !trackedInIndex.has(filepath)) return undefined
      if (options.file && filepath !== options.file) return undefined
      const [before, after] = entries
      // Directories have no content, and a tree oid never matches the walking
      // tree's directory entry, so only blobs are files worth reporting.
      const beforeEntry = before && (await before.type()) === 'blob' ? before : null
      const afterEntry = after && (await after.type()) === 'blob' ? after : null
      if (!beforeEntry && !afterEntry) return undefined
      const beforeOid = beforeEntry ? await beforeEntry.oid() : undefined
      const afterOid = afterEntry ? await afterEntry.oid() : undefined
      if (beforeOid && beforeOid === afterOid) return undefined

      const file: DiffFile = {
        path: filepath,
        status: !beforeEntry ? 'added' : !afterEntry ? 'deleted' : 'modified',
      }
      files.push(file)

      // Every changed text file is diffed even once the output budget is gone,
      // because the spill file has to hold the whole diff anyway.
      const beforeBytes = beforeEntry
        ? await entryContent(fs, dir, beforeEntry, beforeOid)
        : NO_BYTES
      const afterBytes = afterEntry ? await entryContent(fs, dir, afterEntry, afterOid) : NO_BYTES
      if (
        beforeBytes.length > MAX_PATCH_SOURCE_BYTES ||
        afterBytes.length > MAX_PATCH_SOURCE_BYTES
      ) {
        file.noPatch = 'too_large'
        return undefined
      }
      const beforeText = decodePatchText(beforeBytes)
      const afterText = decodePatchText(afterBytes)
      if (beforeText === null || afterText === null) {
        file.noPatch = 'binary'
        return undefined
      }
      const patch = buildUnifiedPatch(filepath, file.status, beforeText, afterText, contextLines)
      if (!patch) return undefined
      // The spill always holds every patch in full, so the agent can page
      // through what the returned patches had to leave out.
      if (!fullDiffTruncated) {
        if (fullDiff.length + patch.length > MAX_FULL_DIFF_CHARS) {
          fullDiff += patch.slice(0, Math.max(0, MAX_FULL_DIFF_CHARS - fullDiff.length))
          fullDiffTruncated = true
        } else {
          fullDiff += patch
        }
      }
      const remaining = budget - patchChars
      if (remaining > 0 && patch.length <= remaining) {
        patchChars += patch.length
        file.patch = patch
        return undefined
      }
      if (remaining < MIN_TRUNCATED_PATCH_CHARS) {
        file.noPatch = 'budget_exhausted'
        return undefined
      }
      // Whatever is left goes to this file, cut at a line boundary, and the
      // rest of the walk reports status only — a partial diff is still useful,
      // and the budget stays a hard cap.
      file.patch = truncatePatch(patch, remaining).text
      file.patchTruncated = true
      patchChars = budget
      return undefined
    },
  })

  const fullDiffPath = fullDiffPathFor(dir)
  const needsSpill = files.some(
    (file) => file.patchTruncated || file.noPatch === 'budget_exhausted'
  )
  if (needsSpill && assetsFs) {
    const body = fullDiffTruncated
      ? `${fullDiff}\n... (full diff truncated at ${MAX_FULL_DIFF_CHARS} characters)\n`
      : fullDiff
    await ensureDirectories(assetsFs, SPILL_DIR)
    await assetsFs.promises.writeFile(fullDiffFileFor(dir), new TextEncoder().encode(body))
  } else if (assetsFs) {
    // A previous diff may have left a spill behind; drop it as soon as a diff
    // fits, so the file only exists while it is actually needed.
    await clearFullDiff(assetsFs, dir)
  }

  return {
    dir,
    from,
    to: options.to ?? (staged ? 'INDEX' : null),
    files,
    ...(needsSpill && assetsFs ? { fullDiffPath } : {}),
    ...(needsSpill && assetsFs && fullDiffTruncated ? { fullDiffTruncated: true as const } : {}),
  }
}
