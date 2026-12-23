/**
 * Remove the OPFS mirror directory of a project root that was just unmounted.
 *
 * Files written for a mounted root are mirrored under `files/<rootName>/` in
 * every workspace of the project (the pending/sync layer reads them from
 * there). Removing the root from the project used to leave those directories
 * behind, so the OPFS tree kept showing ghost folders for roots that no
 * longer exist.
 */

const PROJECTS_ROOT_DIR = 'projects'
const PROJECT_WORKSPACES_DIR = 'workspaces'
const FILES_DIR = 'files'
const BASELINE_DIR = '.baseline'
/** A directory containing this git directory is a native repo, not a mirror. */
const GIT_DIR_MARKER = '.git'

/** Minimal shape of OPFS errors (they carry a DOMException-style `name`). */
interface NodeError {
  name: string
}

/** Async-iterable directory handle (the DOM lib type omits `keys()`). */
interface IterableDirectoryHandle extends FileSystemDirectoryHandle {
  keys(): AsyncIterableIterator<string>
}

/** Every workspace directory under `projects/<projectId>/workspaces/`. */
async function listProjectWorkspaces(
  projectId: string
): Promise<Array<{ workspaceId: string; workspaceDir: FileSystemDirectoryHandle }>> {
  let workspacesDir: FileSystemDirectoryHandle
  try {
    const opfsRoot = await navigator.storage.getDirectory()
    const projectsDir = await opfsRoot.getDirectoryHandle(PROJECTS_ROOT_DIR)
    const projectDir = await projectsDir.getDirectoryHandle(projectId)
    workspacesDir = await projectDir.getDirectoryHandle(PROJECT_WORKSPACES_DIR)
  } catch {
    // Project has no workspace directory at all.
    return []
  }

  const out: Array<{ workspaceId: string; workspaceDir: FileSystemDirectoryHandle }> = []
  for await (const workspaceId of (workspacesDir as unknown as IterableDirectoryHandle).keys()) {
    try {
      out.push({ workspaceId, workspaceDir: await workspacesDir.getDirectoryHandle(workspaceId) })
    } catch {
      // Workspace vanished mid-scan — skip.
    }
  }
  return out
}

/**
 * Is `files/<rootName>` an OPFS-native git repository rather than a mirror?
 *
 * A directory carrying a `.git` directory was cloned/created by the git tool:
 * deleting it would destroy unpushed commits, so it must be left alone. Any
 * probe failure other than "not found" is treated the same way (fail closed).
 */
async function holdsGitRepo(
  filesDir: FileSystemDirectoryHandle,
  rootName: string
): Promise<boolean> {
  try {
    const candidate = await filesDir.getDirectoryHandle(rootName)
    await candidate.getDirectoryHandle(GIT_DIR_MARKER)
    return true
  } catch (error) {
    if (isNotFoundError(error)) return false
    // A `.git` *file* (worktree / submodule pointer) is a normal repo shape —
    // keep it, no warning. Same for any non-directory sitting at that path.
    if (isTypeMismatchError(error)) return true
    // Real probe failure — fail closed (treat as repo) but leave a trail:
    // otherwise a broken probe silently keeps a ghost mirror.
    console.warn(
      '[root-mirror-cleanup] Could not probe for .git; treating root as a git repository:',
      {
        rootName,
        error,
      }
    )
    return true
  }
}

/**
 * Delete `files/<rootName>/` from every workspace of `projectId`.
 *
 * Best-effort: a workspace that is missing / has no files dir / already lost
 * the mirror is skipped. Returns how many workspace mirrors were removed.
 */
export async function removeRootMirrorDirs(projectId: string, rootName: string): Promise<number> {
  if (!projectId || !rootName) return 0

  let removed = 0
  for (const { workspaceDir } of await listProjectWorkspaces(projectId)) {
    let filesDir: FileSystemDirectoryHandle
    try {
      filesDir = await workspaceDir.getDirectoryHandle(FILES_DIR)
    } catch {
      continue
    }
    if (await holdsGitRepo(filesDir, rootName)) continue
    try {
      await filesDir.removeEntry(rootName, { recursive: true })
      removed++
    } catch (error) {
      // Already gone is expected; anything else is a real failure worth a log.
      if (!isNotFoundError(error)) {
        console.warn('[root-mirror-cleanup] Failed to remove root mirror directory:', {
          projectId,
          rootName,
          error,
        })
      }
    }
  }
  return removed
}

/**
 * Drop the pending rows and `.baseline` copies a removed root leaves behind.
 *
 * Its unsynced edits live only in `files/<rootName>/`; the pending rows that
 * describe them outlive the mirror, and the next scan reads the now-missing
 * files as deletions — so "AI changed photos/a.md" becomes "AI wants to delete
 * photos/a.md", which would hit the real disk file once the same folder is
 * mounted again. `.baseline/` keeps the pre-edit copies of those same paths,
 * so it goes with them.
 *
 * Run BEFORE `removeRootMirrorDirs`. Best-effort per workspace, like the mirror
 * removal. Returns how many pending rows were dropped.
 */
export async function clearRootPendingState(projectId: string, rootName: string): Promise<number> {
  if (!projectId || !rootName) return 0

  let dropped = 0
  for (const { workspaceId, workspaceDir } of await listProjectWorkspaces(projectId)) {
    try {
      const filesDir = await workspaceDir.getDirectoryHandle(FILES_DIR)
      // A browser-only git repository keeps its directory (mirror removal skips
      // it), so its pending rows still describe files that exist.
      if (await holdsGitRepo(filesDir, rootName)) continue
    } catch {
      // No files dir here — the bookkeeping below still has to go.
    }
    dropped += await discardPendingUnderRoot(workspaceId, rootName)
    await removeBaselineOfRoot(workspaceDir, workspaceId, rootName)
  }
  return dropped
}

/** Pending paths in `workspaceId` that belong to `rootName` (or under it). */
async function pendingPathsUnderRoot(workspaceId: string, rootName: string): Promise<string[]> {
  const { getFSOverlayRepository } = await import('@/sqlite/repositories/fs-overlay.repository')
  let ops
  try {
    ops = await getFSOverlayRepository().listPendingOps(workspaceId)
  } catch {
    // Ledger unreadable — leave it alone rather than guess.
    return []
  }
  return ops
    .map((op) => op.path)
    .filter((path) => path === rootName || path.startsWith(`${rootName}/`))
}

async function discardPendingUnderRoot(workspaceId: string, rootName: string): Promise<number> {
  const paths = await pendingPathsUnderRoot(workspaceId, rootName)
  if (paths.length === 0) return 0
  const { getFSOverlayRepository } = await import('@/sqlite/repositories/fs-overlay.repository')
  const repo = getFSOverlayRepository()
  for (const path of paths) {
    await repo.discardPendingPath(workspaceId, path)
  }
  return paths.length
}

/**
 * How many pending rows removing `rootName` would discard.
 *
 * The removal drops `files/<rootName>/` in every workspace of the project, so
 * the confirmation before it has to count across all of them — not only in the
 * workspace currently on screen.
 */
export async function countRootPendingChanges(
  projectId: string,
  rootName: string
): Promise<number> {
  if (!projectId || !rootName) return 0

  let count = 0
  for (const { workspaceId, workspaceDir } of await listProjectWorkspaces(projectId)) {
    try {
      const filesDir = await workspaceDir.getDirectoryHandle(FILES_DIR)
      if (await holdsGitRepo(filesDir, rootName)) continue
    } catch {
      // No files dir here — bookkeeping below may still exist.
    }
    count += (await pendingPathsUnderRoot(workspaceId, rootName)).length
  }
  return count
}

async function removeBaselineOfRoot(
  workspaceDir: FileSystemDirectoryHandle,
  workspaceId: string,
  rootName: string
): Promise<void> {
  try {
    const baselineDir = await workspaceDir.getDirectoryHandle(BASELINE_DIR)
    await baselineDir.removeEntry(rootName, { recursive: true })
  } catch (error) {
    // No baseline dir / no copy for this root is expected (NotFoundError);
    // anything else is a real removal failure worth a log.
    if (!isNotFoundError(error)) {
      console.warn('[root-mirror-cleanup] Failed to remove root baseline copy:', {
        workspaceId,
        rootName,
        error,
      })
    }
  }
}

function isNotFoundError(error: unknown): boolean {
  return error instanceof Error && (error as NodeError).name === 'NotFoundError'
}

function isTypeMismatchError(error: unknown): boolean {
  return error instanceof Error && (error as NodeError).name === 'TypeMismatchError'
}
