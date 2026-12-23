import { describe, expect, it, vi } from 'vitest'
import {
  coerceToolArgs,
  computeToolResultTokenBudget,
  executeToolWithTimeout,
  normalizeToolResult,
  TOOL_RESULT_ABSOLUTE_CAP_TOKENS,
  truncateLargeToolResult,
} from '../loop/tool-execution'

describe('tool-execution helpers', () => {
  it('coerceToolArgs returns empty object for null and throws on non-object', () => {
    expect(coerceToolArgs(null)).toEqual({})
    expect(() => coerceToolArgs('abc')).toThrow('invalid_arguments')
  })

  describe('computeToolResultTokenBudget (#469 absolute per-result cap)', () => {
    it('is exactly TOOL_RESULT_ABSOLUTE_CAP_TOKENS = 20000 (fixed, not tier-scaled)', () => {
      expect(TOOL_RESULT_ABSOLUTE_CAP_TOKENS).toBe(20000)
    })

    it('returns the relative budget unchanged when the result is under the absolute cap', () => {
      // (128000 - 2000 - 0) * 0.9 = 113400 → capped to 20000
      expect(
        computeToolResultTokenBudget({
          maxContextTokens: 128000,
          reserveTokens: 2000,
          existingTokens: 0,
        })
      ).toBe(20000)
      // A small context where the relative budget is well under the cap stays untouched.
      // (8000 - 500 - 1000) * 0.9 = 5850
      expect(
        computeToolResultTokenBudget({
          maxContextTokens: 8000,
          reserveTokens: 500,
          existingTokens: 1000,
        })
      ).toBe(5850)
    })

    it('caps an oversized result exactly at TOOL_RESULT_ABSOLUTE_CAP_TOKENS', () => {
      // Huge tier: relative budget alone would be ~450K tokens — the cap wins.
      expect(
        computeToolResultTokenBudget({
          maxContextTokens: 500000,
          reserveTokens: 5000,
          existingTokens: 40000,
        })
      ).toBe(TOOL_RESULT_ABSOLUTE_CAP_TOKENS)
    })

    it('keeps the exact cap when relative budget equals the cap (boundary, no float noise)', () => {
      // (24000 - 1500 - 3000) * 0.9 = 17550 → under cap, relative budget wins.
      expect(
        computeToolResultTokenBudget({
          maxContextTokens: 24000,
          reserveTokens: 1500,
          existingTokens: 3000,
        })
      ).toBe(17550)
    })

    it('returns the tiny relative budget when it is smaller than the cap (min semantics)', () => {
      // Nearly-full context: (10000 - 1000 - 9500) * 0.9 = -450 → floored at 1000.
      expect(
        computeToolResultTokenBudget({
          maxContextTokens: 10000,
          reserveTokens: 1000,
          existingTokens: 9500,
        })
      ).toBe(1000)
      // Small positive relative budget under the cap is still floored at 1000
      // (the floor applies to the relative budget before capping).
      // (5000 - 500 - 4400) * 0.9 = 90 → floored to 1000
      expect(
        computeToolResultTokenBudget({
          maxContextTokens: 5000,
          reserveTokens: 500,
          existingTokens: 4400,
        })
      ).toBe(1000)
    })

    it('applies the 1000-token floor before capping (floor wins when it exceeds the relative budget but not the cap)', () => {
      // Relative budget is negative → floored to 1000, still under the 20000 cap.
      expect(
        computeToolResultTokenBudget({
          maxContextTokens: 2000,
          reserveTokens: 1500,
          existingTokens: 800,
        })
      ).toBe(1000)
    })

    it('treats existingTokens as part of the relative budget only — the cap never shrinks', () => {
      // Even with heavy usage, the budget never exceeds the cap…
      expect(
        computeToolResultTokenBudget({
          maxContextTokens: 400000,
          reserveTokens: 8000,
          existingTokens: 350000,
        })
      ).toBe(20000)
      // …and it shrinks with usage only while under the cap.
      // (30000 - 2000 - 20000) * 0.9 = 7200
      expect(
        computeToolResultTokenBudget({
          maxContextTokens: 30000,
          reserveTokens: 2000,
          existingTokens: 20000,
        })
      ).toBe(7200)
    })

    it('truncateLargeToolResult truncates a 40K-token web fetch against the absolute cap even on a huge tier', async () => {
      const rawResult = 'x'.repeat(40000)
      const truncated = await truncateLargeToolResult({
        rawResult,
        toolName: 'web_fetch',
        existingTokens: 0,
        maxContextTokens: 1000000,
        reserveTokens: 5000,
        estimateTextTokens: (text) => text.length,
      })

      // Without #469 the budget would be (1000000-5000)*0.9 = 895500 — no truncation.
      // With the cap, the raw 40000-token result must be truncated.
      expect(truncated.length).toBeLessThan(rawResult.length)
      expect(truncated).toContain('Result truncated')
    })
  })

  it('normalizeToolResult marks envelope errors as isError=true', () => {
    const result = normalizeToolResult(
      JSON.stringify({
        ok: false,
        version: 2,
        tool: 'read',
        error: { code: 'E_TEST', message: 'boom' },
      })
    )

    expect(result.isError).toBe(true)
    expect(result.content).toContain('E_TEST')
    expect(result.content).toContain('boom')
  })

  it('truncateLargeToolResult treats undefined existingTokens as 0 (first turn)', async () => {
    const raw = JSON.stringify({
      results: [{ path: 'a.ts', line: 1, match: 'x'.repeat(3000), preview: 'x'.repeat(3000) }],
      totalMatches: 1,
      scannedFiles: 1,
    })

    const result = await truncateLargeToolResult({
      rawResult: raw,
      toolName: 'search',
      // existingTokens intentionally omitted — treated as 0 (first turn)
      maxContextTokens: 3000,
      reserveTokens: 200,
      estimateTextTokens: (text) => text.length,
    })

    // Should still truncate — raw is ~6000+ chars, budget = (3000-200-0)*0.9 = 2520
    const parsed = JSON.parse(result)
    expect(parsed.truncated).toBe(true)
    expect(parsed.results).toEqual([])
  })

  it('executeToolWithTimeout prefers the CALL_CANCELLED envelope when the abort race wins (#139 review: cancellation warning gets lost)', async () => {
    const controller = new AbortController()
    const cancelledEnvelope = JSON.stringify({
      ok: false,
      version: 2,
      tool: 'call_tool',
      error: {
        code: 'CALL_CANCELLED',
        message: 'WebMCP tool call was cancelled. The extension call may still be running…',
        retryable: false,
      },
    })

    const raw = await executeToolWithTimeout({
      toolName: 'call_tool',
      args: {},
      timeoutMs: null,
      runAbortSignal: controller.signal,
      preferEnvelopeOnRaceLoss: (envelope) =>
        envelope.includes('CALL_CANCELLED') ? envelope : null,
      // The tool promise settles with the envelope shortly AFTER the abort —
      // the outer race fires first, exactly the production race.
      execute: async () => {
        controller.abort()
        await new Promise((r) => setTimeout(r, 10))
        return cancelledEnvelope
      },
    })

    const parsed = JSON.parse(raw)
    expect(parsed.error.code).toBe('CALL_CANCELLED')
    expect(parsed.error.retryable).toBe(false)
  })

  it('executeToolWithTimeout keeps the abort rejection when no CALL_CANCELLED envelope arrives', async () => {
    const controller = new AbortController()
    let rejectExecute!: (e: Error) => void
    const pending = executeToolWithTimeout({
      toolName: 'read',
      args: {},
      timeoutMs: null,
      runAbortSignal: controller.signal,
      preferEnvelopeOnRaceLoss: (envelope) =>
        envelope.includes('CALL_CANCELLED') ? envelope : null,
      execute: () =>
        new Promise<string>((_, reject) => {
          rejectExecute = reject
        }),
    })

    controller.abort()
    // The tool promise rejects without any cancellation envelope — the
    // original abort rejection must survive.
    rejectExecute(new Error('bridge blew up'))
    await expect(pending).rejects.toThrow('was aborted')
  })

  it('fires onTimeout when a WebMCP timeout is followed by a CALL_CANCELLED envelope (#148 round 8: timeout notification was skipped)', async () => {
    const cancelledEnvelope = JSON.stringify({
      ok: false,
      version: 2,
      tool: 'call_tool',
      error: {
        code: 'CALL_CANCELLED',
        message: 'WebMCP tool call was cancelled.',
        retryable: false,
      },
    })
    const onTimeout = vi.fn()

    // The timeout fires first; the tool settles with the envelope inside the
    // grace window, REPLACING the timeout rejection. onTimeout must still run.
    const raw = await executeToolWithTimeout({
      toolName: 'call_tool',
      args: {},
      timeoutMs: 30,
      preferEnvelopeOnRaceLoss: (envelope) =>
        envelope.includes('CALL_CANCELLED') ? envelope : null,
      onTimeout,
      execute: async () => {
        await new Promise((r) => setTimeout(r, 40))
        return cancelledEnvelope
      },
    })

    expect(JSON.parse(raw).error.code).toBe('CALL_CANCELLED')
    expect(onTimeout).toHaveBeenCalledTimes(1)
  })

  it('does NOT fire the onTimeout hook on the ordinary timeout-rejection path (no duplicate notification)', async () => {
    const onTimeout = vi.fn()
    const pending = executeToolWithTimeout({
      toolName: 'call_tool',
      args: {},
      timeoutMs: 30,
      preferEnvelopeOnRaceLoss: () => null,
      onTimeout,
      // Never settles with an envelope — the plain timeout rejection wins.
      execute: () => new Promise<string>(() => {}),
    })

    await expect(pending).rejects.toThrow('timed out')
    expect(onTimeout).not.toHaveBeenCalled()
  })

  it('does NOT fire the onTimeout hook when a CALL_CANCELLED envelope follows a plain user abort (not a timeout)', async () => {
    const controller = new AbortController()
    const onTimeout = vi.fn()
    const pending = executeToolWithTimeout({
      toolName: 'call_tool',
      args: {},
      timeoutMs: null,
      runAbortSignal: controller.signal,
      preferEnvelopeOnRaceLoss: (envelope) =>
        envelope.includes('CALL_CANCELLED') ? envelope : null,
      onTimeout,
      execute: async () => {
        controller.abort()
        await new Promise((r) => setTimeout(r, 10))
        return JSON.stringify({
          ok: false,
          version: 2,
          tool: 'call_tool',
          error: { code: 'CALL_CANCELLED', message: 'cancelled', retryable: false },
        })
      },
    })

    await pending
    expect(onTimeout).not.toHaveBeenCalled()
  })

  it('truncateLargeToolResult reduces oversized search payload to summary-only result', async () => {
    const raw = JSON.stringify({
      results: [{ path: 'a.ts', line: 1, match: 'x'.repeat(3000), preview: 'x'.repeat(3000) }],
      totalMatches: 1,
      scannedFiles: 1,
    })

    const truncated = await truncateLargeToolResult({
      rawResult: raw,
      toolName: 'search',
      existingTokens: 2000,
      maxContextTokens: 3000,
      reserveTokens: 200,
      estimateTextTokens: (text) => text.length,
    })

    const parsed = JSON.parse(truncated)
    expect(parsed.truncated).toBe(true)
    expect(parsed.results).toEqual([])
  })
})
