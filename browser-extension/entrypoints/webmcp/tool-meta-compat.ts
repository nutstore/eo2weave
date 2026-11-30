/**
 * Chrome-160 tool-metadata compatibility helpers (issue #386).
 *
 * Chrome 160 changes WebMCP's `getTools()` to return a non-serializable
 * `Tool` interface: instances carry a window/source reference and their
 * members are not all enumerable own-properties. Consequences for code
 * that treats them as plain objects:
 *
 * - `JSON.stringify(tool)` throws (cyclic structure through the window ref)
 *   or degrades to `"{}"` (own enumerable set is empty) — fingerprints built
 *   on it collide or crash.
 * - Spread copies (`{...tool}`) silently drop members (methods, getters).
 * - `structuredClone` / `postMessage` reject the value outright.
 *
 * The durable shape our extension actually needs is the PLAIN metadata
 * projection (`WebMCPToolMeta`: name/description/inputSchema/annotations) —
 * execution is never driven by the discovery object (the background calls
 * `executeTool(modelContext, tool, …)` with the LIVE instance it just
 * fetched). So the fix is to normalize to plain metadata as early as
 * possible and never relay raw tool instances.
 */

/** Fields we copy from a tool-like object, in priority order. */
const META_FIELDS = ['name', 'description', 'inputSchema', 'annotations'] as const

export interface SerializableToolMeta {
  name: string
  description?: string
  inputSchema?: Record<string, unknown> | string | null
  annotations?: Record<string, unknown>
  [key: string]: unknown
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Best-effort stringify that never throws: non-serializable values collapse
 * to a stable placeholder so fingerprints stay deterministic across calls.
 */
function safeStringify(value: unknown): string {
  try {
    const out = JSON.stringify(value)
    return out ?? String(value)
  } catch {
    // Non-serializable (cyclic via window/source ref, throwing getter…).
    // Distinguish "present but unserializable" from "absent" — both map to
    // the same marker because the fingerprint only needs stability.
    return '<non-serializable>'
  }
}

/**
 * Normalize one tool-like object (native `Tool` interface instance, polyfill
 * projection, adapter descriptor, or already-plain metadata) into a plain,
 * serializable metadata object.
 *
 * - Field-whitelist copy: members we don't whitelist (methods, window
 *   references) are deliberately dropped — they never cross a context.
 * - `inputSchema` may be an object (native/polyfill) or a serialized string
 *   (legacy v4 projection); it is kept as-is when already plain. Callers
 *   that need an object run it through `normalizeSchema` downstream.
 * - Throws only when the input has no usable `name` — everything else is
 *   best-effort.
 */
export function serializeToolMeta(tool: unknown): SerializableToolMeta {
  if (!isObject(tool) || typeof tool.name !== 'string' || tool.name.length === 0) {
    throw new TypeError('serializeToolMeta: input is not a tool-like object with a name')
  }
  const out: SerializableToolMeta = { name: tool.name }
  for (const field of META_FIELDS) {
    if (field === 'name') continue
    let value: unknown
    try {
      value = tool[field]
    } catch {
      // Getter on the Tool interface may throw — treat as absent; the
      // discovery path still needs name/description, not the schema.
      continue
    }
    if (value === undefined) continue
    if (isObject(value)) {
      // Plain-object fields (schema, annotations) survive a JSON round-trip
      // as structured copies; non-serializable objects become the marker.
      const parsed: unknown = JSON.parse(safeStringify(value))
      if (isObject(parsed)) (out as Record<string, unknown>)[field] = parsed
    } else {
      (out as Record<string, unknown>)[field] = value
    }
  }
  return out
}

/**
 * Stable fingerprint over normalized metadata (issue #370's hash, fed with
 * `serializeToolMeta` output so a Chrome-160 Tool instance can be compared
 * without stringifying it directly).
 */
export function toolMetaFingerprint(meta: SerializableToolMeta): string {
  return safeStringify(meta)
}
