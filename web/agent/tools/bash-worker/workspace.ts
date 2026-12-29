import type { ToolContext } from '@/agent/tools/tool-types'
import type { VfsRpcHandlerConfig } from './vfs-rpc-handler'
import { WORKSPACE_MOUNT } from './bridge-shared'

/** Resolve exactly the same mounts and host permissions for Bash and run_code. */
export async function shellWorkspace(context: ToolContext) {
  const isPlanMode = (context.agentMode ?? 'act') === 'plan'

  // Resolve multi-root names
  // Direct conversations have NO folder authorization: their workspace must
  // never resolve host-project roots (the hidden host binding would leak
  // project files into /mnt). Skip root resolution entirely in direct mode.
  let rootNames: string[] = []
  if (!context.directMode) {
    try {
      const { getProjectRootRepository } =
        await import('@/sqlite/repositories/project-root.repository')
      const repo = getProjectRootRepository()
      if (context.projectId) {
        const roots = await repo.findByProject(context.projectId)
        rootNames = roots.map((r: { name: string }) => r.name)
      }
    } catch {
      // Root repository not available — single root
    }
  }

  // `/workspace` lists the mounted roots only. Browser-only (OPFS) top-level
  // folders are siblings of those roots in the file panel, so list them too —
  // otherwise `ls /workspace` hides folders the agent can actually read.
  if (rootNames.length > 0) {
    try {
      const { listWorkspaceOpfsTopLevelNames } = await import('@/opfs/workspace/opfs-top-level')
      for (const name of await listWorkspaceOpfsTopLevelNames(context.workspaceId)) {
        if (!rootNames.includes(name)) rootNames.push(name)
      }
    } catch {
      // OPFS listing unavailable — /workspace stays mounts-only
    }
  }

  const defaultCwd = rootNames.length > 0 ? `${WORKSPACE_MOUNT}/${rootNames[0]}` : WORKSPACE_MOUNT
  const handlerConfig: VfsRpcHandlerConfig = {
    workspaceId: context.workspaceId ?? null,
    // Direct conversations must not reach host-project files via /mnt:
    // strip the host project binding so the VFS handler scopes to the
    // workspace's own OPFS dir only.
    projectId: context.directMode ? null : (context.projectId ?? null),
    currentAgentId: context.currentAgentId ?? null,
    readOnly: isPlanMode,
    restrictAgentCoreFiles: context.isSubagent === true,
    onWorkspacePathsChanged: context.onWorkspacePathsChanged,
    // Same boundary for native directory access — a direct conversation has
    // no folder authorization, so never pass the (host-inherited) handle.
    directoryHandle: context.directMode ? null : context.directoryHandle,
  }

  return { defaultCwd, rootNames, handlerConfig }
}
