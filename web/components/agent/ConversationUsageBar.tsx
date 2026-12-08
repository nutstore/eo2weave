/**
 * ConversationUsageBar — cumulative conversation cost, as a corner chip.
 *
 * Follows the design's `.project-usage`: a small "约 ¥4.71" button pinned to the
 * top-right of the message area, opening a popover with the token breakdown
 * (input / output / cache). The previous full-width bar with a 3-segment
 * stacked chart was replaced — it spent a whole row of vertical space on
 * numbers nobody reads mid-conversation, and the design keeps the cost visible
 * without giving it a band across the screen.
 *
 * Aggregates from EVERY assistant message in the conversation:
 *  - input  (non-cache prompt tokens)
 *  - output (completion tokens)
 *  - cache  (cached prompt tokens, discounted by most providers)
 *
 * Cost display currency is build-time selected: USD on the international
 * build, RMB (converted at a fixed indicative rate) on the CN build — see
 * lib/currency.ts.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useT } from '@/i18n'
import { useSettingsStore } from '@/store/settings.store'
import { DISPLAY_CURRENCY, formatCost } from '@/lib/currency'
import { useUsdToCnyRate } from '@/lib/fx-rate'
import type { Message } from '@/agent/message-types'
import { calculateUsageCost, resolveUsagePricing } from '@/agent/usage-cost'

// ── Aggregation ──────────────────────────────────────────────────

interface AggregatedUsage {
  input: number
  output: number
  cache: number
  inputCost: number
  outputCost: number
  cacheCost: number
  unpricedRequests: number
  models: string[]
}

function aggregateAllMessages(
  messages: Message[],
  fallbackProvider: string,
  fallbackModel: string
): AggregatedUsage {
  let input = 0
  let output = 0
  let cache = 0
  let inputCost = 0
  let outputCost = 0
  let cacheCost = 0
  let unpricedRequests = 0
  const models = new Set<string>()
  for (const m of messages) {
    if (m.role !== 'assistant') continue
    const u = m.usage
    if (!u) continue
    input += u.promptTokens
    output += u.completionTokens
    cache += u.cacheReadTokens || 0
    const provider = u.provider || fallbackProvider
    const model = u.model || fallbackModel
    if (model) models.add(model)
    const pricing = u.pricing ?? resolveUsagePricing(provider, model)
    const cost = u.cost ?? (pricing ? calculateUsageCost(u, pricing) : null)
    if (cost) {
      inputCost += cost.inputUsd
      outputCost += cost.outputUsd
      cacheCost += cost.cacheReadUsd
    } else {
      unpricedRequests += 1
    }
  }
  return {
    input,
    output,
    cache,
    inputCost,
    outputCost,
    cacheCost,
    unpricedRequests,
    models: [...models],
  }
}

// ── Formatting helpers ────────────────────────────────────────────

/** Format token count: 999 → "999", 1234 → "1.2K", 1_234_567 → "1.23M" */
function formatTokens(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return (n / 1000).toFixed(n < 10_000 ? 2 : 1) + 'K'
  return (n / 1_000_000).toFixed(2) + 'M'
}

// ── Component ────────────────────────────────────────────────────

export interface ConversationUsageBarProps {
  messages: Message[]
}

export function ConversationUsageBar({ messages }: ConversationUsageBarProps) {
  const t = useT()
  const providerType = useSettingsStore((s) => s.providerType)
  const modelName = useSettingsStore((s) => s.modelName)
  // Live USD→CNY rate (CN build): starts from cache/static, re-renders when
  // a fresh rate lands. On the international build this is a no-op constant.
  const fxRate = useUsdToCnyRate()

  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const popoverId = useId()

  const close = useCallback(() => {
    setOpen(false)
  }, [])

  // Outside click closes, matching every other composer dropdown.
  useEffect(() => {
    if (!open) return
    const handleClickOutside = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close()
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [open, close])

  // Escape is the keyboard exit; the popover is informational, not a menu.
  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close()
        buttonRef.current?.focus()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [open, close])

  const usage = useMemo(
    () => aggregateAllMessages(messages, providerType, modelName),
    [messages, modelName, providerType]
  )

  const cost =
    usage.unpricedRequests === 0
      ? {
          input: usage.inputCost,
          output: usage.outputCost,
          cache: usage.cacheCost,
          total: usage.inputCost + usage.outputCost + usage.cacheCost,
        }
      : null
  const modelLabel = usage.models.length > 0 ? usage.models.join(', ') : 'unknown'

  const total = usage.input + usage.output + usage.cache
  // No usage yet — the chip would read "约 ¥0.00", which is noise.
  if (total === 0) return null

  // Unknown pricing renders an em-dash rather than a number: claiming "free"
  // for a paid model (GLM, MiniMax) would be a lie.
  const amountLabel = cost
    ? t('conversation.usageBar.cost', { amount: formatCost(cost.total, DISPLAY_CURRENCY, fxRate) })
    : null

  const breakdownTitle = cost
    ? t('conversation.usageBar.costBreakdown', {
        input: formatCost(cost.input, DISPLAY_CURRENCY, fxRate),
        output: formatCost(cost.output, DISPLAY_CURRENCY, fxRate),
        cache: formatCost(cost.cache, DISPLAY_CURRENCY, fxRate),
        model: modelLabel,
      })
    : t('conversation.usageBar.unknownPricing', { model: modelLabel })

  return (
    // Absolutely positioned in the top-right of the message area (the design's
    // `.project-usage`), NOT a full-width row. The parent is the flex column
    // that holds the scroller, so `absolute` needs that parent to be
    // `relative` — ConversationView provides it.
    <div
      ref={rootRef}
      className="absolute right-4 top-2 z-20 text-xs leading-[1.4]"
    >
      <button
        ref={buttonRef}
        type="button"
        aria-label={t('conversation.usageBar.chipLabel', { amount: amountLabel ?? '—' })}
        aria-expanded={open}
        aria-describedby={open ? popoverId : undefined}
        onClick={() => setOpen((prev) => !prev)}
        title={breakdownTitle}
        className="flex h-[34px] items-center whitespace-nowrap rounded-lg px-2 text-xs leading-none text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200 dark:focus-visible:ring-offset-neutral-950"
      >
        {amountLabel ? (
          <span className="tabular-nums">{amountLabel}</span>
        ) : (
          <span>—</span>
        )}
      </button>

      {open && (
        <div
          id={popoverId}
          role="dialog"
          aria-label={t('conversation.usageBar.title')}
          className="absolute right-0 top-full z-40 w-[216px] pt-1.5"
        >
          <div className="rounded-[10px] border border-neutral-200 bg-white px-3.5 py-3 text-neutral-500 shadow-[0_10px_28px_rgba(35,47,41,0.12)] dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-400">
            <strong className="mb-2 block text-xs font-semibold text-neutral-700 dark:text-neutral-200">
              {t('conversation.usageBar.title')}
            </strong>
            <div className="flex items-center justify-between gap-5 py-1">
              <span>{t('conversation.usageBar.input')}</span>
              <b className="font-medium tabular-nums text-neutral-600 dark:text-neutral-300">
                {formatTokens(usage.input)}
              </b>
            </div>
            <div className="flex items-center justify-between gap-5 py-1">
              <span>{t('conversation.usageBar.output')}</span>
              <b className="font-medium tabular-nums text-neutral-600 dark:text-neutral-300">
                {formatTokens(usage.output)}
              </b>
            </div>
            <div className="flex items-center justify-between gap-5 py-1">
              <span>{t('conversation.usageBar.cache')}</span>
              <b className="font-medium tabular-nums text-neutral-600 dark:text-neutral-300">
                {formatTokens(usage.cache)}
              </b>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
