import { describe, expect, it } from 'vitest'
import { claimableAmount } from '../gateway-claim'
import type { GatewayMonthlyClaim } from '@/agent/providers/llm-gateway-auth'

function claim(claimable_credit: number | null | undefined): GatewayMonthlyClaim {
  return { claim_month: '2026-12', status: 'not_claimed', claimable_credit }
}

describe('claimableAmount', () => {
  it('returns positive integers as-is', () => {
    expect(claimableAmount(claim(1))).toBe(1)
    expect(claimableAmount(claim(500))).toBe(500)
  })

  it('returns null for zero, negative, fractional and non-number values', () => {
    expect(claimableAmount(claim(0))).toBeNull()
    expect(claimableAmount(claim(-3))).toBeNull()
    expect(claimableAmount(claim(12.5))).toBeNull()
    expect(claimableAmount(claim(null))).toBeNull()
    expect(claimableAmount(claim(undefined))).toBeNull()
  })
})
