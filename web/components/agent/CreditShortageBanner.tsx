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

import { useCallback, useEffect, useRef, useState } from 'react'
import { useSettingsStore } from '@/store/settings.store'
import { useWorkspacePreferencesStore } from '@/store/workspace-preferences.store'
import { ErrorActionCard, AlertGlyph } from './ErrorActionCard'
import {
  fetchGatewayRateLimits,
  isLLMGatewayConfigured,
  hasStoredTokens,
} from '@/agent/providers/llm-gateway-provider'

/** At-or-below this remaining balance the proactive warning shows. */
const LOW_CREDIT_THRESHOLD = 50

export interface CreditShortageBannerProps {
  /** i18n translator from the host surface. */
  t: (key: string, params?: Record<string, string | number>) => string
  /** Controlled dismissal (session-only; never persisted). */
  dismissed: boolean
  onDismiss: () => void
  onReopen: () => void
}

export function CreditShortageBanner({ t, dismissed, onDismiss, onReopen }: CreditShortageBannerProps) {
  const [balance, setBalance] = useState<number | null>(null)
  /** Guards one in-flight hint query across effect re-runs. */
  const queryInFlightRef = useRef(false)

  // Same permission gate as MonthlyClaimBanner: no stored tokens → no Bearer
  // credential → don't even attempt the query. modelCredentialStatus flips
  // on login/logout (same tab or reconciled), so the banner appears/vanishes
  // without a remount.
  const modelCredentialStatus = useSettingsStore((s) => s.modelCredentialStatus)

  const queryBalance = useCallback(async () => {
    try {
      const limits = await fetchGatewayRateLimits()
      const value = limits.available_credit
      setBalance(typeof value === 'number' && Number.isFinite(value) ? value : null)
    } catch {
      // Transient failure: stay silent (credential errors surface in the
      // settings card when the user opens it).
      setBalance(null)
      return
    }
  }, [])

  useEffect(() => {
    if (!isLLMGatewayConfigured()) return
    if (!hasStoredTokens()) {
      setBalance(null)
      return
    }
    if (queryInFlightRef.current) return
    queryInFlightRef.current = true
    void queryBalance().finally(() => {
      queryInFlightRef.current = false
    })
  }, [modelCredentialStatus, queryBalance])

  const show = balance !== null && balance > 0 && balance <= LOW_CREDIT_THRESHOLD
  if (!show) return null

  if (dismissed) {
    return (
      <button
        type="button"
        onClick={onReopen}
        className="mb-1 inline-flex w-fit items-center rounded px-2 py-1 text-[13px] font-semibold text-[#ff9800] transition-colors hover:text-[#e68900] dark:text-[#ffb74d] dark:hover:text-[#ffc966]"
      >
        {t('conversation.creditShortage.reopen')}
      </button>
    )
  }

  return (
    <ErrorActionCard
      tone="amber"
      icon={<AlertGlyph className="h-6 w-6" />}
      title={t('conversation.creditShortage.title')}
      actionLabel={t('conversation.creditShortage.cta')}
      onAction={() => {
        // One-shot request consumed by WorkspaceLayout: opens the unified
        // SettingsDialog on the LLM tab (the credit panel lives there).
        useWorkspacePreferencesStore.getState().setSettingsOpenRequest(true)
        onDismiss()
      }}
      onDismiss={onDismiss}
      dismissLabel={t('conversation.creditShortage.dismiss')}
      role="status"
    >
      <p className="m-0">{t('conversation.creditShortage.desc')}</p>
    </ErrorActionCard>
  )
}
