import { toolErrorJson } from './tool-envelope'
import type { ToolContext } from './tool-types'
import { isVfsPath } from './vfs-resolver'
import { isWorkspaceOpfsTopLevelEntry, listWorkspaceOpfsTopLevelNames } from '@/opfs/workspace/opfs-top-level'

function isPythonMountPath(input: string): boolean {
  const normalized = input.trim().replace(/\\/g, '/')
  return (
    normalized === '/mnt'
    || normalized.startsWith('/mnt/')
    || normalized === '/mnt_assets'
    || normalized.startsWith('/mnt_assets/')
  )
}

export interface NonPythonPathRewrite {
  rewrittenPath: string
  rewritten: boolean
}

export function rewritePythonMountPathForNonPythonTool(path: unknown): NonPythonPathRewrite | null {
  if (typeof path !== 'string') return null
  const normalized = path.trim().replace(/\\/g, '/')
  if (!isPythonMountPath(normalized)) return null

  // /mnt/{rootName}/... -> {rootName}/...
  if (normalized.startsWith('/mnt/')) {
    return {
      rewrittenPath: normalized.slice('/mnt/'.length),
      rewritten: true,
    }
  }

  // /mnt_assets/... -> vfs://assets/...
  if (normalized === '/mnt_assets') {
    return { rewrittenPath: 'vfs://assets/', rewritten: true }
  }
  if (normalized.startsWith('/mnt_assets/')) {
    return {
      rewrittenPath: `vfs://assets/${normalized.slice('/mnt_assets/'.length)}`,
      rewritten: true,
    }
  }

  // /mnt -> workspace root (empty relative path)
  if (normalized === '/mnt') {
    return { rewrittenPath: '', rewritten: true }
  }

  return null
}

/**
 * Validate that a workspace-relative path starts with a known top-level entry:
 * a mounted (local disk) root name, or a browser-only (OPFS) top-level folder —
 * the file panel lists both at the same level.
 *
 * Returns an error JSON string when the first segment is neither, or null when
 * the path is fine. Skips vfs:// paths (they have their own namespace routing).
 */
export async function validateRootPrefix(
  toolName: string,
  path: string,
  context: ToolContext
): Promise<string | null> {
  // Skip vfs:// paths — they have their own namespace routing
  if (isVfsPath(path)) return null

  const projectId = context.projectId
  if (!projectId) return null

  try {
    const { getProjectRootRepository } = await import(
      '@/sqlite/repositories/project-root.repository'
    )
    const repo = getProjectRootRepository()
    const roots = await repo.findByProject(projectId)
    if (roots.length === 0) return null

    const rootNames = roots.map((r: { name: string }) => r.name)
    const firstSegment = path.replace(/\\/g, '/').split('/')[0]

    if (!firstSegment) return null

    // First segment matches a known root — valid
    if (rootNames.includes(firstSegment)) return null

    // A browser-only (OPFS) top-level folder is a legitimate sibling of the
    // mounted roots: `git-probe/hello.txt` lives in the workspace files/ dir.
    // Probe just this one segment — enumerating files/ on every tool call was
    // wasteful. The full listing is only needed for the error message below.
    if (await isWorkspaceOpfsTopLevelEntry(context.workspaceId, firstSegment)) return null
    const opfsNames = await listWorkspaceOpfsTopLevelNames(context.workspaceId)
    if (opfsNames.includes(firstSegment)) return null

    // Neither — reject with a helpful message
    const topLevel = [...rootNames, ...opfsNames]
    return toolErrorJson(
      toolName,
      'missing_root_prefix',
      `Path "${path}" does not start with a top-level folder of this workspace. Top-level entries: ${topLevel.map((n: string) => `"${n}"`).join(', ')}.`,
      {
        hint: `Prefix the path with one of the top-level folders listed by ls() — e.g. "${rootNames[0]}/${path}".`,
        details: {
          invalid_path: path,
          mounted_roots: rootNames,
          opfs_top_level: opfsNames,
        },
      }
    )
  } catch {
    // If root lookup fails, don't block the operation
    return null
  }
}
