import { useEffect, useState } from 'react'
import { getWorkspaceManager } from '@/opfs'
import { isSameGitBranch, readGitBranch, type GitBranchInfo } from '@/lib/git-branch'

/** Async-iterable directory handle (the DOM lib type omits `keys()`). */
interface IterableDirectoryHandle extends FileSystemDirectoryHandle {
  keys(): AsyncIterableIterator<string>
}

/** Same pacing as the mounted-root badge (see useGitBranch). */
const DEFAULT_INTERVAL_MS = 7000

/**
 * Branch badge data for the OPFS top-level folders.
 *
 * Mounted roots get their branch from `useGitBranch` (a directory handle or a
 * Native Host executor) and render it on the root row. OPFS entries have no
 * root row — they sit at the panel's top level — so their `.git/HEAD` is read
 * straight from the workspace's `files/` directory instead.
 *
 * Keyed by the folder's path inside `files/`, which is exactly the path a tree
 * node carries (no root prefix).
 */
export function useOpfsGitBranches(
  workspaceId: string | null,
  intervalMs: number = DEFAULT_INTERVAL_MS
): Record<string, GitBranchInfo> {
  const [branches, setBranches] = useState<Record<string, GitBranchInfo>>({})

  useEffect(() => {
    let cancelled = false
    // At most one read in flight: a workspace switch or a slow OPFS scan must
    // not fan out overlapping scans. A read skipped while one was pending is
    // remembered and re-run when it settles.
    let pending = false
    let rerun = false

    const read = async () => {
      if (pending) {
        rerun = true
        return
      }
      pending = true
      try {
        const next = workspaceId ? await readTopLevelBranches(workspaceId) : {}
        if (!cancelled) setBranches((prev) => (sameBranches(prev, next) ? prev : next))
      } finally {
        pending = false
        if (!cancelled && rerun) {
          rerun = false
          void read()
        }
      }
    }

    setBranches({})
    void read()

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void read()
    }, intervalMs)
    const onFocus = () => void read()
    window.addEventListener('focus', onFocus)

    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [workspaceId, intervalMs])

  return branches
}

function sameBranches(
  a: Record<string, GitBranchInfo>,
  b: Record<string, GitBranchInfo>
): boolean {
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((key) => isSameGitBranch(a[key] ?? null, b[key] ?? null))
}

/** Read `.git/HEAD` for each direct child directory of the workspace `files/`. */
async function readTopLevelBranches(workspaceId: string): Promise<Record<string, GitBranchInfo>> {
  const out: Record<string, GitBranchInfo> = {}
  try {
    const manager = await getWorkspaceManager()
    const workspace = await manager.getWorkspace(workspaceId)
    if (!workspace) return out
    const filesDir = await workspace.getFilesDir()
    for await (const name of (filesDir as unknown as IterableDirectoryHandle).keys()) {
      let dir: FileSystemDirectoryHandle
      try {
        dir = await filesDir.getDirectoryHandle(name)
      } catch {
        // A plain file, not a directory — cannot be a work tree.
        continue
      }
      const info = await readGitBranch(dir)
      if (info) out[name] = info
    }
  } catch {
    // Workspace not ready yet — show nothing rather than failing the panel.
  }
  return out
}
