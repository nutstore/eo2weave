/**
 * Gateway monthly-claim helpers.
 *
 * `claimableAmount` decides whether the gateway's claim estimate is a real
 * number worth printing. It was duplicated verbatim in the claim banner
 * (`components/agent/MonthlyClaimBanner`) and the provider settings card
 * (`components/settings/ProviderManager`); one copy now, so the rule cannot
 * drift between the two surfaces that show the same prompt.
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
