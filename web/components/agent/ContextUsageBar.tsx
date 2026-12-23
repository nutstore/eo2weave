/**
 * ContextUsageBar — compact context-window usage indicator.
 *
 * Matches the prototype: a 16px SVG ring (track + progress arc) as a quiet
 * icon button. The percentage and token counts live in a hover/focus popover
 * instead of sitting inline, because the inline "12% 100.2K/1048.6K" string
 * pushed the model controls around and made the composer's right side noisy.
 *
 * The popover is PORTAL-RENDERED, not an absolutely-positioned child. The
 * composer container carries `overflow-hidden rounded-2xl` (AgentRichInput),
 * so any in-tree popover gets clipped at the composer's edge — the detail card
 * simply disappeared. Every other composer dropdown (AgentModeSelect,
 * DiskWritePolicySelect, AgentDropdown) solves this the same way: portal to
 * document.body with fixed coordinates, repositioned on scroll/resize.
 *
 * The ring is pure SVG (no conic-gradient mask), so the arc length is exact
 * and it renders identically in every browser. Tone follows the same
 * thresholds as before (>=95 danger, >=85 warning).
 */

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { useT } from '@/i18n'
import { cn, formatTokensCompact } from '@/lib/utils'
import type { ContextWindowUsage } from '@/agent/message-types'
import {
  hasContextBudgetTiers,
  resolveCompressionTriggerTokens,
  resolveContextBudgetTokens,
} from '@/agent/loop/context-compression'
import { useSettingsStore } from '@/store/settings.store'
import { getModelContextWindow } from '@/agent/providers/model-store'
import { ContextBudgetSlider } from './ContextBudgetSlider'

interface ContextUsageBarProps {
  contextWindowUsage: ContextWindowUsage | null
  isProcessing: boolean
  /**
   * The window of the model the composer will use. Only consulted when no usage
   * snapshot exists yet (a new conversation) — it is what makes the budget
   * control reachable before the first message.
   */
  modelContextWindow?: number
}

const RADIUS = 7.5
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

export function ContextUsageBar({
  contextWindowUsage,
  isProcessing,
  modelContextWindow,
}: ContextUsageBarProps) {
  const t = useT()
  const popoverId = useId()
  const contextBudgetRatio = useSettingsStore((state) => state.contextBudgetRatio)
  const setContextBudgetRatio = useSettingsStore((state) => state.setContextBudgetRatio)
  const providerType = useSettingsStore((state) => state.providerType)
  const modelName = useSettingsStore((state) => state.modelName)
  // A brand-new conversation has no usage snapshot yet, but the user still
  // needs to see — and set — the budget before the first message. The selected
  // model's window supplies the denominator until the first turn reports one.
  const settingsModelWindow = useMemo(
    () => (providerType && modelName ? getModelContextWindow(providerType, modelName) : 0),
    [providerType, modelName]
  )
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)

  const close = useCallback(() => setOpen(false), [])

  // Outside click closes, like every other composer dropdown. The popover is
  // portal-rendered, so the check has to cover both the trigger and the portal.
  useEffect(() => {
    if (!open) return
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node
      if (!triggerRef.current?.contains(target) && !popoverRef.current?.contains(target)) {
        close()
      }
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
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [open, close])

  // Keep the fixed-position portal aligned with the ring while the page moves.
  useLayoutEffect(() => {
    if (!open) {
      setPosition(null)
      return
    }
    const updatePosition = () => {
      const trigger = triggerRef.current
      const popover = popoverRef.current
      if (!trigger || !popover) return
      const triggerRect = trigger.getBoundingClientRect()
      const popoverRect = popover.getBoundingClientRect()
      const margin = 8
      // Right-align with the ring, then clamp inside the viewport.
      const left = Math.min(
        Math.max(margin, triggerRect.right - popoverRect.width),
        Math.max(margin, window.innerWidth - popoverRect.width - margin)
      )
      // Prefer above the composer; flip below when there is no room.
      const aboveTop = triggerRect.top - popoverRect.height - 8
      const top = aboveTop >= margin ? aboveTop : triggerRect.bottom + 8
      setPosition({ top, left })
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [open])

  const getUsageTone = (
    usagePercent: number
  ): { ring: string; text: string; bar: string; label: string } => {
    if (usagePercent >= 95) {
      return {
        ring: 'text-danger',
        text: 'text-danger',
        bar: 'bg-danger',
        label: t('conversation.usage.highRisk'),
      }
    }
    if (usagePercent >= 85) {
      return {
        ring: 'text-warning',
        text: 'text-warning',
        bar: 'bg-warning',
        label: t('conversation.usage.nearLimit'),
      }
    }
    return {
      ring: 'text-primary-600 dark:text-primary-400',
      text: 'text-neutral-600 dark:text-neutral-300',
      bar: 'bg-primary-500',
      label: t('conversation.usage.comfortable'),
    }
  }

  const modelMaxTokens =
    contextWindowUsage?.modelMaxTokens ??
    contextWindowUsage?.maxTokens ??
    modelContextWindow ??
    settingsModelWindow
  if (!modelMaxTokens) return null

  const usedTokens = contextWindowUsage?.usedTokens ?? 0
  const reserveTokens = contextWindowUsage?.reserveTokens ?? 0
  // Usage is measured against the SELECTED budget, not the raw window: a 300K
  // budget on a 1M model is what the conversation may actually fill, and it is
  // the number the compression trigger is computed from.
  const budgetTokens = resolveContextBudgetTokens({
    maxContextTokens: modelMaxTokens,
    contextBudgetRatio,
  })
  const displayPercent = Math.max(0, Math.min(100, (usedTokens / budgetTokens) * 100))
  const tone = getUsageTone(displayPercent)
  const amount = `${formatTokensCompact(usedTokens)} / ${formatTokensCompact(budgetTokens)}`
  const triggerTokens = resolveCompressionTriggerTokens({
    maxContextTokens: modelMaxTokens,
    reserveTokens,
    contextBudgetRatio,
  })
  // Where the compression gate sits on the bar, so the number has a position.
  const triggerPercent = Math.max(0, Math.min(100, (triggerTokens / budgetTokens) * 100))
  const tiersAvailable = hasContextBudgetTiers(modelMaxTokens)
  const triggerLine = tiersAvailable
    ? t('conversation.usage.triggersAtBudget', { tokens: formatTokensCompact(triggerTokens) })
    : t('conversation.usage.triggersAtWindow', { tokens: formatTokensCompact(triggerTokens) })
  // Kept as the hover title: the raw budget maths is useful when a number looks
  // wrong, but it is noise in a card this small.
  const budgetMath = t('conversation.tokenBudget', {
    effectiveBudget: Math.max(0, budgetTokens - reserveTokens),
    modelMaxTokens: budgetTokens,
    reserveTokens,
  })

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`${t('conversation.usage.contextUsage')}: ${displayPercent.toFixed(0)}%, ${amount}`}
        aria-describedby={open ? popoverId : undefined}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:text-neutral-500 dark:hover:bg-neutral-800 dark:hover:text-neutral-300 dark:focus-visible:ring-offset-neutral-900"
      >
        <svg
          viewBox="0 0 20 20"
          className="h-4 w-4 overflow-visible"
          fill="none"
          aria-hidden="true"
        >
          <circle
            cx="10"
            cy="10"
            r={RADIUS}
            strokeWidth="2.2"
            className="stroke-neutral-300 dark:stroke-neutral-600"
          />
          <circle
            cx="10"
            cy="10"
            r={RADIUS}
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeDasharray={`${(CIRCUMFERENCE * displayPercent) / 100} ${CIRCUMFERENCE}`}
            className={cn('origin-center -rotate-90', tone.ring)}
            stroke="currentColor"
          />
        </svg>
        {isProcessing && (
          <span className="absolute bottom-1 right-1 h-1.5 w-1.5 animate-pulse rounded-full bg-primary-500" />
        )}
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            id={popoverId}
            role="dialog"
            aria-label={t('conversation.usage.contextUsage')}
            title={budgetMath}
            className="pointer-events-auto fixed z-50 w-[284px] rounded-2xl border border-neutral-200/70 bg-white p-3.5 shadow-xl shadow-neutral-900/[0.08] dark:border-neutral-700/70 dark:bg-neutral-900 dark:shadow-black/40"
            style={
              position
                ? { top: position.top, left: position.left }
                : { visibility: 'hidden', top: 0, left: 0 }
            }
          >
            {/* Title row with an explicit close: the card hosts a control now, so
              "click the ring again" is no longer the only way out. */}
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-neutral-600 dark:text-neutral-300">
                {t('conversation.usage.contextUsage')}
              </span>
              <button
                type="button"
                onClick={close}
                aria-label={t('common.close')}
                className="-mr-1 rounded-md p-1 text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-600 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Headline: the percentage is what the ring shows, the pair explains
              it in absolute tokens. */}
            <div className="mt-1 flex items-baseline gap-2">
              <span className={cn('text-xl font-semibold tabular-nums leading-none', tone.text)}>
                {displayPercent.toFixed(1)}%
              </span>
              <span className="text-[11px] tabular-nums text-neutral-400 dark:text-neutral-500">
                {t('conversation.usage.usedOfBudget', {
                  used: formatTokensCompact(usedTokens),
                  budget: formatTokensCompact(budgetTokens),
                })}
              </span>
            </div>

            {/* Usage bar with the compression gate marked on it, so the trigger
              number has a position instead of floating in prose. */}
            <div className="relative mt-2.5">
              <div className="h-2 overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800">
                <div
                  className={cn('h-full rounded-full', tone.bar)}
                  style={{ width: `${displayPercent}%` }}
                />
              </div>
              <span
                aria-hidden="true"
                className="absolute -top-0.5 bottom-0 w-px bg-neutral-300 dark:bg-neutral-600"
                style={{ left: `${triggerPercent}%` }}
              />
            </div>
            <p className="mt-1.5 text-[10px] leading-snug text-neutral-400 dark:text-neutral-500">
              {triggerLine}
            </p>

            {tiersAvailable && (
              <div className="mt-3 border-t border-neutral-100 pt-3 dark:border-neutral-800">
                <ContextBudgetSlider
                  maxContextTokens={modelMaxTokens}
                  ratio={contextBudgetRatio}
                  onRatioChange={setContextBudgetRatio}
                />
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  )
}
