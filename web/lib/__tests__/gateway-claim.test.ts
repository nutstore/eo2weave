import { describe, expect, it } from 'vitest'
import type { GatewayMonthlyClaim } from '@/agent/providers/llm-gateway-auth'
import { claimableAmount } from '../gateway-claim'

function claim(credit: unknown): GatewayMonthlyClaim {
  return { claimable_credit: credit } as unknown as GatewayMonthlyClaim
}

describe('claimableAmount', () => {
  it('returns a positive integer estimate as-is', () => {
    expect(claimableAmount(claim(1))).toBe(1)
    expect(claimableAmount(claim(120))).toBe(120)
  })

  it('returns null for zero, negative and fractional estimates', () => {
    expect(claimableAmount(claim(0))).toBeNull()
    expect(claimableAmount(claim(-5))).toBeNull()
    expect(claimableAmount(claim(12.5))).toBeNull()
  })

  it('returns null when the estimate is missing or not a number', () => {
    // null ≠ 0: the prompt must read as "no number", never as "nothing left".
    expect(claimableAmount(claim(undefined))).toBeNull()
    expect(claimableAmount(claim(null))).toBeNull()
    expect(claimableAmount(claim('30'))).toBeNull()
    expect(claimableAmount(claim(Number.NaN))).toBeNull()
  })
})
