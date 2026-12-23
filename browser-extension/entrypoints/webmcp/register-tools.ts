import { installWebMCP } from '@w3c/webmcp-polyfill'

export interface PageTool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  /** Expected output structure; must be a JSON object when present (the
   * polyfill rejects anything else at registration time). */
  outputSchema?: Record<string, unknown>
  annotations: Record<string, unknown>
  execute(args: Record<string, unknown>): Promise<unknown>
}

/** Shared registration path for bundled recipes and OPFS adapters. */
export async function registerPageTools(tools: PageTool[], controller: AbortController): Promise<void> {
  if (!(document as unknown as { modelContext: unknown }).modelContext) installWebMCP()
  const context = (document as unknown as {
    modelContext: { registerTool(tool: PageTool, options: { signal: AbortSignal }): Promise<void> }
  }).modelContext
  if (!context?.registerTool) throw new Error('WebMCP modelContext unavailable')
  try {
    for (const tool of tools) {
      controller.signal.throwIfAborted()
      await context.registerTool(tool, { signal: controller.signal })
    }
  } catch (error) {
    controller.abort()
    throw error
  }
}
