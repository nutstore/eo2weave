/**
 * Browser-only (OPFS) top-level entries of a workspace.
 *
 * These live directly under the workspace `files/` directory. The file panel
 * lists them next to the mounted (local) roots — they are siblings of a root,
 * not children of one. The path model only knew about mounted roots, so every
 * resolver (the root-prefix guard, WorkspaceRuntime.resolvePath, ls, search,
 * bash) asks this module the same question: "is this first path segment a
 * browser-only top-level entry?"
 */

export interface OpfsTopLevelEntry {
  name: string
  kind: 'directory' | 'file'
}

/** Entries directly under the workspace `files/` directory. Never throws. */
export async function listOpfsTopLevelEntries(
  filesDir: FileSystemDirectoryHandle
): Promise<OpfsTopLevelEntry[]> {
  const entries: OpfsTopLevelEntry[] = []
  try {
    for await (const [name, entry] of filesDir.entries()) {
      entries.push({ name, kind: entry.kind === 'directory' ? 'directory' : 'file' })
    }
  } catch {
    // OPFS listing unavailable — treat as empty rather than failing the caller.
  }
  return entries
}

export async function isOpfsTopLevelEntry(
  filesDir: FileSystemDirectoryHandle,
  name: string
): Promise<boolean> {
  if (!name || name.includes('/') || name.includes('\\')) return false
  // Targeted lookup instead of enumerating files/: resolvers call this on
  // every path resolution / root-prefix check, and files/ can hold many
  // entries. Handles without the lookup API (test stubs) fall back to entries().
  const probe = filesDir as Partial<
    Pick<FileSystemDirectoryHandle, 'getDirectoryHandle' | 'getFileHandle'>
  >
  const canProbe =
    typeof probe.getDirectoryHandle === 'function' || typeof probe.getFileHandle === 'function'
  if (canProbe) {
    if (typeof probe.getDirectoryHandle === 'function') {
      try {
        await probe.getDirectoryHandle(name)
        return true
      } catch {
        // Not a directory — try as a file.
      }
    }
    if (typeof probe.getFileHandle === 'function') {
      try {
        await probe.getFileHandle(name)
        return true
      } catch {
        // Not a file either.
      }
    }
    return false
  }
  const entries = await listOpfsTopLevelEntries(filesDir)
  return entries.some((entry) => entry.name === name)
}

/** `files/` handle of the workspace, or null when it cannot be resolved. */
export async function getWorkspaceFilesDir(
  workspaceId: string | null | undefined
): Promise<FileSystemDirectoryHandle | null> {
  if (!workspaceId) return null
  try {
    const { getWorkspaceManager } = await import('@/opfs')
    const manager = await getWorkspaceManager()
    const workspace = await manager.getWorkspace(workspaceId)
    if (!workspace) return null
    return await workspace.getFilesDir()
  } catch {
    return null
  }
}

/** Names of the browser-only top-level entries for a workspace (empty when unavailable). */
export async function listWorkspaceOpfsTopLevelNames(
  workspaceId: string | null | undefined
): Promise<string[]> {
  const filesDir = await getWorkspaceFilesDir(workspaceId)
  if (!filesDir) return []
  return (await listOpfsTopLevelEntries(filesDir)).map((entry) => entry.name)
}

/** Is `name` a browser-only top-level entry of this workspace? */
export async function isWorkspaceOpfsTopLevelEntry(
  workspaceId: string | null | undefined,
  name: string
): Promise<boolean> {
  if (!name) return false
  const filesDir = await getWorkspaceFilesDir(workspaceId)
  if (!filesDir) return false
  return await isOpfsTopLevelEntry(filesDir, name)
}
