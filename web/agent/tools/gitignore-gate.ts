/**
 * Agent-side .gitignore read gate.
 *
 * Product rule: any file covered by an applicable .gitignore is closed to the
 * agent — no tool parameter can lift the restriction. The file's *name* may
 * still be listed (ls), but reading its contents is refused with
 * `GitignoredPathError` (code `gitignored_path`).
 *
 * Only agent content reads are gated here. UI surfaces (preview panel, diff
 * view, snapshot restore) read through the same workspace runtime without this
 * gate and stay unaffected.
 *
 * Fail-open: when the mounted-root table or the .gitignore rules cannot be
 * resolved at all, the read is allowed — refusing every read because a lookup
 * failed would brick the tools. This mirrors the deletion path's handling of
 * `MissingGitignoreRulesError`.
 */

import {
  isGitIgnored,
  parseGitIgnore,
  type GitIgnoreRule,
} from '@/opfs/native-disk/gitignore-policy'

export const GITIGNORED_PATH_ERROR_CODE = 'gitignored_path'

export class GitignoredPathError extends Error {
  readonly code = GITIGNORED_PATH_ERROR_CODE

  constructor(readonly path: string) {
    super(`"${path}" is excluded by .gitignore — the agent is not allowed to read its contents.`)
    this.name = 'GitignoredPathError'
  }
}

export function isGitignoredPathError(error: unknown): error is GitignoredPathError {
  return error instanceof GitignoredPathError
}

/** The subset of WorkspaceRuntime the gate needs. */
export type GitignoreGateWorkspace = {
  resolvePath?(
    path: string,
    projectId?: string | null
  ): Promise<{ rootId: string | null; relativePath: string; rootsUnknown?: boolean }>
  isGitIgnoredPath?(
    nativePath: string,
    directoryHandle: FileSystemDirectoryHandle | null,
    rootId: string | null,
    kind?: 'file' | 'directory'
  ): Promise<boolean>
  readFile?(
    path: string,
    directoryHandle?: FileSystemDirectoryHandle | null,
    options?: { projectId?: string | null }
  ): Promise<{ content: unknown }>
}

/**
 * Refuse to read `path` when it falls under an applicable .gitignore.
 * Throws `GitignoredPathError` when ignored; returns silently otherwise.
 */
export async function assertAgentMayRead(
  workspace: GitignoreGateWorkspace | null | undefined,
  path: string,
  projectId?: string | null
): Promise<void> {
  if (!workspace || !path || typeof workspace.resolvePath !== 'function') return

  let resolved: { rootId: string | null; relativePath: string; rootsUnknown?: boolean }
  try {
    resolved = await workspace.resolvePath(path, projectId)
  } catch {
    // Unresolvable path — let the caller's own resolution report it.
    return
  }
  if (resolved.rootsUnknown) return

  // Mounted root (FS Access or native host): reuse the runtime's ignore check,
  // which loads .gitignore files from the disk root and its ancestors.
  if (resolved.rootId) {
    if (typeof workspace.isGitIgnoredPath !== 'function') return
    try {
      if (await workspace.isGitIgnoredPath(resolved.relativePath, null, resolved.rootId, 'file')) {
        throw new GitignoredPathError(path)
      }
    } catch (error) {
      if (isGitignoredPathError(error)) throw error
      // Ignore rules unavailable for this root — fail open.
    }
    return
  }

  // Browser-only (OPFS) path: read ancestor .gitignore files from the workspace
  // overlay itself (e.g. a git repository created in an OPFS folder).
  if (await isOpfsPathIgnored(workspace, resolved.relativePath, projectId)) {
    throw new GitignoredPathError(path)
  }
}

async function isOpfsPathIgnored(
  workspace: GitignoreGateWorkspace,
  relativePath: string,
  projectId?: string | null
): Promise<boolean> {
  if (typeof workspace.readFile !== 'function') return false
  const segments = relativePath.split('/').filter(Boolean)
  // A top-level file has no directory scope for a .gitignore to live in.
  if (segments.length < 2) return false

  const rules: GitIgnoreRule[] = []
  for (let depth = 1; depth < segments.length; depth++) {
    const dir = segments.slice(0, depth).join('/')
    try {
      const result = await workspace.readFile(`${dir}/.gitignore`, null, { projectId })
      if (typeof result.content === 'string' && result.content) {
        rules.push(...parseGitIgnore(result.content, dir))
      }
    } catch {
      // Optional .gitignore — keep walking.
    }
  }
  return rules.length > 0 && isGitIgnored(relativePath, rules, 'file')
}

/**
 * Convenience wrapper for callers that only hold a workspace id (tools that
 * bypass the workspace VFS backend). Resolves the runtime and applies the gate.
 */
export async function assertAgentMayReadWorkspacePath(
  workspaceId: string | null | undefined,
  projectId: string | null | undefined,
  path: string
): Promise<void> {
  if (!workspaceId) return
  let workspace: GitignoreGateWorkspace | null = null
  try {
    const { getWorkspaceManager } = await import('@/opfs')
    const manager = await getWorkspaceManager()
    workspace = (await manager.getWorkspace(
      workspaceId
    )) as unknown as GitignoreGateWorkspace | null
  } catch {
    return
  }
  await assertAgentMayRead(workspace, path, projectId)
}
