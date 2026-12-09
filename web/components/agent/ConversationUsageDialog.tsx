/**
 * ConversationUsageDialog — the breakdown behind both cost entries.
 *
 * Two entries open this dialog, and they are mutually exclusive by viewport:
 *  - wide viewports (>= 1024px): `ConversationUsageChip`, pinned to the
 *    message area's top-right corner, where the centered message column
 *    (`mx-auto max-w-3xl`) leaves the gutter it sits in.
 *  - narrow viewports / side panel: `ConversationUsageEntry` in TopBar, because
 *    there the column fills the container and a corner chip would cover the
 *    transcript.
 *
 * All numbers come from `useConversationUsage`, which aggregates every
 * assistant message in the active conversation.
 */

import { X } from 'lucide-react'
import {
  BrandButton,
  BrandDialog,
  BrandDialogBody,
  BrandDialogClose,
  BrandDialogContent,
  BrandDialogFooter,
  BrandDialogHeader,
  BrandDialogTitle,
} from '@creatorweave/ui'
import { useT } from '@/i18n'
import { formatTokens } from '@/lib/utils'
import { formatUsageTokens } from './useConversationUsage'
import type { ConversationUsage } from './useConversationUsage'

export interface ConversationUsageDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The conversation the dialog was opened for — `open` is only honored while it matches. */
  conversationId: string | null
  /** Shared aggregation from the entry's `useConversationUsage` call. */
  usage: ConversationUsage | null
}

export function ConversationUsageDialog({
  open,
  onOpenChange,
  conversationId,
  usage,
}: ConversationUsageDialogProps) {
  const t = useT()

  // The dialog was opened for a specific conversation. If the active
  // conversation changed, refuse to render — even for one commit — with the
  // new conversation's numbers: the effect that resets `open` in the entry
  // only runs after paint, and a synchronous close would be a setState in
  // render. Gating here means the worst case is the dialog unmounting for a
  // frame, never showing another conversation's costs.
  if (conversationId === null) return null

  // The entry that opens this dialog is hidden without usage, so a null here
  // only happens if the conversation was cleared while the dialog was open.
  if (!usage) return null

  const tokens = formatUsageTokens(usage)
  const unknown = usage.totalCost === null
  // Segment widths are token proportions, matching the old full-width bar that
  // this dialog replaced. Guard the divisor: totalTokens is > 0 by contract
  // (useConversationUsage returns null otherwise), but a 0 here would paint
  // NaN% widths instead of failing loudly.
  const total = usage.totalTokens || 1
  const pct = (n: number) => `${(n / total) * 100}%`

  const row = (label: string, tokenCount: string, cost: string, dotClass: string) => (
    <div className="flex items-center justify-between gap-3 py-1.5 text-sm">
      <span className="flex items-center gap-2 text-neutral-500 dark:text-neutral-400">
        <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} />
        {label}
      </span>
      <span className="flex items-baseline gap-3 tabular-nums">
        <span className="text-neutral-700 dark:text-neutral-200">{tokenCount}</span>
        <span className="w-16 text-right text-neutral-500 dark:text-neutral-400">{cost}</span>
      </span>
    </div>
  )

  return (
    <BrandDialog open={open} onOpenChange={onOpenChange}>
      <BrandDialogContent className="max-w-sm" aria-describedby={undefined}>
        <BrandDialogHeader>
          <BrandDialogTitle className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
            {t('conversation.usageBar.title')}
          </BrandDialogTitle>
          <BrandDialogClose asChild>
            <button
              type="button"
              aria-label={t('common.close')}
              className="rounded-md p-1 text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-600 dark:hover:bg-neutral-700 dark:hover:text-neutral-200"
            >
              <X className="h-4 w-4" />
            </button>
          </BrandDialogClose>
        </BrandDialogHeader>

        <BrandDialogBody className="space-y-1">
          {/* 3-segment stacked bar — the same blue/emerald/violet split the old
              full-width usage bar used, so the proportions read at a glance
              before the numbers. */}
          <div
            data-testid="usage-segments"
            className="mb-3 flex h-2 w-full overflow-hidden rounded-full bg-neutral-200/60 dark:bg-neutral-800/60"
            title={t('conversation.usageBar.barTooltip', {
              input: tokens.input,
              output: tokens.output,
              cache: tokens.cache,
            })}
          >
            {usage.input > 0 && (
              <div
                data-testid="usage-segment-input"
                className="h-full bg-blue-500 dark:bg-blue-400"
                style={{ width: pct(usage.input) }}
              />
            )}
            {usage.output > 0 && (
              <div
                data-testid="usage-segment-output"
                className="h-full bg-emerald-500 dark:bg-emerald-400"
                style={{ width: pct(usage.output) }}
              />
            )}
            {usage.cache > 0 && (
              <div
                data-testid="usage-segment-cache"
                className="h-full bg-violet-500 dark:bg-violet-400"
                style={{ width: pct(usage.cache) }}
              />
            )}
          </div>

          {row(
            t('conversation.usageBar.input'),
            tokens.input,
            usage.formatted.input ?? '—',
            'bg-blue-500 dark:bg-blue-400'
          )}
          {row(
            t('conversation.usageBar.output'),
            tokens.output,
            usage.formatted.output ?? '—',
            'bg-emerald-500 dark:bg-emerald-400'
          )}
          {row(
            t('conversation.usageBar.cache'),
            tokens.cache,
            usage.formatted.cache ?? '—',
            'bg-violet-500 dark:bg-violet-400'
          )}

          <div className="mt-1 flex items-center justify-between gap-3 border-t border-neutral-200 py-2 text-sm dark:border-neutral-700">
            <span className="font-medium text-neutral-700 dark:text-neutral-200">
              {t('conversation.usageBar.total')}
            </span>
            <span className="flex items-baseline gap-3 tabular-nums">
              <span className="text-neutral-500 dark:text-neutral-400">
                {formatTokens(usage.totalTokens)}
              </span>
              <span className="w-16 text-right font-semibold text-neutral-800 dark:text-neutral-100">
                {usage.formatted.total ?? '—'}
              </span>
            </span>
          </div>

          <p className="pt-1 text-xs text-neutral-400 dark:text-neutral-500">
            {unknown
              ? t('conversation.usageBar.unknownPricing', {
                  // unpricedModelLabel covers every unpriced request: named
                  // models AND the 'unknown' sentinel for metadata-less
                  // records. It can only be null if no request was unpriced,
                  // in which case `unknown` is false and this branch never
                  // renders — no priced model is ever named as unpriced.
                  model: usage.unpricedModelLabel ?? 'unknown',
                })
              : t('conversation.usageBar.modelLine', { model: usage.modelLabel })}
          </p>
          {/* These figures are derived from published per-token pricing, not
              from a bill — say so where the numbers are being scrutinized. */}
          <p className="text-xs text-neutral-400 dark:text-neutral-500">
            {t('conversation.usageBar.estimateNote')}
          </p>
        </BrandDialogBody>

        <BrandDialogFooter>
          <BrandButton variant="secondary" onClick={() => onOpenChange(false)}>
            {t('common.close')}
          </BrandButton>
        </BrandDialogFooter>
      </BrandDialogContent>
    </BrandDialog>
  )
}
