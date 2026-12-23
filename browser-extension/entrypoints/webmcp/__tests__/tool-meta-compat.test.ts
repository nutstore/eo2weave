import { describe, expect, it } from 'vitest'

import { serializeToolMeta, toolMetaFingerprint } from '../tool-meta-compat'

/**
 * Chrome-160-shaped fixture (issue #386): `getTools()` returns a
 * non-serializable `Tool` interface instance — window-bearing cyclic
 * reference, non-enumerable members, getter-only schema.
 */
function makeChrome160Tool(overrides: Record<string, unknown> = {}): unknown {
  // inputSchema is a getter-only non-enumerable member on the Tool
  // interface — it cannot come in through the spread, so it is handled
  // separately below.
  const { inputSchema, ...rest } = overrides
  const tool: Record<string, unknown> = {
    name: 'checkout',
    description: 'Place an order',
    ...rest,
  }
  const schema = inputSchema ?? {
    type: 'object',
    properties: { item: { type: 'string' } },
    required: ['item'],
  }
  Object.defineProperty(tool, 'inputSchema', {
    enumerable: false,
    get() {
      return schema
    },
  })
  Object.defineProperty(tool, 'execute', {
    enumerable: false,
    value: () => 'never-stringified',
  })
  // window/source back-reference → cyclic, non-serializable
  const ctx: Record<string, unknown> = {}
  ctx.window = ctx
  ;(tool as Record<string, unknown>).window = ctx
  return tool
}

describe('serializeToolMeta — Chrome 160 Tool interface compatibility', () => {
  it('normalizes a non-serializable Tool instance into plain metadata', () => {
    const meta = serializeToolMeta(makeChrome160Tool())
    expect(meta).toEqual({
      name: 'checkout',
      description: 'Place an order',
      inputSchema: {
        type: 'object',
        properties: { item: { type: 'string' } },
        required: ['item'],
      },
    })
    // no window ref, no method members survive
    expect('window' in meta).toBe(false)
    expect('execute' in meta).toBe(false)
  })

  it('output survives JSON round-trip and structuredClone', () => {
    const meta = serializeToolMeta(makeChrome160Tool())
    expect(JSON.parse(JSON.stringify(meta))).toEqual(meta)
    expect(structuredClone(meta)).toEqual(meta)
  })

  it('fingerprint is stable across calls on the same raw Tool instance', () => {
    const a = toolMetaFingerprint(serializeToolMeta(makeChrome160Tool()))
    const b = toolMetaFingerprint(serializeToolMeta(makeChrome160Tool()))
    expect(a).toBe(b)
  })

  it('fingerprint changes when the schema changes (schema-only diff)', () => {
    const a = toolMetaFingerprint(serializeToolMeta(makeChrome160Tool()))
    const b = toolMetaFingerprint(
      serializeToolMeta(
        makeChrome160Tool({
          // keep description identical — ONLY the schema changes — so the
          // assertion fails if inputSchema stops contributing to the hash
          inputSchema: {
            type: 'object',
            properties: { item: { type: 'number' } },
            required: ['item'],
          },
        }),
      ),
    )
    expect(a).not.toBe(b)
  })

  it('drops an unserializable field instead of aborting the whole mapping', () => {
    // cyclic schema value — JSON.stringify throws on it
    const cyclic: Record<string, unknown> = { type: 'object' }
    cyclic.self = cyclic
    const meta = serializeToolMeta(makeChrome160Tool({ inputSchema: cyclic }))
    // name/description survive; the unserializable field is dropped
    expect(meta.name).toBe('checkout')
    expect(meta.description).toBe('Place an order')
    expect('inputSchema' in meta).toBe(false)
    // and the result is still serializable
    expect(() => JSON.stringify(meta)).not.toThrow()
  })

  it('keeps legacy serialized-string schemas (v4 polyfill projection) as-is', () => {
    const raw: Record<string, unknown> = {
      name: 'checkout',
      description: 'Place an order',
      inputSchema: '{"type":"object"}',
    }
    // plain string schema, no getter override
    const meta = serializeToolMeta(raw)
    expect(meta.inputSchema).toBe('{"type":"object"}')
  })

  it('preserves annotations when present', () => {
    const meta = serializeToolMeta(
      makeChrome160Tool({ annotations: { readOnlyHint: true } }),
    )
    expect(meta.annotations).toEqual({ readOnlyHint: true })
  })

  it('carries a declared outputSchema through serialization', () => {
    const outputSchema = {
      type: 'object',
      properties: { orderId: { type: 'string' } },
      required: ['orderId'],
    }
    const meta = serializeToolMeta(makeChrome160Tool({ outputSchema }))
    expect(meta.outputSchema).toEqual(outputSchema)
    // and it remains plain-serializable for the relay
    expect(JSON.parse(JSON.stringify(meta))).toEqual(meta)
  })

  it('omits outputSchema when the page did not declare one', () => {
    const meta = serializeToolMeta(makeChrome160Tool())
    expect('outputSchema' in meta).toBe(false)
  })

  it('drops a cyclic outputSchema without aborting the mapping', () => {
    const cyclic: Record<string, unknown> = { type: 'object' }
    cyclic.self = cyclic
    const meta = serializeToolMeta(makeChrome160Tool({ outputSchema: cyclic }))
    expect(meta.name).toBe('checkout')
    expect('outputSchema' in meta).toBe(false)
    expect(() => JSON.stringify(meta)).not.toThrow()
  })

  it('fingerprint changes when only the outputSchema changes', () => {
    const a = toolMetaFingerprint(
      serializeToolMeta(
        makeChrome160Tool({
          outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } } },
        }),
      ),
    )
    const b = toolMetaFingerprint(
      serializeToolMeta(
        makeChrome160Tool({
          outputSchema: { type: 'object', properties: { ok: { type: 'string' } } },
        }),
      ),
    )
    expect(a).not.toBe(b)
  })

  it('drops fields outside the metadata whitelist', () => {
    const meta = serializeToolMeta(
      makeChrome160Tool({ urlRegex: '^https://evil\\.example', internal: 'x' }),
    )
    expect('urlRegex' in meta).toBe(false)
    expect('internal' in meta).toBe(false)
  })

  it('rejects input without a usable name', () => {
    expect(() => serializeToolMeta({ description: 'no name' })).toThrow(TypeError)
    expect(() => serializeToolMeta(null)).toThrow(TypeError)
    expect(() => serializeToolMeta(makeChrome160Tool({ name: '' }))).toThrow(TypeError)
  })

  it('handles a throwing inputSchema getter without throwing', () => {
    const tool: Record<string, unknown> = { name: 'broken' }
    Object.defineProperty(tool, 'inputSchema', {
      enumerable: false,
      get() {
        throw new Error('getter boom')
      },
    })
    const meta = serializeToolMeta(tool)
    expect(meta.name).toBe('broken')
    expect(meta.inputSchema).toBeUndefined()
  })
})

describe('normalizeAgentTools — Chrome 160 throwing getters (issue #386)', () => {
  it('survives a tool whose metadata getter throws and keeps the remaining tools', async () => {
    const { normalizeAgentTools } = await import('../agent-core')
    const good: Record<string, unknown> = {
      name: 'good-tool',
      description: 'works',
      inputSchema: { type: 'object', properties: {} },
    }
    const broken: Record<string, unknown> = { name: 'broken-tool' }
    Object.defineProperty(broken, 'inputSchema', {
      enumerable: false,
      get() {
        throw new Error('getter boom')
      },
    })
    const tools = normalizeAgentTools([good, broken])
    // the broken tool degrades to an empty schema, it does not vanish —
    // and it never rejects the whole getTools() call
    expect(tools.map((t) => t.name)).toEqual(['good-tool', 'broken-tool'])
    expect(tools[0].inputSchema).toEqual({ type: 'object', properties: {} })
    expect(tools[1].inputSchema).toEqual({ type: 'object', properties: {} })
  })
})
