/**
 * DoubanPromptStarters — "你可以试试这样问" block for the 豆瓣 side panel.
 *
 * Design source: 怡氧知知页面设计/侧边栏与签到积分引导
 * (`prompt-starters` / `.suggestion` in the prototype HTML).
 *
 * Scope (product decision 2026-12-14): this block is 豆瓣-specific and
 * side-panel-only. It is deliberately NOT a generic "suggested questions"
 * feature — the copy is movie-review specific, and the gate below only makes
 * sense for a site whose WebMCP package we ship.
 *
 * Gating: see `useGatewayCreditGate` for the rule. When gated the buttons are
 * disabled (not hidden) so the user can still see what the site can do; the
 * composer shows the claim card above the input. Clicking a button sends the
 * question immediately — same "click = do it" contract as the follow-up chips
 * in ConversationView.
 */

import { useMemo } from 'react'
import { useT } from '@/i18n'
import { track } from '@/lib/analytics'
import { isDoubanSidePanel } from './douban-side-panel'

const QUESTION_COUNT = 3

export interface DoubanPromptStartersProps {
  /** True when the credit gate blocks asking (see useGatewayCreditGate). */
  gated: boolean
  /** Send the chosen question. */
  onPick?: (question: string) => void
}

export function DoubanPromptStarters({ gated, onPick }: DoubanPromptStartersProps) {
  const t = useT()
  // The binding cannot change without a panel reload, so resolve once.
  const isDouban = useMemo(() => isDoubanSidePanel(), [])

  const questions = useMemo(
    () =>
      Array.from({ length: QUESTION_COUNT }, (_, i) =>
        t(`conversation.empty.doubanStarters.q${i + 1}` as never),
      ),
    [t],
  )

  if (!isDouban) return null

  return (
    <div className="w-full space-y-2 pt-2">
      <p className="text-left text-xs font-medium text-neutral-500 dark:text-neutral-400">
        {t('conversation.empty.doubanStarters.label')}
      </p>
      <div className="flex flex-col gap-2">
        {questions.map((question, index) => (
          <button
            key={index}
            type="button"
            disabled={gated}
            onClick={() => {
              // `question_number` is 1-based to match the tracking plan.
              track('eo2weave_suggested_question_btn', { question_number: index + 1 })
              onPick?.(question)
            }}
            className="w-full rounded-xl border border-neutral-200 bg-white px-4 py-3 text-left text-sm leading-relaxed text-neutral-700 transition-colors hover:border-primary-300 hover:bg-primary-50/40 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-neutral-200 disabled:hover:bg-white dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:border-primary-600 dark:hover:bg-neutral-700/60 dark:disabled:hover:bg-neutral-800"
          >
            {question}
          </button>
        ))}
      </div>
    </div>
  )
}
