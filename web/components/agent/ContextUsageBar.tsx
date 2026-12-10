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

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '@/i18n'
import { cn } from '@/lib/utils'
import type { ContextWindowUsage } from '@/agent/message-types'
import { hasContextBudgetTiers, resolveContextBudgetTokens } from '@/agent/loop/context-compression'
import { useSettingsStore } from '@/store/settings.store'
import { ContextBudgetSlider } from './ContextBudgetSlider'

interface ContextUsageBarProps {
  contextWindowUsage: ContextWindowUsage | null
  isProcessing: boolean
}

const RADIUS = 7.5
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

export function ContextUsageBar({
  contextWindowUsage,
  isProcessing,
}: ContextUsageBarProps) {
  const t = useT()
  const popoverId = useId()
  const contextBudgetRatio = useSettingsStore((state) => state.contextBudgetRatio)
  const setContextBudgetRatio = useSettingsStore((state) => state.setContextBudgetRatio)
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
        Math.max(margin, window.innerWidth - popoverRect.width - margin),
      )
      // Prefer above the composer; flip below when there is no room.
      const aboveTop = triggerRect.top - popoverRect.height - 8
      const top =
        aboveTop >= margin ? aboveTop : triggerRect.bottom + 8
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

  const getUsageTone = (usagePercent: number): { ring: string; text: string; label: string } => {
    if (usagePercent >= 95) {
      return {
        ring: 'text-danger',
        text: 'text-danger',
        label: t('conversation.usage.highRisk'),
      }
    }
    if (usagePercent >= 85) {
      return {
        ring: 'text-warning',
        text: 'text-warning',
        label: t('conversation.usage.nearLimit'),
      }
    }
    return {
      ring: 'text-primary-600 dark:text-primary-400',
      text: 'text-neutral-600 dark:text-neutral-300',
      label: t('conversation.usage.comfortable'),
    }
  }

  /**
   * Compact token count: 99600 → "99.6K", 1000000 → "1.0M".
   *
   * The M step matters: a 1M-context model rendered as "1000.0k" looks like a
   * broken number.
   */
  const formatTokenCompact = (value: number): string => {
    if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
    if (value >= 1000) return `${(value / 1000).toFixed(1)}K`
    return `${value}`
  }

  if (!contextWindowUsage) return null

  const reserveTokens = contextWindowUsage.reserveTokens
  const modelMaxTokens =
    contextWindowUsage.modelMaxTokens ?? contextWindowUsage.maxTokens + reserveTokens
  // Usage is measured against the SELECTED budget, not the raw window: a 300K
  // budget on a 1M model is what the conversation may actually fill, and it is
  // the number the compression trigger is computed from.
  const budgetTokens = resolveContextBudgetTokens({
    maxContextTokens: modelMaxTokens,
    contextBudgetRatio,
  })
  const displayPercent = Math.max(
    0,
    Math.min(100, (contextWindowUsage.usedTokens / budgetTokens) * 100),
  )
  const tone = getUsageTone(displayPercent)
  const amount = `${formatTokenCompact(contextWindowUsage.usedTokens)} / ${formatTokenCompact(budgetTokens)}`

  const tooltip = t('conversation.tokenBudget', {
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
          <span className="bg-primary-500 absolute right-1 bottom-1 h-1.5 w-1.5 animate-pulse rounded-full" />
        )}
      </button>

      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={popoverRef}
          id={popoverId}
          role="dialog"
          aria-label={t('conversation.usage.contextUsage')}
          className="pointer-events-auto fixed z-50 w-[264px] rounded-lg border border-neutral-200 bg-white px-2.5 py-2 shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
          style={position ? { top: position.top, left: position.left } : { visibility: 'hidden', top: 0, left: 0 }}
        >
          <div className="flex items-baseline gap-1.5">
            <span className={cn('text-xs font-semibold tabular-nums', tone.text)}>
              {displayPercent.toFixed(1)}%
            </span>
            <span className="text-[11px] tabular-nums text-neutral-500 dark:text-neutral-400">
              {amount}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400">
            {t('conversation.usage.contextUsage')}
          </div>
          <div className="mt-1 text-[10px] leading-snug text-neutral-400 dark:text-neutral-500">
            {tooltip}
          </div>
          <div className="mt-2 border-t border-neutral-200 pt-2 dark:border-neutral-700">
            {hasContextBudgetTiers(modelMaxTokens) ? (
              <ContextBudgetSlider
                maxContextTokens={modelMaxTokens}
                ratio={contextBudgetRatio}
                onRatioChange={setContextBudgetRatio}
              />
            ) : (
              <p className="text-[10px] leading-snug text-neutral-400 dark:text-neutral-500">
                {t('conversation.usage.contextBudgetSmallModel')}
              </p>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
