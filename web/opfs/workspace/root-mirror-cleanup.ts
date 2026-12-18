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
/** A directory containing this file is a native git repo, not a mirror. */
const GIT_DIR_MARKER = '.git'

/** Minimal shape of OPFS errors (they carry a DOMException-style `name`). */
interface NodeError {
  name: string
}

/** Async-iterable directory handle (the DOM lib type omits `keys()`). */
interface IterableDirectoryHandle extends FileSystemDirectoryHandle {
  keys(): AsyncIterableIterator<string>
}

/**
 * Delete `files/<rootName>/` from every workspace of `projectId`.
 *
 * Best-effort: a workspace that is missing / has no files dir / already lost
 * the mirror is skipped. Returns how many workspace mirrors were removed.
 */
export async function removeRootMirrorDirs(projectId: string, rootName: string): Promise<number> {
  if (!projectId || !rootName) return 0

  let workspacesDir: FileSystemDirectoryHandle
  try {
    const opfsRoot = await navigator.storage.getDirectory()
    const projectsDir = await opfsRoot.getDirectoryHandle(PROJECTS_ROOT_DIR)
    const projectDir = await projectsDir.getDirectoryHandle(projectId)
    workspacesDir = await projectDir.getDirectoryHandle(PROJECT_WORKSPACES_DIR)
  } catch {
    // Project has no workspace directory at all — nothing to clean.
    return 0
  }

  let removed = 0
  for await (const workspaceId of (workspacesDir as unknown as IterableDirectoryHandle).keys()) {
    let filesDir: FileSystemDirectoryHandle
    try {
      const workspaceDir = await workspacesDir.getDirectoryHandle(workspaceId)
      filesDir = await workspaceDir.getDirectoryHandle(FILES_DIR)
    } catch {
      continue
    }
    try {
      const candidate = await filesDir.getDirectoryHandle(rootName)
      await candidate.getFileHandle(GIT_DIR_MARKER)
      // The directory carries a `.git` marker: it is an OPFS-native git
      // repository (cloned/created by the agent's git tool), not a mirror of
      // an unmounted disk root. Deleting it would destroy unpushed commits.
      continue
    } catch (error) {
      if (isNotFoundError(error)) {
        // No `.git` marker — treat as a mirror and remove it.
      } else if (isTypeMismatchError(error)) {
        // `.git` exists but is a file?? Either way it is not a plain mirror;
        // leave it alone.
        continue
      } else {
        // Directory itself missing — this workspace never had the mirror.
        continue
      }
    }
    try {
      await filesDir.removeEntry(rootName, { recursive: true })
      removed++
    } catch {
      // This workspace never had a mirror for the root — fine.
    }
  }
  return removed
}

function isNotFoundError(error: unknown): boolean {
  return error instanceof Error && (error as NodeError).name === 'NotFoundError'
}

function isTypeMismatchError(error: unknown): boolean {
  return error instanceof Error && (error as NodeError).name === 'TypeMismatchError'
}
