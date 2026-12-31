import type { ToolRenderCtx } from './types'

export function parseToolEnvelope(ctx: ToolRenderCtx): Record<string, unknown> | null {
  if (ctx.result && typeof ctx.result === 'object' && !Array.isArray(ctx.result)) {
    return ctx.result
  }
  if (ctx.rawResult) {
    try {
      const parsed: unknown = JSON.parse(ctx.rawResult)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch (e) {
      // Keep a diagnostic signal for malformed tool output (streaming partials are normal, so warn not error)
      console.warn(
        '[tool-renderers] rawResult JSON.parse failed:',
        (e as Error).message,
        'type:',
        typeof ctx.rawResult,
        'length:',
        ctx.rawResult.length,
        'first 200 chars:',
        ctx.rawResult.slice(0, 200)
      )
    }
  }
  return null
}
