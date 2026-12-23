'use client'

import { useState } from 'react'
import { Loader2, BookOpen } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@creatorweave/ui'
import { isSidePanelMode } from '@/agent/workspace-assistant-context'
import { useFollowedTab } from './useFollowedTab'
import { useT } from '@/i18n'

/**
 * ActiveTabIndicator — a small chip above the composer (side-panel mode only)
 * showing the title of the tab the AI is currently "looking at".
 *
 * Page context follows the user's ACTIVE tab (see resolvePageContextTab in
 * the extension background), but that's invisible until the user sends a
 * message and inspects the context snapshot. This chip makes the follow
 * state visible at all times: switch tabs → the title updates live, so the
 * user always knows which page their next message will reference.
 *
 * Polling (not a push channel): the extension has no "active tab changed"
 * push to web pages, and the pull is cheap (one executeScript round-trip).
 * 2s interval keeps the chip fresh without burning the bridge; the poll
 * stops while the document is hidden (panel is not being looked at).
 */
export function ActiveTabIndicator({
  onSummarize,
  summarizing = false,
  inline = false,
}: {
  /**
   * Fires when the user asks for a summary of the followed page. Receives the
   * page info this component already polled, so the caller does not have to
   * fetch it a second time.
   */
  onSummarize?: (page: { title: string | null; selectedText: string | null }) => void
  /** Disables the summarize affordance while a summary is in flight. */
  summarizing?: boolean
  /**
   * Drop the wrapper's own bottom margin and tail. Used when the chip sits in
   * a shared flex row (ComposerContextBar) instead of on its own line.
   */
  inline?: boolean
} = {}) {
  const t = useT()
  // Shared with the 豆瓣 prompt starters so the chip and the starters can never
  // disagree about which page the panel is following.
  const info = useFollowedTab()
  // Gate on module-load state: side-panel mode is static for the page's
  // lifetime (captured once from the launch URL / extension recovery).
  const [enabled] = useState(() => isSidePanelMode())

  // Strict-hide gate — evaluated after all hooks (Rules of Hooks).
  if (!enabled) return null

  const display = info?.title ?? info?.url ?? null

  // S4 speech-bubble style (user pick 2026-10-09), muted palette + compact
  // sizing (user feedback: the dark teal competed with the input for focus,
  // and the bubble took too much vertical space): soft neutral bubble,
  // teal accent dot only, tight padding, tail overlapping the margin so the
  // whole indicator adds ~20px instead of ~40px.
  // min-w-0 is load-bearing: as a flex child this wrapper defaults to
  // min-width:auto, so a long page title would refuse to shrink and push the
  // action cluster out of the row. It lets the truncate inside do its job.
  return (
    <div className="flex min-w-0 items-start" style={inline ? undefined : { marginBottom: 5 }}>
      <span
        className="relative inline-flex min-w-0 max-w-full items-center gap-1.5"
        style={{
          background: '#f0fdfa',
          color: '#134e4a',
          border: '1px solid rgba(13, 148, 136, 0.22)',
          borderRadius: '10px 10px 10px 3px',
          padding: '2px 9px',
          fontSize: 11,
          lineHeight: 1.35,
        }}
        title={display ?? undefined}
      >
        {display === null ? (
          <Loader2
            className="shrink-0 animate-spin"
            style={{ width: 9, height: 9, color: '#14b8a6' }}
            aria-hidden="true"
          />
        ) : (
          <span
            aria-hidden="true"
            className="shrink-0 rounded-full"
            style={{
              width: 5,
              height: 5,
              background: '#14b8a6',
              animation: 'cwTabPulse 2s infinite',
            }}
          />
        )}
        <span className="min-w-0 truncate">{display ?? '…'}</span>
        {/* Summarize action — the design adds exactly one affordance to this
            chip. It stays inside the bubble so the page title and the action
            on that page read as one unit. */}
        {onSummarize && display !== null && (
          <TooltipProvider delayDuration={300}>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() =>
                    onSummarize({
                      title: info?.title ?? null,
                      selectedText: info?.selectedText ?? null,
                    })
                  }
                  disabled={summarizing}
                  aria-label={t('conversation.contextBar.summarizePage')}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flex: '0 0 auto',
                    width: 18,
                    height: 18,
                    marginLeft: 3,
                    padding: 0,
                    border: 0,
                    borderRadius: 5,
                    background: 'transparent',
                    color: '#0f766e',
                    cursor: summarizing ? 'default' : 'pointer',
                    opacity: summarizing ? 0.6 : 1,
                  }}
                  onMouseEnter={(event) => {
                    if (!summarizing) event.currentTarget.style.background = '#ccfbf1'
                  }}
                  onMouseLeave={(event) => {
                    event.currentTarget.style.background = 'transparent'
                  }}
                >
                  <BookOpen
                    style={{ width: 12, height: 12 }}
                    className={summarizing ? 'animate-pulse' : undefined}
                    aria-hidden="true"
                  />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={6}>
                {t('conversation.contextBar.summarizePage')}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        )}
        {/* Tail: rotated square matching the bubble fill + border, tucked
            into the bottom-left edge. Only meaningful when the chip sits on
            its own line above the composer; in a shared row it would point at
            nothing, so it is dropped. */}
        {!inline && (
          <span
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: 8,
              bottom: -3.5,
              width: 6,
              height: 6,
              background: '#f0fdfa',
              borderRight: '1px solid rgba(13, 148, 136, 0.22)',
              borderBottom: '1px solid rgba(13, 148, 136, 0.22)',
              transform: 'rotate(45deg)',
              borderRadius: 1,
            }}
          />
        )}
        {/* Keyframes injected once via a style tag — scoped enough for a
            single-instance component and avoids touching global CSS. */}
        <style>
          {
            '@keyframes cwTabPulse { 0% { box-shadow: 0 0 0 0 rgba(20, 184, 166, 0.35); } 70% { box-shadow: 0 0 0 5px rgba(20, 184, 166, 0); } 100% { box-shadow: 0 0 0 0 rgba(20, 184, 166, 0); } }'
          }
        </style>
      </span>
    </div>
  )
}
