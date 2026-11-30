import { describe, expect, it } from 'vitest'

import { serializeToolMeta, toolMetaFingerprint } from '../tool-meta-compat'

/**
 * Chrome-160-shaped fixture (issue #386): `getTools()` returns a
 * non-serializable `Tool` interface instance — window-bearing cyclic
 * reference, non-enumerable members, getter-only schema.
 */
function makeChrome160Tool(overrides: Record<string, unknown> = {}): unknown {
  const tool: Record<string, unknown> = {
    name: 'checkout',
    description: 'Place an order',
    ...overrides,
  }
  Object.defineProperty(tool, 'inputSchema', {
    enumerable: false,
    get() {
      return {
        type: 'object',
        properties: { item: { type: 'string' } },
        required: ['item'],
      }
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

  it('fingerprint changes when the schema changes', () => {
    const a = toolMetaFingerprint(serializeToolMeta(makeChrome160Tool()))
    const b = toolMetaFingerprint(
      serializeToolMeta(
        makeChrome160Tool({ description: 'Place an order (v2)' }),
      ),
    )
    expect(a).not.toBe(b)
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
