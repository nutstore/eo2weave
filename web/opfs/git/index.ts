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
    http: makeGitHttp({ authorization: ref.authorization }),
  }
}

/** Build the Authorization header value for a bearer token. */
export function authorizationFromToken(token?: string): string | undefined {
  if (!token) return undefined
  const trimmed = token.trim()
  if (!trimmed) return undefined
  return /^Bearer\s+/i.test(trimmed) ? trimmed : `Bearer ${trimmed}`
}

/**
 * Check that `dir` is a usable clone target.
 *
 * Returns true when the directory already existed (and was empty), false when
 * nothing is there yet. Throws for anything that must not be written into: a
 * non-empty directory, and — the reason for the second probe — an existing
 * *file* with that name. `getDirectoryHandle` reports a file as a
 * TypeMismatchError, and treating that like "missing" would let the failure
 * cleanup below delete the user's file.
 */
async function assertTargetEmpty(filesDir: FileSystemDirectoryHandle, dir: string): Promise<boolean> {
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
    return true
  }
  try {
    await filesDir.getFileHandle(dir)
  } catch {
    // Nothing by that name — the clone may create the directory.
    return false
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

export async function initRepo(options: InitOptions) {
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

export async function cloneRepo(options: CloneOptions) {
  const { fs, http, dir } = context(options)
  const existedBefore = await assertTargetEmpty(options.filesDir, dir)
  try {
    await git.clone({
      fs,
      http,
      dir,
      url: options.url,
      ...(options.depth ? { depth: options.depth, singleBranch: true } : {}),
    })
  } catch (error) {
    // A failed clone (bad URL, auth, network) leaves a half-written directory
    // behind. Remove it when this call created it, so a failed attempt does
    // not leave an empty ghost folder in the OPFS tree.
    if (!existedBefore) {
      try {
        await options.filesDir.removeEntry(dir, { recursive: true })
      } catch {
        /* best-effort */
      }
    }
    throw error
  }
  const branch = await git.currentBranch({ fs, dir })
  return { dir, url: options.url, branch: branch ?? null }
}

export interface PullOptions extends GitRepoOptions {
  ffOnly?: boolean
}

export async function pullRepo(options: PullOptions) {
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

export async function pushRepo(options: PushOptions) {
  const { fs, http, dir } = context(options)
  const branch = options.branch ?? (await git.currentBranch({ fs, dir })) ?? 'main'
  await assertHasRemote(fs, dir)
  await git.push({ fs, http, dir, remote: 'origin', ref: branch, force: Boolean(options.force) })
  return { dir, branch }
}

// ---------------------------------------------------------------------------
// commit / status / log
// ---------------------------------------------------------------------------

/**
 * Stage the whole working tree.
 *
 * `git.add` cannot handle a deleted file (it throws NotFoundError), so files
 * missing from the working tree go through `git.remove` instead. Doing it this
 * way round also keeps the index in sync when a file was staged and then
 * deleted.
 */
async function stageAll(fs: ReturnType<typeof makeOpfsFs>, dir: string): Promise<string[]> {
  const matrix = await git.statusMatrix({ fs, dir })
  const staged: string[] = []
  for (const [filepath, head, workdir, stage] of matrix) {
    if (head === 1 && workdir === 1 && stage === 1) continue
    if (workdir === 0) {
      if (head === 1) {
        await git.remove({ fs, dir, filepath })
        staged.push(filepath)
      }
      continue
    }
    await git.add({ fs, dir, filepath })
    staged.push(filepath)
  }
  return staged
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

export interface CommitResult {
  dir: string
  /** Commit sha, or null when the working tree already matched HEAD. */
  sha: string | null
  /** Files staged for this commit — empty when there was nothing to commit. */
  staged: string[]
  /** Set when there was nothing to commit; no commit was created. */
  nothingToCommit?: true
}

export async function commitRepo(options: CommitOptions): Promise<CommitResult> {
  const { fs, dir } = context(options)
  const author = options.author ?? DEFAULT_AUTHOR
  // Read the conflicted paths BEFORE staging: `stageAll` calls `git.add` on
  // every path, and that clears the unmerged flag — afterwards there is nothing
  // left to notice. The check also has to happen before staging (not after) so a
  // refused commit leaves the index unmerged, and the next attempt is judged the
  // same way.
  const conflicted = await unmergedPaths(fs, dir, author)
  // A merge is only resolved once the markers are gone: `stageAll` would
  // happily stage a file that still holds `<<<<<<<` and record the conflict
  // block as the resolution. Send it back instead.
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
  const staged = await stageAll(fs, dir)
  // `git.commit` cheerfully writes an empty commit, so check the staged tree
  // against HEAD first. Read the matrix after staging: that also catches
  // changes staged by an earlier command (e.g. a merge that left the index
  // ahead of HEAD) and conversations that end where they started.
  const matrix = await git.statusMatrix({ fs, dir })
  const changed = matrix.some(
    ([, head, workdir, stage]) => head !== 1 || workdir !== 1 || stage !== 1
  )
  if (!changed) return { dir, sha: null, staged: [], nothingToCommit: true }

  const sha = await git.commit({
    fs,
    dir,
    message: options.message,
    author,
  })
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

export async function statusRepo(options: GitRepoOptions) {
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

export async function logRepo(options: LogOptions) {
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
    })),
  }
}

// ---------------------------------------------------------------------------
// branch / merge / undo / diff
// ---------------------------------------------------------------------------

export interface BranchOptions extends GitRepoOptions {
  name?: string
}

export async function branchRepo(options: BranchOptions) {
  const { fs, dir } = context(options)
  if (options.name) {
    await git.branch({ fs, dir, ref: options.name })
    return { dir, created: options.name }
  }
  const branches = await git.listBranches({ fs, dir })
  const current = (await git.currentBranch({ fs, dir })) ?? null
  return { dir, current, branches }
}

export interface MergeOptions extends GitRepoOptions {
  branch: string
  abortOnConflict?: boolean
}

export async function mergeRepo(options: MergeOptions) {
  const { fs, dir } = context(options)
  const ours = await git.currentBranch({ fs, dir })
  if (!ours) throw new Error('Not on a branch — cannot merge')
  // A conflict comes out of here as a thrown MergeConflictError (isomorphic-git
  // throws the object mergeTree returns), which the tool layer maps to
  // MERGE_CONFLICT. The regression test pins that down.
  await git.merge({
    fs,
    dir,
    ours,
    theirs: options.branch,
    author: options.author ?? DEFAULT_AUTHOR,
    abortOnConflict: options.abortOnConflict !== false,
  })
  return { dir, ours, theirs: options.branch }
}

export interface AbortMergeResult {
  dir: string
  /** False when no merge was in progress, so nothing was touched. */
  aborted: boolean
  /** Paths put back to their HEAD state (or removed, when HEAD has none). */
  restored: string[]
}

/**
 * Undo a merge that stopped on conflicts, leaving the repository as it was
 * before the merge. Returns `aborted: false` instead of throwing when there is
 * nothing to undo — asking twice is not an error.
 *
 * Like `git merge --abort`, this throws away every working-tree change relative
 * to HEAD, not only the conflicted hunk — `restored` lists the paths that were
 * touched so the caller can say so.
 */
export async function abortMergeRepo(options: GitRepoOptions): Promise<AbortMergeResult> {
  const { fs, dir } = context(options)
  if ((await unmergedPaths(fs, dir, options.author ?? DEFAULT_AUTHOR)).length === 0) {
    return { dir, aborted: false, restored: [] }
  }
  // Resets the conflicted paths in both the index and the working tree.
  await git.abortMerge({ fs, dir })
  // `git.abortMerge` only touches conflicted paths, so files the merge wrote
  // cleanly would stay half-merged behind it. Put those back as well: restore
  // what HEAD has, drop what the merge added.
  const matrix = await git.statusMatrix({ fs, dir })
  const dirty = matrix
    .filter(([, head, workdir, stage]) => !(head === 1 && workdir === 1 && stage === 1))
    .map(([filepath, head]) => ({ filepath: filepath as string, inHead: head !== 0 }))
  const restore = dirty.filter((file) => file.inHead).map((file) => file.filepath)
  const drop = dirty.filter((file) => !file.inHead).map((file) => file.filepath)
  if (restore.length > 0) {
    await git.checkout({ fs, dir, ref: 'HEAD', force: true, filepaths: restore })
  }
  for (const filepath of drop) {
    try {
      await fs.promises.unlink(`${dir}/${filepath}`)
    } catch {
      // Already gone — nothing to drop.
    }
  }
  return { dir, aborted: true, restored: [...restore, ...drop].sort() }
}

export interface UndoOptions extends GitRepoOptions {
  /** Commit to move the branch to. Defaults to HEAD~1. */
  commit?: string
  /** `soft` moves the branch only; `hard` also resets the working tree. */
  mode?: 'soft' | 'hard'
}

export async function undoRepo(options: UndoOptions) {
  const { fs, dir } = context(options)
  const branch = await git.currentBranch({ fs, dir })
  if (!branch) throw new Error('Not on a branch — cannot undo')
  let target = options.commit
  if (!target) {
    const commits = await git.log({ fs, dir, depth: 2 })
    target = commits[1]?.oid
    if (!target) throw new Error('No previous commit to undo to')
  }
  await git.writeRef({ fs, dir, ref: `refs/heads/${branch}`, value: target, force: true })
  if (options.mode === 'hard') {
    await git.checkout({ fs, dir, ref: branch, force: true })
  }
  return { dir, branch, commit: target, mode: options.mode ?? 'soft' }
}

export interface DiffOptions extends GitRepoOptions {
  /** Commit to compare from. Defaults to HEAD. */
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
  from: string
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
async function ensureDirectories(
  fs: ReturnType<typeof makeOpfsFs>,
  path: string
): Promise<void> {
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
async function clearFullDiff(
  assetsFs: ReturnType<typeof makeOpfsFs>,
  dir: string
): Promise<void> {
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

export async function diffRepo(options: DiffOptions): Promise<DiffResult> {
  const { fs, dir } = context(options)
  const assetsFs = options.assetsDir ? makeOpfsFs(options.assetsDir) : null
  const from = options.from ?? 'HEAD'
  const contextLines = options.context ?? 3
  const budget = resolvePatchBudget(options.maxChars)
  const trees = options.to
    ? [git.TREE({ ref: from }), git.TREE({ ref: options.to })]
    : [git.TREE({ ref: from }), git.WORKDIR()]
  const files: DiffFile[] = []
  let patchChars = 0
  let fullDiff = ''
  let fullDiffTruncated = false

  await git.walk({
    fs,
    dir,
    trees,
    map: async (filepath, entries) => {
      if (filepath === '.') return undefined
      // WORKDIR() walks everything on disk, including the repository itself.
      if (filepath === '.git' || filepath.startsWith('.git/')) return undefined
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
      const beforeBytes = beforeEntry ? (await beforeEntry.content()) ?? NO_BYTES : NO_BYTES
      const afterBytes = afterEntry ? (await afterEntry.content()) ?? NO_BYTES : NO_BYTES
      if (beforeBytes.length > MAX_PATCH_SOURCE_BYTES || afterBytes.length > MAX_PATCH_SOURCE_BYTES) {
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
    to: options.to ?? null,
    files,
    ...(needsSpill && assetsFs ? { fullDiffPath } : {}),
    ...(needsSpill && assetsFs && fullDiffTruncated ? { fullDiffTruncated: true as const } : {}),
  }
}
