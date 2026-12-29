import type { JsEnvironment } from '@creatorweave/js-stdlib'
import type { ToolContext } from '@/agent/tools/tool-types'
import { shellWorkspace } from '@/agent/tools/bash-worker/workspace'
import { WorkerVfsBridgeFs } from '@/agent/tools/bash-worker/worker-vfs-bridge'
import { handleVfsRpc } from '@/agent/tools/bash-worker/vfs-rpc-handler'

/** No shell grant means no file modules, even if a project happens to be open. */
export async function codeEnvironment(context: ToolContext): Promise<JsEnvironment> {
  const access = context.codeTools?.fileAccess
  if (!access?.()) return { cwd: '/workspace' }
  const { defaultCwd, rootNames, handlerConfig } = await shellWorkspace(context)
  const fs = new WorkerVfsBridgeFs(
    async (request) => {
      const current = access()
      if (!current) throw new Error('Workspace access unavailable')
      return handleVfsRpc(request, {
        ...handlerConfig,
        readOnly: handlerConfig.readOnly || current === 'read',
      })
    },
    rootNames,
    true,
    true,
    { ...handlerConfig, readOnly: handlerConfig.readOnly || access() !== 'write' }
  )
  return { cwd: defaultCwd, fs }
}
