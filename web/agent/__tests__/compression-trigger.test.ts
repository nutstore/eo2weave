import { describe, expect, it } from 'vitest'
import {
  COMPRESSION_TRIGGER_RATIO,
  CONTEXT_BUDGET_TIERS,
  CONTEXT_BUDGET_TIER_MIN_WINDOW,
  hasContextBudgetTiers,
  resolveContextBudgetRatio,
  resolveContextBudgetTiers,
  resolveContextBudgetTokens,
  resolveCompressionTriggerTokens,
  resolveDefaultContextBudgetRatio,
} from '../loop/context-compression'

describe('context budget tiers', () => {
  it('offers 300K / 600K / 900K for a 1M window', () => {
    expect(resolveContextBudgetTiers(1_000_000)).toEqual([300_000, 600_000, 900_000])
    expect(CONTEXT_BUDGET_TIERS).toEqual([0.3, 0.6, 0.9])
  })

  it('offers no tiers below a 1M window', () => {
    expect(hasContextBudgetTiers(CONTEXT_BUDGET_TIER_MIN_WINDOW - 1)).toBe(false)
    expect(hasContextBudgetTiers(CONTEXT_BUDGET_TIER_MIN_WINDOW)).toBe(true)
    for (const window of [128_000, 256_000, 400_000]) {
      expect(resolveContextBudgetTiers(window)).toEqual([])
      // No budget choice: the whole window is the budget, even if a tier ratio
      // was persisted while a large-window model was selected.
      expect(resolveContextBudgetTokens({ maxContextTokens: window })).toBe(window)
      expect(resolveContextBudgetRatio({ maxContextTokens: window, contextBudgetRatio: 0.3 })).toBe(
        1
      )
    }
  })

  it('defaults to the tier closest to the pre-tier gate', () => {
    // The old gate was min(90% of window, 400K): 1M → 400K, which is the 300K
    // tier; 2M → 400K, which is the 600K tier.
    expect(resolveDefaultContextBudgetRatio(1_000_000)).toBe(0.3)
    expect(resolveDefaultContextBudgetRatio(2_000_000)).toBe(0.3)
  })

  it('honours an explicit tier and falls back for anything else', () => {
    expect(
      resolveContextBudgetRatio({ maxContextTokens: 1_000_000, contextBudgetRatio: 0.6 })
    ).toBe(0.6)
    expect(
      resolveContextBudgetRatio({ maxContextTokens: 1_000_000, contextBudgetRatio: 0.42 })
    ).toBe(0.3)
    expect(
      resolveContextBudgetRatio({ maxContextTokens: 1_000_000, contextBudgetRatio: null })
    ).toBe(0.3)
  })
})

describe('resolveCompressionTriggerTokens', () => {
  it('triggers at the ratio of the selected budget, not of the window', () => {
    // 300K budget → 270K trigger on a 1M window.
    expect(
      resolveCompressionTriggerTokens({ maxContextTokens: 1_000_000, contextBudgetRatio: 0.3 })
    ).toBe(270_000)
    expect(
      resolveCompressionTriggerTokens({ maxContextTokens: 1_000_000, contextBudgetRatio: 0.9 })
    ).toBe(810_000)
  })

  it('uses the default tier when the user has not chosen one', () => {
    expect(resolveCompressionTriggerTokens({ maxContextTokens: 1_000_000 })).toBe(270_000)
  })

  it('keeps the plain ratio gate on small windows', () => {
    expect(resolveCompressionTriggerTokens({ maxContextTokens: 128_000 })).toBe(115_200)
    expect(resolveCompressionTriggerTokens({ maxContextTokens: 200_000 })).toBe(180_000)
  })

  it('reserves response capacity and a safety margin', () => {
    // 128K window, 32K reserved: the request limit (89.6K) is below the 115.2K
    // budget gate, so the request limit wins.
    expect(
      resolveCompressionTriggerTokens({
        maxContextTokens: 128_000,
        reserveTokens: 32_000,
      })
    ).toBe(89_600)
  })

  it('floors the threshold so it is an integer', () => {
    const trigger = resolveCompressionTriggerTokens({ maxContextTokens: 1001 })
    expect(trigger).toBe(Math.floor(1001 * COMPRESSION_TRIGGER_RATIO))
    expect(Number.isInteger(trigger)).toBe(true)
  })

  it('never returns zero for a degenerate window', () => {
    expect(resolveCompressionTriggerTokens({ maxContextTokens: 1 })).toBe(1)
  })
})
