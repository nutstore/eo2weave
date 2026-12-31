import { describe, expect, it } from 'vitest'
import { parseToolEnvelope } from '../envelope'
import type { ToolRenderCtx } from '../types'

function makeCtx(overrides: Partial<ToolRenderCtx> = {}): ToolRenderCtx {
  return {
    toolName: 'snapshot_diff',
    args: {},
    rawArgs: '{}',
    result: null,
    rawResult: undefined,
    isExecuting: false,
    isStreaming: false,
    isError: false,
    ...overrides,
  }
}

describe('parseToolEnvelope', () => {
  it('returns ctx.result when it is an object', () => {
    const result = { ok: true, data: { output: 'hi' } }
    expect(parseToolEnvelope(makeCtx({ result }))).toBe(result)
  })

  it('returns null when ctx.result is an array (not an envelope)', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(parseToolEnvelope(makeCtx({ result: [1, 2] as any }))).toBeNull()
  })

  it('parses rawResult JSON when result is missing', () => {
    const envelope = { ok: true, data: { diff: { files: [] } } }
    expect(
      parseToolEnvelope(makeCtx({ result: null, rawResult: JSON.stringify(envelope) }))
    ).toEqual(envelope)
  })

  it('returns null when rawResult parses to an array (not an envelope)', () => {
    expect(parseToolEnvelope(makeCtx({ result: null, rawResult: '[1,2,3]' }))).toBeNull()
  })

  it('returns null when rawResult parses to a scalar (not an envelope)', () => {
    expect(parseToolEnvelope(makeCtx({ result: null, rawResult: '"just a string"' }))).toBeNull()
    expect(parseToolEnvelope(makeCtx({ result: null, rawResult: '42' }))).toBeNull()
    expect(parseToolEnvelope(makeCtx({ result: null, rawResult: 'null' }))).toBeNull()
  })

  it('returns null for invalid rawResult', () => {
    expect(parseToolEnvelope(makeCtx({ result: null, rawResult: '{bad' }))).toBeNull()
  })

  it('returns null when no result is available', () => {
    expect(parseToolEnvelope(makeCtx())).toBeNull()
  })
})
