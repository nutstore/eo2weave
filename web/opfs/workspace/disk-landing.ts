/**
 * Does a workspace path land on a real local disk?
 *
 * A workspace runs in "native" (pending-queue) mode as soon as ANY local
 * folder is mounted in its project. But the same workspace also holds
 * browser-only folders under `files/<dir>/` — e.g. the OPFS-only folders the
 * git tool creates or clones. Those paths have no disk counterpart at all.
 *
 * Feeding such a path into the pending queue is a type error: pending means
 * "changed in the browser, not written to disk yet", so the record could never
 * be synced — `syncToDiskMultiRoot` has neither a directory handle nor a root
 * id to route it to and just counts it as `skipped`, leaving a row in the
 * panel that can never be approved.
 *
 * Returns:
 *   true  — a mounted root owns this path (handle bound or rootId resolved)
 *   false — no disk landing: browser-only folder, write straight through
 *   null  — the lookup itself was inconclusive (e.g. `resolvePath` rejects an
 *           ambiguous bare path in a multi-root workspace). Callers should
 *           keep their legacy behaviour rather than guess.
 */

export interface DiskLandingProbe {
  getNativeDirectoryHandleForPath(
    path: string,
    projectId?: string | null
  ): Promise<FileSystemDirectoryHandle | null>
  resolvePath(
    path: string,
    projectId?: string | null
  ): Promise<{ rootId?: string | null; rootsUnknown?: boolean }>
}

export async function hasDiskLanding(
  rt: DiskLandingProbe,
  path: string,
  options?: {
    projectId?: string | null
  }
): Promise<boolean | null> {
  try {
    const handle = await rt.getNativeDirectoryHandleForPath(path, options?.projectId)
    if (handle) return true
    const resolved = await rt.resolvePath(path, options?.projectId)
    // The root table could not be read: unknown, not "no landing". Saying
    // `false` here would silently drop the real disk changes of this scan.
    if (resolved?.rootsUnknown) return null
    return !!resolved?.rootId
  } catch {
    return null
  }
}
