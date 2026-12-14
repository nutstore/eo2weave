import { describe, expect, it, vi } from 'vitest'
import type { RateLimitsResponse } from '@/agent/providers/llm-gateway-auth'

/**
 * The 豆瓣 credit-gate rule.
 *
 * The rule is the whole product decision, so it is tested directly rather
 * than through the hook: every branch below is a case the product owner
 * called out, and a wrong verdict either blocks a user who can do nothing
 * about it (dead end) or lets a zero-credit request through to a failure.
 *
 * The store and provider modules are mocked away so importing the hook does
 * not drag in the settings/SQLite dependency chain.
 */

vi.mock('@/store/settings.store', () => ({ useSettingsStore: () => null }))
vi.mock('@/agent/providers/llm-gateway-provider', () => ({
  isLLMGatewayConfigured: () => false,
  hasStoredTokens: () => false,
  getGatewayAuthSessionGeneration: () => 0,
}))
vi.mock('@/agent/providers/gateway-rate-limits-cache', () => ({
  getGatewayRateLimits: vi.fn(),
  onGatewayRateLimitsInvalidated: () => () => {},
  subscribeGatewayRateLimits: () => () => {},
}))

const { isGatedBy } = await import('../useGatewayCreditGate')

function limits(overrides: Partial<RateLimitsResponse> = {}): RateLimitsResponse {
  return {
    uid: 'uid-1',
    available_credit: 0,
    credit_usage: { topup_packages: [] },
    ...overrides,
  }
}

describe('isGatedBy', () => {
  it('gates when credit is zero and the monthly grant is still claimable', () => {
    expect(
      isGatedBy(
        limits({
          available_credit: 0,
          monthly_claim: { claim_month: '2026-12', status: 'not_claimed', claimable_credit: 400 },
        }),
      ),
    ).toBe(true)
  })

  it('does not gate while the user still has credit', () => {
    expect(
      isGatedBy(
        limits({
          available_credit: 400,
          monthly_claim: { claim_month: '2026-12', status: 'not_claimed', claimable_credit: 400 },
        }),
      ),
    ).toBe(false)
  })

  it('does not gate when the grant was already claimed this month', () => {
    // Zero credit and nothing to claim: blocking here would be a dead end.
    expect(
      isGatedBy(
        limits({
          available_credit: 0,
          monthly_claim: { claim_month: '2026-12', status: 'claimed' },
        }),
      ),
    ).toBe(false)
  })

  it('does not gate on an unknown claim state', () => {
    expect(
      isGatedBy(
        limits({
          available_credit: 0,
          monthly_claim: { claim_month: '2026-12', status: 'unknown' },
        }),
      ),
    ).toBe(false)
  })

  it('does not gate on an older gateway that omits the claim hint', () => {
    expect(isGatedBy(limits({ available_credit: 0 }))).toBe(false)
  })

  it('does not gate when the balance is missing or not a number', () => {
    expect(
      isGatedBy(
        limits({
          available_credit: undefined as unknown as number,
          monthly_claim: { claim_month: '2026-12', status: 'not_claimed' },
        }),
      ),
    ).toBe(false)
  })
})
