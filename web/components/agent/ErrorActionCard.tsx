/**
 * ErrorActionCard — shared card shell for conversation error/action
 * surfaces (ConversationErrorBanner branches + CreditShortageBanner).
 *
 * Replaces the old full-width tinted strip banners with the product
 * prototype's card language (付费 - 购买积分入口 prototype's credit-error
 * card), per 巍巍 2026-12-02: every LLM failure surfaces as THIS card —
 *   card      radius 14px, padding 10px 14px, white, 1px neutral gray
 *             border (border-border/60 — NOT the prototype's pale-orange
 *             ring; its orange left accent bar is dropped as well).
 *             Density is CONVERSATION-level (~56px tall), not the
 *             console's 96px card — the console card spec was the visual
 *             language, not the metrics (巍巍 2026-12-02: "怎么这么大").
 *   icon      36×36 radius-12 tone tile with a 20px glyph
 *   title     14px/1.4 semibold #39453f
 *   content   12px/1.5 #69766f (pass extra nodes via children, e.g. the
 *             collapsible details block)
 *   CTA       h-8 radius-8 #218d7c → hover #197568, 13px/600 white —
 *             uniform green regardless of tone (consistency beats
 *             per-tone tinting)
 *   close     absolute 4/4, 24×24 #7d8882
 */

import type { ReactNode } from 'react'
import { X } from 'lucide-react'

export type ErrorCardTone = 'amber' | 'red' | 'blue'

/** 24px stroke alert-circle glyph shared by the amber warning cards. */
export function AlertGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className ?? 'h-6 w-6'}
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M12 8v4" />
      <path d="M12 16h.01" />
    </svg>
  )
}

const TONE_TILE = {
  amber: 'bg-[#fff7e3] dark:bg-[#3a2f16]',
  red: 'bg-[#fdecec] dark:bg-[#3a1d1d]',
  blue: 'bg-[#e8f1fd] dark:bg-[#16293e]',
} as const

const TONE_GLYPH = {
  amber: 'text-[#ff9800] dark:text-[#ffb74d]',
  red: 'text-[#ef4444] dark:text-[#f87171]',
  blue: 'text-[#3b82f6] dark:text-[#60a5fa]',
} as const

export interface ErrorActionCardProps {
  tone: ErrorCardTone
  /** 24px glyph rendered inside the tone tile (lucide icon element). */
  icon: ReactNode
  title: string
  /** Description line(s) and optional extras (details block) below the title. */
  children?: ReactNode
  /** Uniform green CTA; omit for a card without an action. */
  actionLabel?: string
  onAction?: () => void
  onDismiss?: () => void
  dismissLabel?: string
  /** 'alert' for hard failures, 'status' for proactive notices. */
  role?: 'alert' | 'status'
}

export function ErrorActionCard({
  tone,
  icon,
  title,
  children,
  actionLabel,
  onAction,
  onDismiss,
  dismissLabel,
  role = 'alert',
}: ErrorActionCardProps) {
  return (
    <div
      role={role}
      className="relative mx-auto mb-2 flex w-full max-w-3xl flex-wrap items-center gap-3 rounded-[14px] border border-border/60 bg-white px-4 py-3 dark:bg-[#1d1a12]"
    >
      <div className={`grid h-9 w-9 shrink-0 place-items-center rounded-[12px] ${TONE_TILE[tone]}`}>
        <span className={`grid place-items-center ${TONE_GLYPH[tone]}`}>{icon}</span>
      </div>
      <div className="min-w-0 flex-1">
        <p className="m-0 text-[14px] font-semibold leading-[1.4] text-[#39453f] dark:text-[#f0e6d2]">
          {title}
        </p>
        <div className="mt-0.5 text-[12px] leading-[1.5] text-[#69766f] dark:text-[#a89f8c]">
          {children}
        </div>
      </div>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          // mr-5 reserves the corner close button's footprint — on a narrow
          // card the CTA (flex sibling, ml-auto) would otherwise slide under
          // the absolutely-positioned ×.
          className="ml-auto mr-5 inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-[8px] bg-[#218d7c] px-3.5 text-[13px] font-semibold leading-none text-white shadow-[0_2px_8px_rgba(33,141,124,0.2)] transition-colors hover:bg-[#197568]"
        >
          {actionLabel}
        </button>
      )}
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={dismissLabel}
          className="absolute right-1 top-1 grid h-6 w-6 place-items-center rounded-full text-[#7d8882] transition-colors hover:bg-black/5 hover:text-[#39453f] dark:text-[#6b837e] dark:hover:bg-white/10 dark:hover:text-[#f0e6d2]"
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}
