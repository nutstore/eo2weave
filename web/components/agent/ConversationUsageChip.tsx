/**
 * ConversationUsageChip — the wide-viewport cost shortcut, pinned to the
 * top-right corner of the message area (the design's `.project-usage`).
 *
 * Why this exists AGAIN: PR #458 moved the chip into the top bar for every
 * width, but the overlap it fixed only ever happened in the side panel. In the
 * side panel (viewport < 1024px) the centered message column (`mx-auto
 * max-w-3xl`) fills the container, so the absolutely-positioned chip covered
 * the transcript and the scroller slid underneath it. On a wide viewport the
 * same column still leaves the right-hand gutter the chip was designed for, so
 * the corner placement keeps working there — and moving it up to the top bar
 * only pushed a message-area detail into the chrome that never needed it.
 *
 * Split of responsibility (never both, never neither):
 *  - viewport >= 1024px → this chip, over the gutter
 *  - viewport <  1024px → `ConversationUsageEntry` in the top bar
 * Both read the same aggregation and open the same dialog.
 */

import { useEffect, useState } from 'react'
import { useT } from '@/i18n'
import { useConversationStore } from '@/store/conversation.store'
import { useConversationUsage } from './useConversationUsage'
import { ConversationUsageDialog } from './ConversationUsageDialog'

export function ConversationUsageChip() {
  const t = useT()
  // Cumulative cost of the active conversation. Same hook the top-bar entry
  // uses, so both surfaces report identical numbers.
  const usage = useConversationUsage()
  const activeConversationId = useConversationStore((s) => s.activeConversationId)
  const [open, setOpen] = useState(false)
  // Which conversation the dialog was opened for — see ConversationUsageEntry
  // for why `open` alone is not enough (one painted frame would otherwise show
  // the NEW conversation's numbers).
  const [openedForId, setOpenedForId] = useState<string | null>(null)

  useEffect(() => {
    if (openedForId !== null && activeConversationId !== openedForId) {
      setOpen(false)
    }
  }, [activeConversationId, openedForId])

  // Cleared or brand-new conversation: close instead of reopening on its own
  // the moment usage returns.
  useEffect(() => {
    if (!usage) {
      setOpen(false)
      setOpenedForId(null)
    }
  }, [usage])

  // Nothing spent yet — the chip would read "~¥0.00", which is noise.
  if (!usage) return null

  const label = t('conversation.usageBar.chipLabel', { amount: usage.amountLabel ?? '—' })

  return (
    // Absolutely positioned against the message area's `relative` wrapper,
    // which ConversationView owns. `z-20` keeps it above the scroller that
    // fills the same box; the gutter under it is empty text-free space.
    <div className="absolute right-4 top-2 z-20 text-xs leading-[1.4]">
      <button
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        onClick={() => {
          setOpenedForId(activeConversationId)
          setOpen(true)
        }}
        className="flex h-[34px] items-center whitespace-nowrap rounded-lg px-2 text-xs leading-none tabular-nums text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200 dark:focus-visible:ring-offset-neutral-950"
      >
        {/* amountLabel carries the "~" prefix: the figure is an estimate from
            published model pricing, never a billed amount. */}
        {usage.amountLabel ?? '—'}
      </button>

      <ConversationUsageDialog
        open={open && activeConversationId === openedForId}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) setOpenedForId(null)
        }}
        conversationId={openedForId}
        usage={usage}
      />
    </div>
  )
}
