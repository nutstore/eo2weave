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
const META_FIELDS = ['name', 'description', 'inputSchema', 'outputSchema', 'annotations'] as const

export interface SerializableToolMeta {
  name: string
  description?: string
  inputSchema?: Record<string, unknown> | string | null
  /** Expected output structure declared by the tool; absent when the page did not declare one. */
  outputSchema?: Record<string, unknown>
  annotations?: Record<string, unknown>
  [key: string]: unknown
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Structural copy via JSON round-trip; returns `undefined` when unserializable. */
function structuredJsonCopy(value: unknown): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(JSON.stringify(value))
    return isObject(parsed) ? parsed : undefined
  } catch {
    // Cyclic structure, BigInt, throwing toJSON getter… the field is
    // unserializable and must not abort tool-list normalization — drop it
    // and keep the rest of the metadata relayable.
    return undefined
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
      // as structured copies; unserializable objects are dropped so one bad
      // field can never abort the whole tool-list mapping.
      const parsed = structuredJsonCopy(value)
      if (parsed) (out as Record<string, unknown>)[field] = parsed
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
  try {
    const out = JSON.stringify(meta)
    return out ?? String(meta)
  } catch {
    // Normalized metadata is serializable by construction; the catch is a
    // paranoid guard for exotic getters and never the expected path.
    return '<non-serializable>'
  }
}
