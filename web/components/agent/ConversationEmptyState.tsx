/**
 * ConversationEmptyState — placeholder when no messages exist.
 */

import { MessageSquare } from 'lucide-react'
import { useT } from '@/i18n'
import { useConversationStore } from '@/store/conversation.store'
import { DoubanPromptStarters } from './DoubanPromptStarters'
import { isDoubanSidePanel } from './douban-side-panel'

export interface ConversationEmptyStateProps {
  /**
   * True when the 豆瓣 credit gate blocks asking. Owned by ConversationView,
   * which disables the composer with the same value so the block and the
   * input can never disagree.
   */
  doubanGated?: boolean
  /** Send a suggested question (the composer's send path). */
  onPickQuestion?: (question: string) => void
}

export function ConversationEmptyState({
  doubanGated = false,
  onPickQuestion,
}: ConversationEmptyStateProps = {}) {
  const t = useT()
  // Not memoized: `recoverSidePanelSession()` can backfill the hostname AFTER
  // this component mounts (a panel that reloaded after routing), and a cached
  // verdict would keep the block hidden for the rest of the page load.
  const isDouban = isDoubanSidePanel()
  // Direct conversations get their own positioning copy (casual-chat framing).
  const isDirect = useConversationStore(
    (s) => !!s.activeConversationId && s.conversations.find((c) => c.id === s.activeConversationId)?.kind === 'direct'
  )

  if (isDirect) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-center">
        <div className="max-w-lg space-y-3">
          <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-primary/10 text-primary">
            <MessageSquare className="h-5 w-5" aria-hidden />
          </div>
          <h3 className="text-xl font-semibold tracking-tight text-foreground">{t('conversation.empty.title')}</h3>
          <p className="text-sm leading-relaxed text-muted-foreground">{t('conversation.directChat.inputPlaceholder')}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full items-center justify-center">
      <div className="mx-auto w-full max-w-2xl space-y-6 px-4">
        <div className="flex flex-col items-center text-center">
          <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-primary-500 to-primary-600 shadow-xl shadow-primary-500/20">
            <MessageSquare className="h-8 w-8 text-white" />
          </div>
          <h3 className="mb-2 text-lg font-semibold text-foreground">
            {t('conversation.empty.title')}
          </h3>
          <p className="max-w-md text-sm leading-relaxed text-neutral-500 dark:text-neutral-400">
            {isDouban && doubanGated
              ? t('conversation.empty.doubanStarters.gatedLead')
              : t('conversation.empty.description')}
          </p>
        </div>
        <DoubanPromptStarters gated={doubanGated} onPick={onPickQuestion} />
      </div>
    </div>
  )
}
