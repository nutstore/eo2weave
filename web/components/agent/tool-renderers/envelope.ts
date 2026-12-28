import type { ToolRenderCtx } from './types'

export function parseToolEnvelope(ctx: ToolRenderCtx): Record<string, unknown> | null {
  if (ctx.result && typeof ctx.result === 'object') return ctx.result
  if (ctx.rawResult) {
    try {
      return JSON.parse(ctx.rawResult) as Record<string, unknown>
    } catch {
      /* ignore */
    }
  }
  return null
}
