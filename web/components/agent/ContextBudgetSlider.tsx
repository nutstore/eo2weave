/**
 * ContextBudgetSlider — the 3-stop context-budget picker.
 *
 * A large-window model (e.g. 1M) offers a fraction of its window as the working
 * context budget: 300K / 600K / 900K. Compression then fires at 90% of the
 * selected budget, so picking 300K compresses at 270K.
 *
 * Small windows (≤200K) get no tiers: 30% of 128K would be 38K, barely more
 * than the system prompt plus the tool schemas, so those models keep the plain
 * "90% of the window" gate and this component renders nothing.
 */

import { useMemo } from 'react'
import { BrandSlider } from '@creatorweave/ui'
import { useT } from '@/i18n'
import { cn } from '@/lib/utils'
import {
  CONTEXT_BUDGET_TIERS,
  hasContextBudgetTiers,
  resolveContextBudgetRatio,
  resolveContextBudgetTiers,
} from '@/agent/loop/context-compression'

export interface ContextBudgetSliderProps {
  /** The model's advertised context window. */
  maxContextTokens: number
  /** Persisted tier ratio; `null` = the default tier. */
  ratio: number | null
  onRatioChange: (ratio: number) => void
  className?: string
}

/** 300000 → "300K", 1000000 → "1.0M". Budgets are round, so no decimals for K. */
function formatContextBudget(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`
  return `${tokens}`
}

export function ContextBudgetSlider({
  maxContextTokens,
  ratio,
  onRatioChange,
  className,
}: ContextBudgetSliderProps) {
  const t = useT()
  const tiers = useMemo(() => resolveContextBudgetTiers(maxContextTokens), [maxContextTokens])

  if (!hasContextBudgetTiers(maxContextTokens) || tiers.length === 0) return null

  const selectedRatio = resolveContextBudgetRatio({ maxContextTokens, contextBudgetRatio: ratio })
  const index = Math.max(
    0,
    (CONTEXT_BUDGET_TIERS as readonly number[]).indexOf(selectedRatio),
  )
  const budgetLabel = formatContextBudget(tiers[index])
  const isDefault = ratio === null

  return (
    <div className={cn('space-y-1.5', className)}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] font-medium text-neutral-700 dark:text-neutral-200">
          {t('conversation.usage.contextBudget', { tokens: budgetLabel })}
        </span>
        {isDefault && (
          <span className="text-[10px] text-neutral-400 dark:text-neutral-500">
            {t('conversation.usage.contextBudgetDefault')}
          </span>
        )}
      </div>
      <div className="relative">
        {/* Stop markers sit behind the track so the three positions read as a
            scale rather than a continuous slider. */}
        <div className="pointer-events-none absolute inset-x-[9px] top-1/2 flex -translate-y-1/2 justify-between">
          {tiers.map((tokens, stop) => (
            <span
              key={tokens}
              aria-hidden="true"
              className={cn(
                'h-1.5 w-1.5 rounded-full',
                stop === index
                  ? 'bg-transparent'
                  : 'bg-neutral-400 dark:bg-neutral-500',
              )}
            />
          ))}
        </div>
        <BrandSlider
          min={0}
          max={tiers.length - 1}
          step={1}
          value={[index]}
          onValueChange={(values) => {
            const next = CONTEXT_BUDGET_TIERS[values[0]]
            if (next !== undefined) onRatioChange(next)
          }}
          aria-label={t('conversation.usage.contextBudgetAria', { tokens: budgetLabel })}
          className="relative"
        />
      </div>
    </div>
  )
}
