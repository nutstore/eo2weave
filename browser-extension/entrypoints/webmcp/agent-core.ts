// ============================================================
// WebMCP page-agent core — shared page-API resolution logic.
//
// Single source of truth for "how do we read tools off THIS page":
//   1. webmcp-injected.content.ts (static MAIN-world content
//      script, mcp-b style) — uses resolveAgentApi() below.
//   2. page-api.ts's runWebMCPPageProbe — the legacy one-shot
//      probe injected via chrome.scripting.executeScript for
//      tabs opened before the extension (re)loaded (no static
//      content script inside). It must remain DEPENDENCY-FREE:
//      executeScript serializes `func` into the page without
//      any module imports. Both call sites therefore keep
//      inlined copies of the document.modelContext access; keep them
//      semantically in sync.
//
// This module is only imported by the static content script.
// ============================================================

import type { WebMCPApiMode } from './types'
import type { WebMCPAgentToolMeta } from './relay-protocol'
import {
  WEBMCP_POLYFILL_MARKER,
  isArgumentFormatRejection,
  shouldSerializeToolArgs,
} from './call-format'

export interface ResolvedAgentApi {
  mode: WebMCPApiMode
  /** Subscribe to toolset changes; returns an unsubscribe. */
  onToolsChanged: (listener: () => void) => () => void
  getTools: () => Promise<WebMCPAgentToolMeta[]>
  executeToolByName: (toolName: string, args: Record<string, unknown>) => Promise<unknown>
}

function normalizeSchema(inputSchema: unknown): Record<string, unknown> {
  try {
    if (typeof inputSchema === 'string') {
      const parsed = JSON.parse(inputSchema)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    }
    if (inputSchema && typeof inputSchema === 'object' && !Array.isArray(inputSchema)) {
      return inputSchema as Record<string, unknown>
    }
  } catch {
    // A Chrome-160 Tool interface member can be a THROWING getter: reading
    // `tool.inputSchema` must never reject getTools() — degrade to the empty
    // object schema so the rest of the toolset is still discoverable.
  }
  return { type: 'object', properties: {} }
}

function safeGet(tool: any, field: string): unknown {
  try {
    return tool?.[field]
  } catch {
    // Throwing getter on the native Tool interface — treat as absent.
    return undefined
  }
}

function safeGetString(tool: any, field: string): string | undefined {
  const value = safeGet(tool, field)
  return typeof value === 'string' ? value : undefined
}

function safeGetAnnotations(tool: any):
  | { readOnlyHint?: boolean; untrustedContentHint?: boolean }
  | undefined {
  const annotations = safeGet(tool, 'annotations')
  if (!annotations || typeof annotations !== 'object') return undefined
  return {
    readOnlyHint: !!safeGet(annotations, 'readOnlyHint'),
    untrustedContentHint: !!safeGet(annotations, 'untrustedContentHint'),
  }
}

// Declared-only: a missing outputSchema must stay absent (never fabricated);
// a Chrome-160 throwing getter degrades to "not declared".
function safeGetOutputSchema(tool: any): Record<string, unknown> | undefined {
  const value = safeGet(tool, 'outputSchema')
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return undefined
}

export function normalizeAgentTools(tools: unknown): WebMCPAgentToolMeta[] {
  if (!Array.isArray(tools)) return []
  return tools
    .filter((tool) => (safeGetString(tool, 'name') ?? '').trim().length > 0)
    .map((tool) => ({
      name: safeGetString(tool, 'name') as string,
      description: safeGetString(tool, 'description') ?? '',
      inputSchema: normalizeSchema(safeGet(tool, 'inputSchema')),
      ...(safeGetOutputSchema(tool) ? { outputSchema: safeGetOutputSchema(tool) } : {}),
      annotations: safeGetAnnotations(tool),
    }))
}

/**
 * Invoke without retrying: pick the argument contract before the call so a
 * side-effecting tool is never executed twice. Serialized JSON input is used
 * for the marked legacy v4 polyfill AND for any context whose getTools()
 * hands out string schemas (legacy native Chromium); everything else (v6
 * polyfill, current native Chromium) receives objects.
 */
function callExecuteTool(
  modelContext: any,
  targetTool: any,
  args: Record<string, unknown>,
  serialize: boolean,
): Promise<unknown> {
  const input = serialize ? JSON.stringify(args || {}) : args || {}
  return modelContext.executeTool(targetTool, input)
}

/**
 * Call a tool with the predicted argument format.
 *
 * Retry policy (security-first): the wrapper never re-dispatches after a
 * tool-visible failure. On the object-input path a non-object payload is
 * rejected by local pre-dispatch validation BEFORE any executeTool call —
 * so if the serialized flip also rejects, the tool still never ran, and
 * the error propagates. Serialized-path rejections come from the page and
 * could mean the tool already executed (it controls both its hint and its
 * error text), so they are never retried. This also removes the dependency
 * on page-provided annotations, which v6 polyfill's getTools() may omit
 * entirely.
 */
async function invokeToolWithFormat(
  modelContext: any,
  targetTool: any,
  args: Record<string, unknown>,
): Promise<unknown> {
  const serialize = shouldSerializeToolArgs(
    targetTool?.inputSchema,
    modelContext?.[WEBMCP_POLYFILL_MARKER],
  )
  if (!serialize && (args === null || typeof args !== 'object')) {
    // Local pre-dispatch validation: the object boundary (v6 polyfill's
    // isObject gate) would reject this payload before running the tool, so
    // the wrapper rejects it itself — executeTool is never called with a
    // payload that cannot run — and the serialized retry is provably the
    // tool's FIRST and only invocation.
    try {
      return await callExecuteTool(modelContext, targetTool, args, true)
    } catch (error) {
      if (!isArgumentFormatRejection(error)) throw error
      throw new TypeError(`inputObject must be an object: ${typeof args}`)
    }
  }
  return callExecuteTool(modelContext, targetTool, args, serialize)
}

/** Resolve the current document.modelContext WebMCP API. */
export function resolveAgentApi(): ResolvedAgentApi | null {
  const createImperativeApi = (modelContext: any, mode: WebMCPApiMode) => {
    if (
      !modelContext?.getTools ||
      typeof modelContext.getTools !== 'function' ||
      !modelContext?.executeTool ||
      typeof modelContext.executeTool !== 'function'
    ) {
      return null
    }

    return {
      mode,
      onToolsChanged: (listener: () => void) => {
        // 'toolchange' is the standard WebMCP change event name (spec draft);
        // when the page context lacks event support, the agent falls back
        // to its own diff-polling loop (see webmcp-injected.content.ts).
        const anyCtx = modelContext as any
        if (typeof anyCtx.addEventListener === 'function') {
          anyCtx.addEventListener('toolchange', listener)
          return () => {
            try {
              anyCtx.removeEventListener('toolchange', listener)
            } catch {
              // ignore
            }
          }
        }
        return () => {}
      },
      getTools: async () => normalizeAgentTools(await modelContext.getTools()),
      executeToolByName: async (toolName: string, args: Record<string, unknown>) => {
        const tools = await modelContext.getTools()
        const targetTool = Array.isArray(tools)
          ? tools.find((tool: any) => tool?.name === toolName)
          : null
        if (!targetTool) {
          throw new Error(`Tool not found in tab: ${toolName}`)
        }
        return invokeToolWithFormat(modelContext, targetTool, args || {})
      },
    }
  }

  return createImperativeApi((document as any)?.modelContext, 'documentModelContext')
}
