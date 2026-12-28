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

  it('parses rawResult JSON when result is missing', () => {
    const envelope = { ok: true, data: { diff: { files: [] } } }
    expect(parseToolEnvelope(makeCtx({ result: null, rawResult: JSON.stringify(envelope) }))).toEqual(
      envelope
    )
  })

  it('returns null for invalid rawResult', () => {
    expect(parseToolEnvelope(makeCtx({ result: null, rawResult: '{bad' }))).toBeNull()
  })

  it('returns null when no result is available', () => {
    expect(parseToolEnvelope(makeCtx())).toBeNull()
  })
})
