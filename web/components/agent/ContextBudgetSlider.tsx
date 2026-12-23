/**
 * ContextBudgetSlider — the 3-stop context-budget picker.
 *
 * A 1M-window model offers a fraction of its window as the working context
 * budget: 300K / 600K / 900K. Compression then fires at 90% of the selected
 * budget, so picking 300K compresses at 270K.
 *
 * Each stop carries a hint about what it is for (hover), because "600K" alone
 * tells a user nothing about whether they need it. The dots are also click
 * targets, so the slider works without a precise drag.
 *
 * Smaller windows get no tiers: the feature exists to cap a huge window for
 * cost, and a 30% tier of a 400K window is not the 300K/600K/900K shape this
 * was designed around. Those models keep the plain "90% of the window" gate and
 * this component renders nothing.
 */

import { useMemo } from 'react'
import {
  BrandSlider,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@creatorweave/ui'
import { useT } from '@/i18n'
import { cn, formatTokensCompact } from '@/lib/utils'
import {
  CONTEXT_BUDGET_TIERS,
  hasContextBudgetTiers,
  resolveContextBudgetRatio,
  resolveContextBudgetTiers,
  resolveDefaultContextBudgetRatio,
} from '@/agent/loop/context-compression'

export interface ContextBudgetSliderProps {
  /** The model's advertised context window. */
  maxContextTokens: number
  /** Persisted tier ratio; `null` = the default tier. */
  ratio: number | null
  onRatioChange: (ratio: number) => void
  className?: string
}

/** Matches THUMB_SIZE/2 in the slider primitive, so dots sit under the thumb. */
const THUMB_INSET = 8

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
  const index = Math.max(0, (CONTEXT_BUDGET_TIERS as readonly number[]).indexOf(selectedRatio))
  // The chip marks the default *value*, not "untouched": picking 300K by hand
  // still leaves the user on the default tier.
  const isDefault = selectedRatio === resolveDefaultContextBudgetRatio(maxContextTokens)
  const hints = [
    t('conversation.usage.tierHintStandard'),
    t('conversation.usage.tierHintComplex'),
    t('conversation.usage.tierHintLong'),
  ]

  return (
    <div className={cn('space-y-2', className)}>
      {/* Centred headline: the selected budget is what this block is about. */}
      <div className="flex items-baseline justify-center gap-1 text-[11px]">
        <span className="font-medium text-neutral-700 dark:text-neutral-200">
          {t('conversation.usage.contextBudgetValue', {
            tokens: formatTokensCompact(tiers[index]),
          })}
        </span>
        {isDefault && (
          <span className="text-neutral-400 dark:text-neutral-500">
            · {t('conversation.usage.contextBudgetDefault')}
          </span>
        )}
      </div>

      <TooltipProvider delayDuration={150}>
        <div className="relative">
          <BrandSlider
            min={0}
            max={tiers.length - 1}
            step={1}
            value={[index]}
            onValueChange={(values) => {
              const next = CONTEXT_BUDGET_TIERS[values[0]]
              if (next !== undefined) onRatioChange(next)
            }}
            aria-label={t('conversation.usage.contextBudgetAria', {
              tokens: formatTokensCompact(tiers[index]),
            })}
          />

          {/* Stop dots: hover for the hint, click to jump. The dot under the
              thumb stays transparent to pointer events so dragging still works
              from the current stop. */}
          <div className="pointer-events-none absolute inset-0">
            {tiers.map((tokens, stop) => (
              <Tooltip key={tokens}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={t('conversation.usage.contextBudgetAria', {
                      tokens: formatTokensCompact(tokens),
                    })}
                    onClick={() => onRatioChange(CONTEXT_BUDGET_TIERS[stop])}
                    className={cn(
                      'absolute top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full',
                      stop === index ? 'pointer-events-none' : 'pointer-events-auto'
                    )}
                    style={{
                      left: `calc(${THUMB_INSET}px + (100% - ${THUMB_INSET * 2}px) * ${
                        stop / (tiers.length - 1)
                      })`,
                    }}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full',
                        stop === index
                          ? 'bg-transparent'
                          : 'bg-neutral-400/80 dark:bg-neutral-500/80'
                      )}
                    />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top" className="max-w-[200px] text-[11px] leading-snug">
                  {t('conversation.usage.tierHint', {
                    tokens: formatTokensCompact(tokens),
                    hint: hints[stop],
                  })}
                </TooltipContent>
              </Tooltip>
            ))}
          </div>
        </div>
      </TooltipProvider>
    </div>
  )
}
