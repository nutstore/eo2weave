/**
 * MonthlyClaimBanner — composer-top claim prompt, styled to match the
 * product prototype's "签到领积分" card (checkin-card in the design HTML).
 *
 * Visual spec copied from the prototype CSS (积分 - 每日签到引导.html):
 *   card      100% × 112px, border #cfe7e2, radius 15px,
 *             gradient linear-120deg #f3fbfa → #f6fbff,
 *             shadow 0 8px 24px rgba(35,112,103,.06), padding 17px 20px
 *   title     16px/1.35 #20332f (h2 bold)
 *   desc      14px/1.55 #6e827d, credit icon 16px inline (vertical -3px)
 *   button    absolute right 18px, vertically centered, min 116×44,
 *             radius 10px, #218d7c → hover #197568, 16px/700 white,
 *             shadow 0 4px 11px rgba(33,141,124,.22)
 *   close     24×24 top-right #7d8882, 14px × stroke 1.8
 *   reopen    transparent text button 13px/650 #218d7c
 *
 * Density note: originally a faithful 1:1 replica of the prototype card
 * (112px, 16px title, absolute 116×44 CTA) per product instruction;
 * 2026-12-02 巍巍 unified all composer-top cards on the compact density
 * of ErrorActionCard (~56px single-line card, 14px title, 12px desc,
 * h-8 CTA). The green gradient + light-green border stay as the claim
 * card's identity (it's a marketing card, not an error card); the
 * prototype's metrics are preserved in git history if a 1:1 variant is
 * ever needed again.
 *
 * Behavior contract (monthly-claim integration docs):
 *  - Query gated on a stored gateway session (never fires without a Bearer
 *    credential) and re-runs when modelCredentialStatus flips (login in this
 *    tab or reconciled from another tab → banner appears without remount).
 *  - Renders nothing unless monthly_claim.status === 'not_claimed';
 *    'unknown' / old-gateway / query failure stay silent.
 *  - claimable_credit shows as the amount only when a positive integer;
 *    null renders the amount-less phrasing (null ≠ 0).
 *  - "立即签到" → submitMonthlyClaim; success toasts and the card hides
 *    (prototype: creditsClaimed → checkinCard.hidden — no persistent
 *    claimed banner). 409 claim_month_expired → re-read + retry once.
 *    403 denied → toast and stop prompting for this mount.
 *  - × dismiss → compact reopen text button (prototype checkin-reopen),
 *    session-only, never persisted (no-store contract).
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Icon } from '@/components/icons/hgi'
import { track } from '@/lib/analytics'
import { useSettingsStore } from '@/store/settings.store'
import {
  submitMonthlyClaim,
  isLLMGatewayConfigured,
  hasStoredTokens,
  getGatewayAuthSessionGeneration,
  type GatewayMonthlyClaim,
  type MonthlyClaimResponse,
} from '@/agent/providers/llm-gateway-provider'
import {
  getGatewayRateLimits,
  invalidateGatewayRateLimits,
  onGatewayRateLimitsInvalidated,
} from '@/agent/providers/gateway-rate-limits-cache'

export interface MonthlyClaimBannerProps {
  /** i18n translator from the host surface. */
  t: (key: string, params?: Record<string, string | number>) => string
  /** Called after a successful claim — parent may re-query its own quota UI. */
  onClaimed?: (credited: number) => void
  /**
   * Controlled dismissal: when true the banner renders the compact reopen
   * button instead of the card (prototype: "签到领积分" text button).
   */
  dismissed: boolean
  onDismiss: () => void
  onReopen: () => void
}

/** Positive-integer estimate only; null/0/negative → amount-less phrasing. */
function claimableAmount(claim: GatewayMonthlyClaim): number | null {
  return typeof claim.claimable_credit === 'number' &&
    Number.isInteger(claim.claimable_credit) &&
    claim.claimable_credit > 0
    ? claim.claimable_credit
    : null
}

/**
 * The gradient credit glyph from the prototype (credit-sparkles-gradient.svg,
 * 16×16, sits mid-sentence with vertical-align -3px). Inlined to avoid a new
 * static asset and to keep the unique gradient id scoped per instance.
 */
function CreditGlyph({ uid }: { uid: string }) {
  const fill = `url(#credit-glyph-${uid})`
  return (
    <svg
      viewBox="0 0 20 20"
      fill={fill}
      stroke="none"
      aria-hidden="true"
      className="mx-0.5 inline-block h-4 w-4 shrink-0 align-[-3px]"
    >
      <defs>
        <linearGradient
          id={`credit-glyph-${uid}`}
          x1="2"
          y1="22"
          x2="22"
          y2="2"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#168ff0" />
          <stop offset=".55" stopColor="#5e7af7" />
          <stop offset="1" stopColor="#9360ef" />
        </linearGradient>
      </defs>
      <path
        fillRule="evenodd"
        d="M11.610894,1.0962384C11.035465,-0.36541265,8.9660749,-0.36541265,8.3891077,1.0962384L6.6012769,5.624279C6.4258795,6.0704675,6.0720057,6.4243402,5.6258178,6.5997391L1.0962384,8.3891077C-0.36541265,8.9645357,-0.36541265,11.033926,1.0962384,11.610894L5.624279,13.398725C6.0700374,13.575447,6.4230156,13.928426,6.5997391,14.374185L8.3891077,18.903763C8.9645357,20.365414,11.033926,20.365414,11.610894,18.903763L13.398724,14.374183C13.574121,13.927995,13.927995,13.574121,14.374183,13.398724L18.903763,11.610894C20.365414,11.035465,20.365414,8.9660749,18.903763,8.3891077L14.374183,6.6012769C13.927995,6.4258795,13.574121,6.0720057,13.398724,5.6258178L11.610894,1.0962384Z"
        transform="matrix(.78 0 0 .78 2.2 1.2)"
      />
      <path
        fillRule="evenodd"
        d="M17.902723,19.725941C17.758865,20.091352,17.241518,20.091352,17.097277,19.725941L16.65032,18.593929C16.60647,18.482384,16.518002,18.393915,16.406454,18.350065L15.274059,17.902723C14.908647,17.758865,14.908647,17.241518,15.274059,17.097277L16.406071,16.650318C16.517509,16.606138,16.605755,16.517893,16.649935,16.406454L17.097277,15.274059C17.241135,14.908647,17.758482,14.908647,17.902723,15.274059L18.349682,16.406454C18.39353,16.518002,18.481998,16.60647,18.593546,16.650318L19.725941,17.097277C20.091354,17.241135,20.091354,17.758482,19.725941,17.902723L18.593546,18.34968C18.481998,18.39353,18.39353,18.481998,18.349682,18.593546L17.902723,19.725941Z"
        transform="matrix(1.1 0 0 1.1 -2.1 -16.1)"
      />
    </svg>
  )
}

export function MonthlyClaimBanner({
  t,
  onClaimed,
  dismissed,
  onDismiss,
  onReopen,
}: MonthlyClaimBannerProps) {
  const [claim, setClaim] = useState<GatewayMonthlyClaim | null>(null)
  const [claimLoading, setClaimLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  /** Set when the account is not allowed to claim — stop prompting forever (this mount). */
  const deniedRef = useRef(false)
  /** Guards one in-flight hint query across effect re-runs. */
  const queryInFlightRef = useRef(false)
  /** Unique gradient id per mount so co-mounted banners don't share defs. */
  const uidRef = useRef(`banner-${Math.random().toString(36).slice(2, 8)}`)
  /**
   * Permission gate: the claim endpoints require a gateway session — without
   * stored tokens there is no Bearer credential, so the query is not even
   * attempted. modelCredentialStatus flips to 'valid' when a login commits
   * (same tab via applyGatewayLoginTokens → the settings store; other tabs
   * via the session reconciler), so the banner appears right after login
   * without a remount — and claim state clears on logout.
   */
  const modelCredentialStatus = useSettingsStore((s) => s.modelCredentialStatus)

  const queryHint = useCallback(async () => {
    if (deniedRef.current) return
    // Fence against a login/logout landing while the request is in flight. The
    // cache already refuses to COMMIT a superseded response, but it still
    // resolves it to whoever was awaiting — so this component must check too,
    // otherwise the new account briefly shows the previous account's claim
    // state.
    const generation = getGatewayAuthSessionGeneration()
    setClaimLoading(true)
    try {
      const limits = await getGatewayRateLimits()
      if (generation !== getGatewayAuthSessionGeneration()) return
      const hint = limits.monthly_claim
      // Old gateway (no hint) / claimed / unknown → no banner. A query
      // failure leaves the previous hint untouched (stale-while-revalidate
      // is safe: no-store just means we must not persist it).
      if (!hint || hint.status !== 'not_claimed') {
        setClaim(null)
        return
      }
      setClaim(hint)
    } catch {
      // Transient failure: stay silent. The composer must not turn quota
      // probing into noise; the settings card surfaces credential errors
      // when the user actually opens it.
    } finally {
      setClaimLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!isLLMGatewayConfigured()) return
    if (!hasStoredTokens()) {
      setClaim(null)
      return
    }
    if (queryInFlightRef.current) return
    queryInFlightRef.current = true
    void queryHint().finally(() => {
      queryInFlightRef.current = false
    })
  }, [modelCredentialStatus, queryHint])

  // Re-read when the shared reading is invalidated without a replacement —
  // notably after a claim made in SETTINGS. This banner holds its own copy of
  // the claim hint and only queries on mount and on credential changes, so
  // without this it keeps rendering an actionable "claim" prompt after the
  // claim already happened elsewhere; clicking it then fails. The credit
  // banner has the same subscription (see CreditShortageBanner).
  useEffect(() => {
    return onGatewayRateLimitsInvalidated(() => {
      if (!isLLMGatewayConfigured() || !hasStoredTokens()) return
      if (queryInFlightRef.current) return
      queryInFlightRef.current = true
      void queryHint().finally(() => {
        queryInFlightRef.current = false
      })
    })
  }, [queryHint])

  const handleSubmit = useCallback(async () => {
    if (!claim || submitting) return
    setSubmitting(true)
    try {
      const month = claim.claim_month
      const result = await submitMonthlyClaim(month)
      const isResponse = (r: MonthlyClaimResponse | { kind: string }): r is MonthlyClaimResponse =>
        Object.prototype.hasOwnProperty.call(r, 'receipt')
      if (isResponse(result)) {
        // Prototype behavior: claim → toast "已领取 N 积分" → card disappears
        // entirely (checkinCard.hidden = creditsClaimed). No claimed banner.
        toast.success(
          t('settings.gatewayRateLimits.claimedTitle', { count: result.receipt.credited_credit })
        )
        // Report the amount that ACTUALLY landed, so a retry cannot
        // double-count the same grant.
        track('eo2weave_credit_claim_success', {
          credit_amount: result.receipt.credited_credit,
        })
        setClaim(null)
        // The balance just changed: drop the shared reading so the credit
        // banner and the settings panel do not show the pre-claim number.
        invalidateGatewayRateLimits()
        onClaimed?.(result.receipt.credited_credit)
        return
      }
      if (result.kind === 'expired') {
        // Month rolled over between query and click: re-read and submit
        // with the fresh claim_month — once, silently.
        const fresh = await getGatewayRateLimits({ refresh: true })
        const freshClaim = fresh.monthly_claim
        if (freshClaim && freshClaim.status === 'not_claimed' && freshClaim.claim_month !== month) {
          const retry = await submitMonthlyClaim(freshClaim.claim_month)
          if (Object.prototype.hasOwnProperty.call(retry, 'receipt')) {
            toast.success(
              t('settings.gatewayRateLimits.claimedTitle', {
                count: (retry as MonthlyClaimResponse).receipt.credited_credit,
              })
            )
            track('eo2weave_credit_claim_success', {
              credit_amount: (retry as MonthlyClaimResponse).receipt.credited_credit,
            })
            setClaim(null)
            invalidateGatewayRateLimits()
            onClaimed?.((retry as MonthlyClaimResponse).receipt.credited_credit)
            return
          }
        }
      }
      if (result.kind === 'denied') {
        // Stop prompting this month; do not loop.
        deniedRef.current = true
        setClaim(null)
        toast.error(t('settings.gatewayRateLimits.claimDenied'))
        return
      }
      toast.error(
        (result as { error?: { message?: string } }).error?.message ||
          t('settings.gatewayRateLimits.claimFailed')
      )
    } catch (e) {
      // Thrown paths: not logged in / session expired.
      toast.error((e as Error).message || t('settings.gatewayRateLimits.claimFailed'))
    } finally {
      setSubmitting(false)
    }
  }, [claim, submitting, onClaimed, t])

  // Report the prompt once it is actually actionable (the hint resolves
  // asynchronously, so mounting alone is not "shown").
  const reportedPrompt = useRef(false)
  useEffect(() => {
    if (!claim || reportedPrompt.current) return
    reportedPrompt.current = true
    track('eo2weave_credit_claim')
  }, [claim])

  if (!claim) return null

  const amount = claimableAmount(claim)

  // Dismissed → compact reopen text button (prototype checkin-reopen:
  // transparent, 13px/650, brand green).
  if (dismissed) {
    return (
      <button
        type="button"
        onClick={onReopen}
        className="mb-1 inline-flex w-fit items-center rounded px-2 py-1 text-[13px] font-semibold text-[#218d7c] transition-colors hover:text-[#197568] dark:text-[#4fd1c5] dark:hover:text-[#6ee7db]"
      >
        {t('settings.gatewayRateLimits.claimReopen')}
      </button>
    )
  }

  return (
    // Compact density, same skeleton as ErrorActionCard (2026-12-02 巍巍):
    // single-line card, CTA as a flex sibling with mr-5 reserving the
    // corner × footprint. Green gradient + light-green border stay as the
    // claim card's identity.
    <div
      className="relative mb-2 flex w-full items-center gap-3 rounded-[14px] border border-[#cfe7e2] bg-[linear-gradient(120deg,#f3fbfa,#f6fbff)] px-4 py-3 shadow-[0_2px_8px_rgba(35,112,103,0.05)] dark:border-[#2f524b]/70 dark:bg-[linear-gradient(120deg,#122623,#101d22)] dark:shadow-none"
      role="status"
    >
      {/* Copy — pr-5 keeps the title clear of the corner ×. */}
      <div className="min-w-0 flex-1 pr-5">
        <h2 className="m-0 text-[14px] font-semibold leading-[1.4] text-[#20332f] dark:text-[#d9efe9]">
          {t('settings.gatewayRateLimits.claimTitle')}
        </h2>
        <p className="m-0 mt-0.5 text-[12px] leading-[1.5] text-[#6e827d] dark:text-[#93aaa5]">
          {amount !== null ? (
            <>
              {t('settings.gatewayRateLimits.claimAmountPrefix')}
              <CreditGlyph uid={uidRef.current} />
              {t('settings.gatewayRateLimits.claimAmountSuffix', { count: amount })}
            </>
          ) : (
            t('settings.gatewayRateLimits.claimAmountUnknown')
          )}
        </p>
      </div>

      {/* CTA — compact h-8, same as ErrorActionCard's action button. */}
      <button
        type="button"
        onClick={handleSubmit}
        disabled={submitting || claimLoading}
        className="ml-auto mr-5 inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-[8px] bg-[#218d7c] px-3.5 text-[13px] font-semibold leading-none text-white shadow-[0_2px_8px_rgba(33,141,124,0.2)] transition-colors hover:bg-[#197568] disabled:cursor-not-allowed disabled:opacity-60"
      >
        {submitting
          ? t('settings.gatewayRateLimits.claiming')
          : t('settings.gatewayRateLimits.claimNow')}
      </button>

      {/* Close — 24×24 top-right, #7d8882 (same as ErrorActionCard). */}
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t('settings.gatewayRateLimits.claimDismiss')}
        className="absolute right-1 top-1 grid h-6 w-6 place-items-center rounded-full text-[#7d8882] transition-colors hover:bg-black/5 hover:text-[#20332f] dark:text-[#6b837e] dark:hover:bg-white/10 dark:hover:text-[#d9efe9]"
      >
        <Icon name="close" className="h-3.5 w-3.5" strokeWidth={1.8} />
      </button>
    </div>
  )
}
