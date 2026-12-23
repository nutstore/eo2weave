/**
 * CreditShortageBanner — composer-top proactive warning shown while the
 * gateway balance is still positive but running low (product prototype's
 * "即将用尽" card in 付费 - 购买积分入口.html).
 *
 * Visual spec from the prototype CSS (credit-error / credit-warning):
 *   card      min 96px, radius 20px, padding 16px 20px, background #fff
 *   border    2px solid neutral gray (theme `border-border`, 巍巍
 *             2026-12-02: gray, NOT the prototype's pale-orange ring;
 *             the prototype's orange left accent bar is dropped too)
 *   icon      48×48 radius-16 #fff7e3 tile, 24px #ff9800 alert glyph
 *   title     18px/1.4 #39453f bold
 *   desc      16px/1.5 #69766f
 *   CTA       min 48px, radius 10px #218d7c → hover #197568, 16px/700
 *             white, shadow 0 4px 11px rgba(33,141,124,.22)
 *   close     absolute 6/6, 24×24, #7d8882
 *
 * Behavior contract:
 *  - Self-queries rate-limits on mount (gated on a stored gateway session,
 *    same as MonthlyClaimBanner) and re-runs when modelCredentialStatus
 *    flips (login/logout in this tab or reconciled from another tab).
 *  - Shows while 0 < available_credit <= LOW_CREDIT_THRESHOLD; zero credit
 *    renders nothing here — the post-failure GATEWAY_INSUFFICIENT_CREDIT
 *    card in ConversationView covers the exhausted case (its copy says the
 *    request did not complete), so the two surfaces never double up.
 *  - "查看详情" opens the unified SettingsDialog on the LLM tab via the
 *    existing one-shot workspace store request (same channel as
 *    ModelQuickSwitch), where the credit panel lives.
 *  - × dismiss → session-only (never persisted — rate-limits are
 *    Cache-Control: private, no-store); the next mount re-evaluates.
 *  - Query failures stay silent (the settings card surfaces credential
 *    errors when the user actually opens settings).
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useSettingsStore } from '@/store/settings.store'
import { useWorkspacePreferencesStore } from '@/store/workspace-preferences.store'
import { track } from '@/lib/analytics'
import { useConversationRuntimeStore } from '@/store/conversation-runtime.store'
import { credentialRegistry } from '@/agent/providers/credential-state'
import { ErrorActionCard, AlertGlyph } from './ErrorActionCard'
import {
  isLLMGatewayConfigured,
  hasStoredTokens,
  getGatewayAuthSessionGeneration,
} from '@/agent/providers/llm-gateway-provider'
import {
  getGatewayRateLimits,
  onGatewayRateLimitsInvalidated,
} from '@/agent/providers/gateway-rate-limits-cache'

/** At-or-below this remaining balance the proactive warning shows. */
const LOW_CREDIT_THRESHOLD = 50

export interface CreditShortageBannerProps {
  /** i18n translator from the host surface. */
  t: (key: string, params?: Record<string, string | number>) => string
}

// ── Session-scoped dismissal store ────────────────────────────────────
//
// ConversationView remounts per conversation, so component state forgets a
// dismissal on every switch (PM, 2026-12-03: the card must NOT re-appear
// after the user closes it). Module-level memory survives conversation
// switches within the session and is cleared by a page reload — matching
// the no-store contract (quota hints are never persisted beyond the
// session). No reopen button: closing is closing (PM decision).
let noticeDismissed = false
const noticeListeners = new Set<() => void>()

/** Close the low-credit notice for the rest of this session. */
export function dismissCreditShortageNotice() {
  if (noticeDismissed) return
  noticeDismissed = true
  noticeListeners.forEach((listener) => listener())
}

/** Re-arm the notice (a NEW low episode may warn again). */
export function resetCreditShortageNotice() {
  if (!noticeDismissed) return
  noticeDismissed = false
  noticeListeners.forEach((listener) => listener())
}

function useCreditShortageNoticeDismissed(): boolean {
  return useSyncExternalStore(
    (onStoreChange) => {
      noticeListeners.add(onStoreChange)
      return () => {
        noticeListeners.delete(onStoreChange)
      }
    },
    () => noticeDismissed,
    () => noticeDismissed
  )
}

/**
 * The gateway credential registry's commit counter for 'llm-gateway' —
 * bumps on EVERY authoritative commit, including a login that replaces the
 * account while the verdict kind stays 'valid' (the settings projection is
 * unchanged in that case, so `modelCredentialStatus` alone would miss it).
 */
function useGatewayCredentialRevision(): number {
  return useSyncExternalStore(
    (onStoreChange) => credentialRegistry.subscribe('llm-gateway', onStoreChange),
    () => credentialRegistry.getRevision('llm-gateway'),
    () => 0
  )
}

export function CreditShortageBanner({ t }: CreditShortageBannerProps) {
  const [balance, setBalance] = useState<number | null>(null)
  const noticeDismissed = useCreditShortageNoticeDismissed()

  // Same permission gate as MonthlyClaimBanner: no stored tokens → no Bearer
  // credential → don't even attempt the query. modelCredentialStatus flips
  // on login/logout (same tab or reconciled), so the banner appears/vanishes
  // without a remount; the credential registry revision additionally covers
  // an account swap that keeps the verdict kind 'valid' (the settings
  // projection is unchanged there, so the status alone would miss it).
  const modelCredentialStatus = useSettingsStore((s) => s.modelCredentialStatus)
  const credentialRevision = useGatewayCredentialRevision()

  const queryBalance = useCallback(async (force = false) => {
    // Snapshot the credential session BEFORE the await: a response landing
    // after a login/logout belongs to the previous account and must not
    // commit (same fencing the auth layer applies to token writes).
    const generation = getGatewayAuthSessionGeneration()
    try {
      const limits = await getGatewayRateLimits(force ? { refresh: true } : undefined)
      if (generation !== getGatewayAuthSessionGeneration()) return
      const value = limits.available_credit
      setBalance(typeof value === 'number' && Number.isFinite(value) ? value : null)
    } catch {
      // Transient failure: stay silent but KEEP the last successful
      // reading — nulling it here would hide an already-visible warning
      // although no successful response showed recovery. Credential
      // errors surface in the settings card when the user opens it.
      return
    }
  }, [])

  /** Shared re-query guard: mount edge, visibility edge, turn edge. */
  const requeryRef = useRef(false)
  const requeryAgainRef = useRef(false)
  const requeryAgainForceRef = useRef(false)
  /**
   * @param force Bypass the shared cache's freshness window. Used by the edges
   * that carry NEW information — a finished agent turn just spent credits, and
   * a returning tab may have crossed the threshold while away. Reusing a
   * reading from seconds earlier would defeat the purpose of those edges.
   * The mount edge deliberately does NOT force: it is the one that fires in
   * bursts (per conversation switch) and is what the cache exists to absorb.
   */
  const requeryOnEdge = useCallback(
    (force = false) => {
      if (!isLLMGatewayConfigured() || !hasStoredTokens()) return
      if (requeryRef.current) {
        // An edge during an in-flight query means that query's answer may be
        // stale: queue exactly one follow-up instead of dropping the edge.
        // A forced edge upgrades the queued follow-up so it is not silently
        // downgraded to a cached read.
        requeryAgainRef.current = true
        if (force) requeryAgainForceRef.current = true
        return
      }
      requeryRef.current = true
      void queryBalance(force).finally(() => {
        requeryRef.current = false
        if (!requeryAgainRef.current) return
        requeryAgainRef.current = false
        const nextForce = requeryAgainForceRef.current
        requeryAgainForceRef.current = false
        requeryOnEdge(nextForce)
      })
    },
    [queryBalance]
  )

  useEffect(() => {
    if (!isLLMGatewayConfigured()) return
    if (!hasStoredTokens()) {
      setBalance(null)
      // The dismissal belongs to the account that closed it: the
      // credentials are gone (logout), so re-arm — a different account's
      // low balance has never been dismissed and must warn.
      resetCreditShortageNotice()
      return
    }
    requeryOnEdge()
  }, [modelCredentialStatus, credentialRevision, requeryOnEdge])

  // Re-query when the tab becomes visible again: the balance can cross the
  // threshold (or hit zero) while the user is away — a mount-time-only
  // query would keep showing stale/no banner for the rest of the session
  // (2026-12-03: 巍巍's tab stayed silent at balance 36 until reload).
  // Visibility edges only — no polling (rate-limits is no-store).
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      // Forced: the balance may have crossed the threshold while the user was
      // away, and a reading from just before the tab was hidden is exactly the
      // stale value this edge exists to replace.
      requeryOnEdge(true)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [requeryOnEdge])

  // Re-query when ANY agent run finishes — not just the mounted
  // conversation's. ConversationView remounts per conversation
  // (key={activeConversationId}), so a run finishing in a switched-out
  // conversation produces no local isProcessing edge for this surface;
  // watching the runtime store's running set catches it (and covers the
  // WelcomeScreen, which has no conversation at all). A turn can burn tens
  // of credits, so the running→idle edge is the natural checkpoint for
  // "did this turn drop me into the warning band".
  useEffect(() => {
    let prev = new Set(useConversationRuntimeStore.getState().getRunningConversations())
    return useConversationRuntimeStore.subscribe(() => {
      const now = new Set(useConversationRuntimeStore.getState().getRunningConversations())
      let finished = false
      prev.forEach((id) => {
        if (!now.has(id)) finished = true
      })
      prev = now
      if (finished) {
        // Forced: the turn that just ended spent credits, so a cached reading
        // from before it finished is precisely the number this edge must not
        // report — it would keep the warning hidden right after the spend.
        requeryOnEdge(true)
      }
    })
  }, [requeryOnEdge])

  // Re-query when the shared reading is invalidated without a replacement —
  // notably after a successful monthly claim. Dropping the cache only affects
  // the NEXT reader; this banner is holding its own copy of the balance and
  // would keep showing the low-credit warning even though the claim just
  // pushed it above the threshold. Forced, because the whole point is that the
  // previous reading is known to be wrong.
  useEffect(() => {
    return onGatewayRateLimitsInvalidated(() => {
      requeryOnEdge(true)
    })
  }, [requeryOnEdge])

  const show = balance !== null && balance > 0 && balance <= LOW_CREDIT_THRESHOLD

  // Re-arm the dismissal when this low episode ENDS: a healthy or zero
  // balance reading clears it, so a future drop into the band can warn
  // again. While the episode persists, a dismissal sticks across
  // conversation switches, tab switches and turn boundaries.
  useEffect(() => {
    if (noticeDismissed && balance !== null && !(balance > 0 && balance <= LOW_CREDIT_THRESHOLD)) {
      resetCreditShortageNotice()
    }
  }, [balance, noticeDismissed])

  if (!show || noticeDismissed) return null

  return <LowCreditNotice t={t} />
}

/**
 * The banner body.
 *
 * Split out purely so the display event can be reported from a mount effect:
 * the parent returns `null` while the notice is hidden, so mounting this
 * component IS "the notice was actually shown".
 *
 * This is the `low` variant ("积分即将用尽"). The plan's `empty` variant
 * ("积分不足" + 购买积分) is a different surface altogether: the failed-request
 * error card in ConversationView, reported there.
 */
function LowCreditNotice({ t }: { t: CreditShortageBannerProps['t'] }) {
  const reported = useRef(false)
  useEffect(() => {
    if (reported.current) return
    reported.current = true
    track('eo2weave_credit_notice', { notice_type: 'low' })
  }, [])

  return (
    <ErrorActionCard
      tone="amber"
      icon={<AlertGlyph className="h-5 w-5" />}
      title={t('conversation.creditShortage.title')}
      actionLabel={t('conversation.creditShortage.cta')}
      onAction={() => {
        track('eo2weave_credit_notice_btn', { notice_type: 'low' })
        // One-shot request consumed by WorkspaceLayout: opens the unified
        // SettingsDialog on the LLM tab (the credit panel lives there).
        useWorkspacePreferencesStore.getState().setSettingsOpenRequest(true)
        dismissCreditShortageNotice()
      }}
      onDismiss={dismissCreditShortageNotice}
      dismissLabel={t('conversation.creditShortage.dismiss')}
      role="status"
    >
      <p className="m-0">{t('conversation.creditShortage.desc')}</p>
    </ErrorActionCard>
  )
}
