/**
 * useGatewayCreditGate — "claim credits before asking" gate.
 *
 * Product rule (豆瓣 side-panel onboarding, 2026-12-14): block asking ONLY
 * when the user is on Nutstore AI, has ZERO available credit, AND the
 * monthly claim is still available. Every other combination stays ungated:
 *
 *   - another provider selected — the user's own key/model is outside our
 *     credit system, so we have no business blocking the question.
 *   - credit > 0 — nothing to claim for.
 *   - credit == 0 but already claimed this month — gating would be a dead
 *     end: the user cannot self-serve, and the only escape would be buying
 *     credits, which is a different prompt with different copy.
 *   - claim status 'unknown' — the gateway cannot read the receipt right
 *     now; never block on an unknown.
 *   - query failure — a quota probe that could not run must never block the
 *     composer.
 *
 * The reading is shared with the composer banners through
 * `gateway-rate-limits-cache`, so a claim made in Settings (or another tab)
 * flips the gate without a remount.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useSettingsStore } from '@/store/settings.store'
import {
  getGatewayAuthSessionGeneration,
  hasStoredTokens,
  isLLMGatewayConfigured,
} from '@/agent/providers/llm-gateway-provider'
import {
  getGatewayRateLimits,
  onGatewayRateLimitsInvalidated,
  subscribeGatewayRateLimits,
} from '@/agent/providers/gateway-rate-limits-cache'
import type { RateLimitsResponse } from '@/agent/providers/llm-gateway-auth'

export interface GatewayCreditGate {
  /** True only when the user must claim before asking. */
  gated: boolean
  /** Re-read the balance (call right after a successful claim). */
  refresh: () => void
}

/**
 * Single source of truth for the verdict, so the mount query, the
 * invalidation re-read and the committed-reading subscription cannot drift
 * apart. Exported for direct testing of the rule itself.
 */
export function isGatedBy(limits: RateLimitsResponse): boolean {
  const credit = typeof limits.available_credit === 'number' ? limits.available_credit : null
  return credit === 0 && limits.monthly_claim?.status === 'not_claimed'
}

export function useGatewayCreditGate(): GatewayCreditGate {
  const providerType = useSettingsStore((s) => s.providerType)
  const modelCredentialStatus = useSettingsStore((s) => s.modelCredentialStatus)
  const [gated, setGated] = useState(false)
  /** Guards one in-flight query across effect re-runs. */
  const inFlightRef = useRef(false)

  const isGatewaySelected = providerType === 'llm-gateway'

  const query = useCallback(async () => {
    if (!isLLMGatewayConfigured() || !hasStoredTokens()) {
      setGated(false)
      return
    }
    // Fence against a login/logout landing while the request is in flight:
    // the cache refuses to COMMIT a superseded response but still resolves
    // it to the awaiting caller, so the new account would briefly inherit
    // the previous account's verdict.
    const generation = getGatewayAuthSessionGeneration()
    try {
      const limits = await getGatewayRateLimits()
      if (generation !== getGatewayAuthSessionGeneration()) return
      setGated(isGatedBy(limits))
    } catch {
      // Transient failure: stay ungated. A quota probe that could not run
      // must not lock the composer.
      setGated(false)
    }
  }, [])

  const runQuery = useCallback(() => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    void query().finally(() => {
      inFlightRef.current = false
    })
  }, [query])

  useEffect(() => {
    if (!isGatewaySelected) {
      setGated(false)
      return
    }
    runQuery()
  }, [isGatewaySelected, modelCredentialStatus, runQuery])

  // A claim made elsewhere drops the cached reading without a replacement.
  useEffect(() => {
    if (!isGatewaySelected) return
    return onGatewayRateLimitsInvalidated(runQuery)
  }, [isGatewaySelected, runQuery])

  // Any committed reading (another banner's query, a claim, a tab-visible
  // refresh) is authoritative — follow it instead of re-fetching.
  useEffect(() => {
    if (!isGatewaySelected) return
    return subscribeGatewayRateLimits((limits) => setGated(isGatedBy(limits)))
  }, [isGatewaySelected])

  return { gated, refresh: runQuery }
}
