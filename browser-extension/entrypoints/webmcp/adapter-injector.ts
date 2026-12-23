import { parseDescriptors, type AdapterDescriptor } from '@creatorweave/shared/webmcp-adapter-protocol'
import { matchesToolUrl } from '@creatorweave/shared/webmcp-url'
import { registerPageTools } from './register-tools'
import { serializeToolMeta } from './tool-meta-compat'

/** Page registrations are proxies. Workflow source never enters the MAIN world. */
export function createAdapterInjector(
  getUrl: () => string,
  invoke: (tool: AdapterDescriptor, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>,
) {
  const active = new Map<string, { fingerprint: string; controller: AbortController }>()
  let queue = Promise.resolve()
  return (snapshot: unknown): Promise<void> => {
    const sync = async () => {
      const tools = parseDescriptors(snapshot).filter(tool => matchesToolUrl(tool.urlRegex, getUrl()))
      // Chrome 160: tools may arrive as non-serializable Tool interface
      // instances — fingerprint the normalized metadata, never the raw
      // object (issue #386). Routing fields (routeId/urlRegex) MUST be part
      // of the fingerprint: the execute closure captures the whole
      // descriptor, so an adapter that changes its route or URL rule while
      // keeping identical public metadata has to re-register — otherwise
      // the retained proxy keeps invoking the stale route.
      const wanted = new Map(tools.map(tool => [
        tool.name,
        JSON.stringify([tool.routeId, tool.urlRegex, serializeToolMeta(tool)]),
      ]))
      for (const [name, registration] of active) {
        if (wanted.get(name) === registration.fingerprint) continue
        registration.controller.abort()
        active.delete(name)
      }
      const failures: string[] = []
      for (const tool of tools) {
        if (active.has(tool.name)) continue
        const controller = new AbortController()
        try {
          await registerPageTools([{
            name: tool.name, description: tool.description, inputSchema: tool.inputSchema, annotations: {},
            // Forward the workflow's declared output contract so the page
            // registration exposes it to discovery (absent stays absent).
            ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
            execute: args => {
              controller.signal.throwIfAborted()
              if (!matchesToolUrl(tool.urlRegex, getUrl())) throw new Error('The current URL no longer matches this tool')
              // Registration belongs to the page; execution belongs to the SW.
              // Removing a proxy must not cancel an already-triggered workflow.
              return invoke(tool, args, new AbortController().signal)
            },
          }], controller)
          active.set(tool.name, { fingerprint: wanted.get(tool.name)!, controller })
        } catch (error) {
          controller.abort()
          failures.push(`${tool.name}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      if (failures.length) throw new Error(failures.join('\n'))
    }
    const result = queue.then(sync)
    queue = result.catch(() => {})
    return result
  }
}
