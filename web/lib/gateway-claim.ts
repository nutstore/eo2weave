/**
 * Shared gateway monthly-claim helper.
 *
 * Extracted from byte-identical copies in MonthlyClaimBanner and
 * ProviderManager (issue #626) so the claim-eligibility rule has one home.
 */

import type { GatewayMonthlyClaim } from '@/agent/providers/llm-gateway-auth'

/** Positive-integer estimate only; null/0/negative → amount-less phrasing. */
export function claimableAmount(claim: GatewayMonthlyClaim): number | null {
  return typeof claim.claimable_credit === 'number' &&
    Number.isInteger(claim.claimable_credit) &&
    claim.claimable_credit > 0
    ? claim.claimable_credit
    : null
}
