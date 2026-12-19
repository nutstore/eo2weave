import { Errors } from 'isomorphic-git'
import type { ToolDefinition, ToolExecutor, ToolPromptDoc } from './tool-types'
import { toolErrorJson, toolOkJson } from './tool-envelope'
import {
  abortMergeRepo,
  authorizationFromToken,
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
  type GitAuthor,
  type GitRepoRef,
} from '@/opfs/git'

const TOOL_NAME = 'git'

const COMMANDS = [
  'init',
  'clone',
  'pull',
  'push',
  'commit',
  'status',
  'log',
  'diff',
  'undo',
  'branch',
  'merge',
] as const

type GitCommand = (typeof COMMANDS)[number]

export const gitDefinition: ToolDefinition = {
  type: 'function',
  // Two git commands in one message can mutate the same repo (commit then push),
  // so they must not run in parallel.
  executionMode: 'sequential',
  function: {
    name: TOOL_NAME,
    description:
      'Run git on a browser-only folder (OPFS). `dir` is a directory name under the workspace files root: files/<dir>/.git. ' +
      'Commands: init, clone, pull, push, commit, status, log, diff, undo, branch, merge. ' +
      'Git is only available on browser-only folders — a folder mounted from local disk cannot use it.',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          enum: [...COMMANDS],
          description: 'Git command to run.',
        },
        dir: {
          type: 'string',
          description: 'Directory name under the workspace files root — the repository lives at files/<dir>/.git.',
        },
        url: { type: 'string', description: 'clone: remote URL (pass the proxy URL directly).' },
        token: {
          type: 'string',
          description: 'clone/pull/push: bearer token for the remote. Optional if the URL already carries credentials.',
        },
        depth: { type: 'number', description: 'clone: shallow clone depth. Omit for a full clone.' },
        message: { type: 'string', description: 'commit: commit message.' },
        branch: { type: 'string', description: 'init/branch/push/merge: branch name. init defaults to main; push defaults to the current branch; branch: omit to list branches.' },
        force: { type: 'boolean', description: 'push: force push. Defaults to false.' },
        limit: { type: 'number', description: 'log: maximum number of commits. Defaults to 20.' },
        file: { type: 'string', description: 'log/diff: restrict to one file path.' },
        from: { type: 'string', description: 'diff: commit to compare from. Defaults to HEAD.' },
        to: { type: 'string', description: 'diff: commit to compare to. Omit to compare against the working tree.' },
        context: { type: 'number', description: 'diff: lines of context around each change. Defaults to 3.' },
        max_chars: { type: 'number', description: 'diff: characters of patch text to return. Defaults to 30000, max 150000.' },
        commit: { type: 'string', description: 'undo: commit to move the branch to. Defaults to the previous commit.' },
        mode: {
          type: 'string',
          enum: ['soft', 'hard'],
          description:
            'undo: soft moves the branch only and leaves files alone; hard also resets the working tree, discarding uncommitted edits — commit first if you need them, there is no reflog to recover from.',
        },
        ff_only: { type: 'boolean', description: 'pull: refuse to merge unless it is a fast-forward.' },
        abort_on_conflict: {
          type: 'boolean',
          description:
            'merge: true (default) aborts and throws on conflict, leaving the branch and files untouched; false writes the conflict markers (<<<<<<< / ======= / >>>>>>>) into the working tree so you can edit them away and commit.',
        },
        abort: {
          type: 'boolean',
          description:
            'merge: undo a merge that stopped on conflicts and put the repository back to HEAD (conflict markers, cleanly merged edits and files the merge added are all dropped). Needs no branch.',
        },
        author_name: { type: 'string', description: 'commit/pull/merge: author name.' },
        author_email: { type: 'string', description: 'commit/pull/merge: author email.' },
      },
      required: ['command', 'dir'],
    },
  },
}

function readAuthor(args: Record<string, unknown>): GitAuthor | undefined {
  const name = typeof args.author_name === 'string' ? args.author_name.trim() : ''
  const email = typeof args.author_email === 'string' ? args.author_email.trim() : ''
  if (!name && !email) return undefined
  return { name: name || 'EO2Weave AI', email: email || 'ai@eo2weave.local' }
}

function readDir(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const dir = raw.trim()
  if (!dir || dir === '.' || dir === '..') return null
  if (/[\\/]/.test(dir)) return null
  return dir
}

/**
 * Is `dir` the name of a folder mounted from local disk?
 *
 * Git only works on browser-only (OPFS) folders, but a mounted root is ALSO
 * mirrored at files/<rootName>/ (that is where its pending changes live), so
 * without this check `git init dir="<mounted root>"` would quietly create a
 * repository inside the mirror — invisible on the user's real disk.
 *
 * Returns `null` when the lookup itself failed. That must not read as "not
 * mounted": a repo created inside a mirror syncs `.git` straight onto the
 * user's disk, while refusing a command is only an inconvenience.
 */
async function isMountedRoot(
  projectId: string | null | undefined,
  dir: string
): Promise<boolean | null> {
  if (!projectId) return false
  try {
    const { getProjectRootRepository } = await import(
      '@/sqlite/repositories/project-root.repository'
    )
    const roots = await getProjectRootRepository().findByProject(projectId)
    return roots.some((root: { name: string }) => root.name === dir)
  } catch {
    return null
  }
}

interface ConflictData {
  filepaths?: string[]
  bothModified?: string[]
  deleteByUs?: string[]
  deleteByTheirs?: string[]
}

function describeError(
  error: unknown,
  args: Record<string, unknown> = {}
): { code: string; message: string; hint?: string; details?: Record<string, unknown> } {
  const message = error instanceof Error ? error.message : String(error)
  if (error instanceof Errors.MergeConflictError) {
    const data = (error as unknown as { data?: ConflictData }).data
    const files = data?.filepaths ?? []
    const list = files.length > 0 ? files.join(', ') : 'one or more files'
    // Same flag mergeRepo was called with: false leaves the conflict markers in
    // the working tree, which is the state the agent has to edit its way out of.
    const markersWritten = args.abort_on_conflict === false
    return {
      code: 'MERGE_CONFLICT',
      message: `Merge conflicts in ${list}.`,
      hint: markersWritten
        ? `The working tree now holds conflict markers in ${list}: each file has "<<<<<<< ours" / "=======" / ">>>>>>> theirs" blocks. Read those files, edit each one into the final content (delete all three marker lines), then call commit — commit refuses with UNMERGED_PATHS while the markers are still there. To drop the merge instead, call merge with abort: true.`
        : `Nothing was merged: the branch and your files are unchanged. Call merge again with abort_on_conflict: false to write the conflict markers into ${list}, then read, edit and commit.`,
      details: {
        files,
        bothModified: data?.bothModified ?? [],
        deleteByUs: data?.deleteByUs ?? [],
        deleteByTheirs: data?.deleteByTheirs ?? [],
        conflictMarkersWritten: markersWritten,
      },
    }
  }
  if (error instanceof Errors.UnmergedPathsError) {
    const files = (error as unknown as { data?: { filepaths?: string[] } }).data?.filepaths ?? []
    const list = files.length > 0 ? files.join(', ') : 'the conflicted files'
    return {
      code: 'UNMERGED_PATHS',
      message: `Cannot commit: the merge is still unresolved in ${list}.`,
      hint: `Edit each of ${list} into the final content so no "<<<<<<<" / "=======" / ">>>>>>>" marker lines remain, then commit again.`,
      details: { files },
    }
  }
  if (error instanceof Errors.HttpError) {
    const statusCode = (error as unknown as { data?: { statusCode?: number } }).data?.statusCode
    return {
      code: 'HTTP_ERROR',
      message: statusCode ? `Remote returned HTTP ${statusCode}.` : message,
      hint: statusCode === 401 || statusCode === 403 ? 'Check the token and its permissions on the remote.' : undefined,
    }
  }
  if (error instanceof Errors.NotFoundError) return { code: 'NOT_FOUND', message }
  if (error instanceof Errors.AlreadyExistsError) return { code: 'ALREADY_EXISTS', message }
  if (error instanceof Errors.PushRejectedError) {
    // A non-fast-forward push lands here, NOT on FastForwardError: isomorphic-git
    // throws FastForwardError only from pull({ fastForwardOnly: true }).
    const reason = (error as unknown as { data?: { reason?: string } }).data?.reason
    return {
      code: 'NOT_FAST_FORWARD',
      message:
        reason === 'not-fast-forward'
          ? 'Push rejected: the remote branch has commits you do not have.'
          : message,
      hint: 'Pull first, then push again. `push` with force: true overwrites the remote branch instead.',
      details: { reason: reason ?? null },
    }
  }
  if (error instanceof Errors.FastForwardError) {
    return {
      code: 'NOT_FAST_FORWARD',
      message,
      hint: 'pull with ff_only: true only fast-forwards, and these branches have diverged. Pull without ff_only (or merge the remote branch), then push.',
    }
  }
  if (/No remote configured/.test(message)) {
    return {
      code: 'NO_REMOTE',
      message,
      hint: 'A remote comes from `clone` — clone the repository through the proxy URL, then push.',
    }
  }
  return { code: 'GIT_ERROR', message }
}

export const gitExecutor: ToolExecutor = async (args, context) => {
  const command = args.command as GitCommand
  if (!COMMANDS.includes(command)) {
    return toolErrorJson(TOOL_NAME, 'INVALID_COMMAND', `Unknown git command: ${String(args.command)}`)
  }
  const dir = readDir(args.dir)
  if (!dir) {
    return toolErrorJson(TOOL_NAME, 'INVALID_DIR', 'dir must be a single directory name under the workspace files root')
  }

  const mounted = await isMountedRoot(context.projectId, dir)
  if (mounted === null) {
    return toolErrorJson(
      TOOL_NAME,
      'ROOT_LOOKUP_FAILED',
      `Could not tell whether "${dir}" is a folder mounted from local disk.`,
      {
        hint: 'The mounted-folder list could not be read. Retry in a moment — git will not write into a path it cannot classify.',
        details: { dir },
      }
    )
  }
  if (mounted) {
    return toolErrorJson(
      TOOL_NAME,
      'MOUNTED_ROOT',
      `"${dir}" is a folder mounted from local disk — git only works on browser-only (OPFS) folders.`,
      {
        hint: 'Pick a directory that lives in browser storage (any directory under the workspace files root that is not a mounted folder), or create a new one. Mounted folders are versioned by the snapshot / pending-change flow instead.',
        details: { dir },
      }
    )
  }

  const workspaceId = context.workspaceId
  if (!workspaceId) {
    return toolErrorJson(TOOL_NAME, 'NO_WORKSPACE', 'workspaceId is required but was not provided (caller bug)')
  }

  const { getWorkspaceManager } = await import('@/opfs')
  const manager = await getWorkspaceManager()
  const workspace = await manager.getWorkspace(workspaceId)
  if (!workspace) {
    return toolErrorJson(TOOL_NAME, 'NO_WORKSPACE', `Workspace not found for id: ${workspaceId}`)
  }

  const filesDir = await workspace.getFilesDir()
  const ref: GitRepoRef = {
    filesDir,
    dir,
    // Spilled diffs land in assets — outside the repo, agent-readable.
    assetsDir: await workspace.getAssetsDir(),
    authorization: authorizationFromToken(typeof args.token === 'string' ? args.token : undefined),
  }
  const author = readAuthor(args)

  try {
    switch (command) {
      case 'init':
        return toolOkJson(
          TOOL_NAME,
          await initRepo({
            ...ref,
            branch: typeof args.branch === 'string' && args.branch.trim() ? args.branch.trim() : undefined,
          })
        )
      case 'clone': {
        if (typeof args.url !== 'string' || !args.url.trim()) {
          return toolErrorJson(TOOL_NAME, 'INVALID_URL', 'clone requires url')
        }
        const depth = typeof args.depth === 'number' && args.depth > 0 ? Math.floor(args.depth) : undefined
        return toolOkJson(TOOL_NAME, await cloneRepo({ ...ref, url: args.url.trim(), depth, author }))
      }
      case 'pull':
        return toolOkJson(TOOL_NAME, await pullRepo({ ...ref, author, ffOnly: args.ff_only === true }))
      case 'push':
        return toolOkJson(
          TOOL_NAME,
          await pushRepo({
            ...ref,
            author,
            branch: typeof args.branch === 'string' && args.branch.trim() ? args.branch.trim() : undefined,
            force: args.force === true,
          })
        )
      case 'commit': {
        if (typeof args.message !== 'string' || !args.message.trim()) {
          return toolErrorJson(TOOL_NAME, 'INVALID_MESSAGE', 'commit requires message')
        }
        return toolOkJson(TOOL_NAME, await commitRepo({ ...ref, author, message: args.message.trim() }))
      }
      case 'status':
        return toolOkJson(TOOL_NAME, await statusRepo(ref))
      case 'log':
        return toolOkJson(
          TOOL_NAME,
          await logRepo({
            ...ref,
            limit: typeof args.limit === 'number' && args.limit > 0 ? Math.floor(args.limit) : undefined,
            file: typeof args.file === 'string' && args.file.trim() ? args.file.trim() : undefined,
          })
        )
      case 'diff':
        return toolOkJson(
          TOOL_NAME,
          await diffRepo({
            ...ref,
            from: typeof args.from === 'string' && args.from.trim() ? args.from.trim() : undefined,
            to: typeof args.to === 'string' && args.to.trim() ? args.to.trim() : undefined,
            file: typeof args.file === 'string' && args.file.trim() ? args.file.trim() : undefined,
            context:
              typeof args.context === 'number' && Number.isFinite(args.context) && args.context >= 0
                ? Math.floor(args.context)
                : undefined,
            maxChars:
              typeof args.max_chars === 'number' && Number.isFinite(args.max_chars)
                ? Math.floor(args.max_chars)
                : undefined,
          })
        )
      case 'undo':
        return toolOkJson(
          TOOL_NAME,
          await undoRepo({
            ...ref,
            commit: typeof args.commit === 'string' && args.commit.trim() ? args.commit.trim() : undefined,
            mode: args.mode === 'hard' ? 'hard' : 'soft',
          })
        )
      case 'branch':
        return toolOkJson(
          TOOL_NAME,
          await branchRepo({
            ...ref,
            // The schema calls the parameter `branch` (shared with init/push/
            // merge); the repo layer calls it `name`. Reading `args.name` here
            // meant the agent's create-branch call was silently ignored.
            name: typeof args.branch === 'string' && args.branch.trim() ? args.branch.trim() : undefined,
          })
        )
      case 'merge':
        if (args.abort === true) {
          return toolOkJson(TOOL_NAME, await abortMergeRepo({ ...ref, author }))
        }
        if (typeof args.branch !== 'string' || !args.branch.trim()) {
          return toolErrorJson(TOOL_NAME, 'INVALID_BRANCH', 'merge requires branch')
        }
        return toolOkJson(
          TOOL_NAME,
          await mergeRepo({
            ...ref,
            author,
            branch: args.branch.trim(),
            abortOnConflict: args.abort_on_conflict !== false,
          })
        )
    }
  } catch (error) {
    const described = describeError(error, args)
    return toolErrorJson(TOOL_NAME, described.code, described.message, {
      hint: described.hint,
      details: described.details,
    })
  }
}

export const gitPromptDoc: ToolPromptDoc = {
  category: 'git',
  section: '### Git Tools',
  lines: [
    '- `git(command, dir, ...)` - Real git on a browser-only folder. `dir` is a directory name under the workspace files root; the repository is `files/<dir>/.git`.',
    '  Commands: `init(dir, branch?)` · `clone(url, dir, token?, depth?)` · `pull(dir, ff_only?)` · `push(dir, branch?, force?)` · `commit(dir, message)` · `status(dir)` · `log(dir, limit?, file?)` · `diff(dir, from?, to?, file?, context?, max_chars?)` · `undo(dir, commit?, mode?)` · `branch(dir, name?)` · `merge(dir, branch?, abort?, abort_on_conflict?)`.',
    '  `diff` returns each changed file with a unified `patch` (`@@` hunks). Binary files (NUL in the first 8000 bytes) and files over 1 MB come back with `noPatch`. At most 30k characters of patch are returned per call: the file where that runs out is cut short (`patchTruncated: true`, the cut says how many characters are missing) and later files get `noPatch: budget_exhausted`.',
    '  When a patch is truncated: pass `file` to focus on one file, `max_chars` (up to 150000) to raise the cap, or `context: 0` to drop the surrounding lines; `read` the working copy when you need the full current text.',
    '  Whenever patches were cut, the complete diff is also spilled to `fullDiffPath` — an asset file under `vfs://assets/git-diffs/`, outside every repo, so git never sees it. Read it with `read` (`start_line`/`line_count`) or `search` it, and `delete` it when you are done; it is also overwritten by the next diff and removed once a diff fits or you commit.',
    '  `commit` stages every change and commits it. If the working tree already matches HEAD it returns `nothingToCommit: true` with `sha: null` and creates no commit — do not retry, there is simply nothing to record.',
    '  `undo` moves the branch back to the previous commit (`mode: soft`, the default) and leaves the working tree alone; `mode: hard` also resets every tracked file to it. There is no reflog behind this, so uncommitted edits that `hard` drops are gone for good — `commit` them first if you want to keep them.',
    '  `merge` reports a conflict as `MERGE_CONFLICT`, with the conflicting paths in `details.files`. With the default `abort_on_conflict: true` nothing is merged (branch and files unchanged). Call `merge` again with `abort_on_conflict: false` to leave standard conflict markers (`<<<<<<<` / `=======` / `>>>>>>>`) in the working tree, then `read` the listed files, edit each into the final content and `commit`. Committing while markers remain is refused with `UNMERGED_PATHS`, so the conflict block can never end up in history. To drop the merge instead, call `merge` with `abort: true` — the conflicted files go back to HEAD, edits the merge made cleanly are undone and files it added are removed.',
    '  `log` lists commits newest first. On a branch with no commits yet (a fresh `init`) it returns an empty list rather than an error.',
    '  Only browser-only folders support git. A folder mounted from local disk cannot: its writes go through an approval queue, so the repository would span two file systems.',
  ],
}
