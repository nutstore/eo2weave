/**
 * Conversation-level cumulative usage — tokens and cost across every turn.
 *
 * Extracted from `ConversationUsageBar` when the cost entry moved out of the
 * message area. The old chip was `position:absolute; right:16px; top:8px`
 * inside the message area, which only worked while the message column
 * (`mx-auto max-w-3xl`) was narrower than its container: the chip lived in the
 * leftover right-hand gutter. In the side panel the column fills the width, the
 * gutter disappears, and the chip sat on top of the transcript — worse, the
 * scroller is `absolute inset-0` underneath it, so message text slid *under*
 * the chip while reading.
 *
 * The entry now lives in the top bar's ⋯ menu (see `ConversationUsageDialog`):
 * zero footprint over the messages, full detail one click away.
 *
 * Kept as a hook so any surface can render the same numbers without threading
 * `messages` through the layout.
 */

import { useMemo } from 'react'
import { useConversationStore } from '@/store/conversation.store'
import { DISPLAY_CURRENCY, formatCost } from '@/lib/currency'
import { useUsdToCnyRate } from '@/lib/fx-rate'
import { calculateUsageCost, resolveUsagePricing } from '@/agent/usage-cost'
import { formatTokens } from '@/lib/utils'
import type { Message } from '@/agent/message-types'

const EMPTY_MESSAGES: Message[] = []

// ── Aggregation ──────────────────────────────────────────────────

export interface AggregatedUsage {
  /** Prompt tokens excluding cache hits */
  input: number
  output: number
  cache: number
  /**
   * Best-known total across records: the stored provider-reported
   * `totalTokens` when it exceeds the component counts, the component sum
   * otherwise. Some providers report only a total with no input/output/cache
   * breakdown — dropping that record (component sum 0) hid real usage.
   */
  storedTotalTokens: number
  inputCost: number
  outputCost: number
  cacheCost: number
  /** Requests whose model has no pricing table — makes the total unknown */
  unpricedRequests: number
  /** Models of those unpriced requests — the dialog's notice names these */
  unpricedModels: string[]
  models: string[]
}

export function aggregateConversationUsage(messages: Message[]): AggregatedUsage {
  let input = 0
  let output = 0
  let cache = 0
  let storedTotalTokens = 0
  let inputCost = 0
  let outputCost = 0
  let cacheCost = 0
  let unpricedRequests = 0
  const models = new Set<string>()
  const unpricedModels = new Set<string>()
  for (const m of messages) {
    if (m.role !== 'assistant') continue
    const u = m.usage
    if (!u) continue
    input += u.promptTokens
    output += u.completionTokens
    cache += u.cacheReadTokens || 0
    // The stored provider-reported total can exceed input+output+cache
    // (untracked reasoning/billable classes); some providers report ONLY the
    // total. Keep the larger of the two so a total-only record still counts.
    storedTotalTokens += Math.max(
      u.totalTokens || 0,
      u.promptTokens + u.completionTokens + (u.cacheReadTokens || 0)
    )
    // Historical records without stored provider/model metadata are NOT
    // repriced against the CURRENT settings' model: settings change between
    // sessions, so that fallback would silently misprice old turns with
    // today's rates. Such records stay unpriced instead — the em-dash.
    const provider = u.provider
    const model = u.model
    if (model) models.add(model)
    const pricing = u.pricing ?? resolveUsagePricing(provider, model)
    const cost = u.cost ?? (pricing ? calculateUsageCost(u, pricing) : null)
    // A total-only record (components all zero, total > 0) cannot be priced
    // per-component — its cost snapshot sums to $0 against zero components —
    // so it routes to unpricedRequests and keeps the entry as em-dash +
    // token total rather than a fabricated ¥0.00.
    // Zero-usage records (usage object present but every count 0 — seen in
    // practice from persisted no-op retries) consumed nothing and have no
    // cost to recover, so they must not trip the em-dash: routing them to
    // unpricedRequests marked a conversation with priced records as
    // "cost incomplete" and hid the known amounts.
    const hasComponentTokens =
      u.promptTokens > 0 || u.completionTokens > 0 || (u.cacheReadTokens || 0) > 0
    if (!hasComponentTokens && !(u.totalTokens > 0)) continue
    if (cost && hasComponentTokens) {
      inputCost += cost.inputUsd
      outputCost += cost.outputUsd
      cacheCost += cost.cacheReadUsd
    } else {
      unpricedRequests += 1
      // Metadata-less records get an 'unknown' sentinel instead of being
      // dropped from the set: dropping them left unpricedModels empty in a
      // conversation that ALSO had priced requests, and the dialog's
      // unpricedModelLabel ?? modelLabel fallback then named a PRICED model
      // as the one missing pricing. The literal matches the hook's existing
      // 'unknown' modelLabel fallback.
      unpricedModels.add(model ?? 'unknown')
    }
  }
  return {
    input,
    output,
    cache,
    storedTotalTokens,
    inputCost,
    outputCost,
    cacheCost,
    unpricedRequests,
    unpricedModels: [...unpricedModels],
    models: [...models],
  }
}

// ── Hook ─────────────────────────────────────────────────────────

export interface ConversationUsage extends AggregatedUsage {
  totalTokens: number
  /** null when any request in the conversation has no pricing table */
  totalCost: number | null
  modelLabel: string
  /** Models with no pricing data — the dialog's notice names only these */
  unpricedModelLabel: string | null
  /** Formatted "~¥0.16" label; null when pricing is unknown */
  amountLabel: string | null
  /** Per-part labels for the breakdown dialog; null while incomplete */
  formatted: {
    input: string | null
    output: string | null
    cache: string | null
    total: string | null
  }
}

/**
 * Cumulative usage of the active conversation, or `null` when it has no usage
 * yet (callers use that to hide the entry entirely rather than show "~¥0.00").
 */
export function useConversationUsage(): ConversationUsage | null {
  const messages = useConversationStore((s) => {
    if (!s.activeConversationId) return EMPTY_MESSAGES
    const conv = s.conversations.find((c) => c.id === s.activeConversationId)
    return conv?.messages ?? EMPTY_MESSAGES
  })
  // Exactly ONE O(messages) aggregation per render, shared by the FX gate and
  // the totals below. The previous shape scanned the transcript twice per
  // streaming update — a usage-existence loop, then a second aggregation in
  // the returned-usage memo — so a long streaming conversation did the full
  // scan twice on every chunk (issue #460).
  // The caller (TopBar entry) isolates this hook in a child component so the
  // rest of the bar doesn't re-render.
  const aggregated = useMemo(() => aggregateConversationUsage(messages), [messages])
  const usageExists = aggregated.storedTotalTokens > 0
  // Live USD→CNY rate (CN build): starts from cache/static, re-renders when a
  // fresh rate lands. On the international build this is a no-op constant.
  // Disabled while there is no usage → no fetch for a hidden entry.
  const fxRate = useUsdToCnyRate({ enabled: usageExists })

  return useMemo(() => {
    const usage = aggregated
    // storedTotalTokens already folds in input+output+cache per record (max of
    // the two), so a provider that reports ONLY a positive total with no
    // component breakdown still surfaces — previously those records produced
    // totalTokens 0 and the entry disappeared entirely.
    const totalTokens = usage.storedTotalTokens
    if (totalTokens === 0) return null

    // Unknown pricing renders an em-dash rather than a number: claiming "free"
    // for a paid model (GLM, MiniMax) would be a lie. A total-only record is
    // by definition unpriceable per-component (its cost snapshot sums to 0
    // against zero components), so it lands in unpricedRequests and keeps the
    // entry as em-dash + token total rather than a fabricated ¥0.00.
    const complete = usage.unpricedRequests === 0
    const totalCost = complete
      ? usage.inputCost + usage.outputCost + usage.cacheCost
      : null
    const money = (usd: number) => formatCost(usd, DISPLAY_CURRENCY, fxRate)

    return {
      ...usage,
      totalTokens,
      totalCost,
      modelLabel: usage.models.length > 0 ? usage.models.join(', ') : 'unknown',
      // Only the models actually missing pricing — in a mixed conversation the
      // priced ones ARE in the breakdown, so the notice must not indict them.
      unpricedModelLabel:
        usage.unpricedModels.length > 0 ? usage.unpricedModels.join(', ') : null,
      // "~" prefix: the chip renders this label BARE in the top bar with no
      // estimate note beside it, so the marker must ride in the label itself
      // — a bare "¥0.161" reads as a billed amount. The dialog's per-part
      // rows stay unprefixed; its estimateNote covers them.
      amountLabel: totalCost === null ? null : `~${money(totalCost)}`,
      // Per-part sums stay null while any request is unpriced — a partial sum
      // formatted as an amount reads as a total, and an all-unpriced run
      // would show ¥0.00, i.e. free.
      formatted: {
        input: complete ? money(usage.inputCost) : null,
        output: complete ? money(usage.outputCost) : null,
        cache: complete ? money(usage.cacheCost) : null,
        total: totalCost === null ? null : money(totalCost),
      },
    }
  }, [aggregated, fxRate])
}

/** Token counts for the breakdown rows, formatted with the shared helper. */
export function formatUsageTokens(usage: AggregatedUsage) {
  return {
    input: formatTokens(usage.input),
    output: formatTokens(usage.output),
    cache: formatTokens(usage.cache),
  }
}
