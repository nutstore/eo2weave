/**
 * ComposerContextBar — the single action row above the composer.
 *
 * Layout follows the design's `.context-bar`: one flex row with
 * `justify-content: space-between`, so the left slot (the side panel's
 * "which page am I reading" chip) and the right action cluster share a line
 * instead of stacking into two.
 *
 * The right-hand actions already existed as floating pills pinned to the
 * bottom-left of the message area (AssetsPopover, ProcessesPopover). The
 * design pulls them into one predictable row attached to the composer, so this
 * component composes those popovers in their `inline` variant instead of
 * reimplementing their panels.
 */
import type { ReactNode } from 'react'
import { MessageSquarePlus } from 'lucide-react'
import { useT } from '@/i18n'
import { AssetsPopover } from './AssetsPopover'
import { ProcessesPopover } from './ProcessesPopover'

export interface ComposerContextBarProps {
  /**
   * Left-aligned slot. The side panel passes its page chip and the image-gen
   * shortcut here; without them (non-side-panel mode) the row still renders,
   * right-aligned.
   */
  leading?: ReactNode
  /** Active conversation ID — scopes the file list. */
  convId?: string
  /** Open the shared FilePreview drawer with a pre-loaded blob. */
  onPreviewAsset?: (fileName: string, blob: Blob) => void
  /** Fires when the user starts a new conversation. Omit to hide the action. */
  onNewConversation?: () => void
}

export function ComposerContextBar({
  leading,
  convId,
  onPreviewAsset,
  onNewConversation,
}: ComposerContextBarProps) {
  const t = useT()

  return (
    <div className="mb-1.5 flex min-w-0 items-center justify-between gap-2 text-xs text-neutral-500 dark:text-neutral-400">
      {/* min-w-0 lets the page chip shrink and truncate instead of pushing the
          action cluster past the edge of a narrow side panel. gap-2 keeps the
          page chip and the image-gen shortcut apart when both are present; a
          child that renders null leaves no gap behind. */}
      <div className="flex min-w-0 items-center gap-2">{leading}</div>
      <div className="flex shrink-0 items-center gap-0.5">
        {/* Background processes — self-hides when the native host is absent. */}
        <ProcessesPopover variant="inline" />
        {/* Conversation files. */}
        <AssetsPopover convId={convId} onPreviewAsset={onPreviewAsset} variant="inline" />
        {onNewConversation && (
          <>
            <span className="mx-1 h-4 w-px bg-neutral-200 dark:bg-neutral-700" aria-hidden="true" />
            <button
              type="button"
              onClick={onNewConversation}
              aria-label={t('conversation.contextBar.newConversation')}
              title={t('conversation.contextBar.newConversation')}
              className="grid h-7 w-7 place-items-center rounded-md text-neutral-500 transition-colors hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800"
            >
              <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
            </button>
          </>
        )}
      </div>
    </div>
  )
}
