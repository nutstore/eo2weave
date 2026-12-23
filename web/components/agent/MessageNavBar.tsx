/**
 * MessageNavBar — slim progress rail with hover-expand dot navigation.
 *
 * Default state: a thin vertical progress line hugging the right edge
 * of the message content column (max-w-3xl centered).
 *
 * On hover: the rail expands to reveal clickable dots for each user
 * message, with tooltip previews. Clicking a dot scrolls to that message.
 *
 * When there are many messages (> MAX_VISIBLE_DOTS), dots are sampled
 * so they fit within the rail without overflowing. The active dot and
 * its neighbors are always shown.
 */

import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { useT } from '@/i18n'
import type { ConversationMessagesHandle } from './ConversationMessages'

interface UserNavItem {
  turnIndex: number
  preview: string
  number: number
}

interface MessageNavBarProps {
  messagesHandle: React.RefObject<ConversationMessagesHandle | null>
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
  messageCount: number
}

/** Maximum number of dots rendered in the rail to prevent overflow. */
const MAX_VISIBLE_DOTS = 30

export const MessageNavBar = memo(function MessageNavBar({
  messagesHandle,
  scrollContainerRef,
  messageCount,
}: MessageNavBarProps) {
  const t = useT()
  const [activeIndex, setActiveIndex] = useState(-1)
  const [userItems, setUserItems] = useState<UserNavItem[]>([])

  // ── Read nav items from handle (after commit, so ref is set) ──
  useEffect(() => {
    const readItems = () => {
      const handle = messagesHandle.current
      if (handle) {
        setUserItems(handle.getUserNavItems())
        return true
      }
      return false
    }
    if (!readItems()) {
      const id = requestAnimationFrame(readItems)
      return () => cancelAnimationFrame(id)
    }
  }, [messagesHandle, messageCount])

  // ── Track active dot on scroll ──
  useEffect(() => {
    const el = scrollContainerRef.current
    if (!el || userItems.length <= 1) return

    const onScroll = () => {
      const scrollTop = el.scrollTop
      const triggerLine = scrollTop + el.clientHeight * 0.33
      let newActive = -1
      for (let i = 0; i < userItems.length; i++) {
        const node = el.querySelector(`[data-turn-index="${userItems[i].turnIndex}"]`)
        if (node) {
          const top = node.getBoundingClientRect().top - el.getBoundingClientRect().top + scrollTop
          if (top <= triggerLine) newActive = i
        }
      }
      setActiveIndex(newActive)
    }

    el.addEventListener('scroll', onScroll, { passive: true })
    onScroll()
    return () => el.removeEventListener('scroll', onScroll)
  }, [userItems, scrollContainerRef])

  const handleClick = useCallback(
    (turnIndex: number) => {
      messagesHandle.current?.scrollToTurnIndex(turnIndex, 'start')
    },
    [messagesHandle]
  )

  // ── Sample dots when there are too many ──
  // Always include: first, last, active, and evenly spaced items.
  const displayItems = useMemo(() => {
    if (userItems.length <= MAX_VISIBLE_DOTS) return userItems

    const result: UserNavItem[] = []
    const included = new Set<number>()

    // Always include first and last
    const add = (idx: number) => {
      if (idx >= 0 && idx < userItems.length && !included.has(idx)) {
        included.add(idx)
        result.push(userItems[idx])
      }
    }

    add(0)
    add(userItems.length - 1)
    if (activeIndex >= 0) {
      add(activeIndex)
      // Also include neighbors of active dot for context
      add(activeIndex - 1)
      add(activeIndex + 1)
    }

    // Fill remaining slots with evenly spaced items
    const remaining = MAX_VISIBLE_DOTS - result.length
    if (remaining > 0) {
      const step = (userItems.length - 1) / (remaining + 1)
      for (let i = 1; i <= remaining; i++) {
        add(Math.round(step * i))
      }
    }

    // Sort by original order
    result.sort((a, b) => {
      const ia = userItems.indexOf(a)
      const ib = userItems.indexOf(b)
      return ia - ib
    })

    return result
  }, [userItems, activeIndex])

  if (userItems.length <= 1) return null

  const fillRatio =
    activeIndex >= 0 && userItems.length > 1 ? activeIndex / (userItems.length - 1) : 0
  const isDense = userItems.length > MAX_VISIBLE_DOTS

  // Map displayItem back to its original index in userItems for active check
  const getOriginalIndex = (item: UserNavItem) => userItems.indexOf(item)

  return (
    // Outer wrapper matches the message content column layout (max-w-3xl mx-auto)
    // so the rail aligns with the right edge of the message column.
    <div className="pointer-events-none absolute inset-x-0 bottom-0 top-0 z-10 hidden sm:block">
      <div className="mx-auto h-full max-w-3xl px-4">
        <div className="relative h-full">
          {/* Rail container — positioned just outside the content right edge */}
          <nav
            className="msg-nav-rail pointer-events-auto absolute -right-10 bottom-8 top-8 flex w-8 flex-col items-center overflow-visible"
            role="navigation"
            aria-label={t('conversation.nav.label', { defaultValue: 'Message navigation' })}
          >
            {/* Track + fill line (always visible) */}
            <div className="relative flex w-full flex-1">
              {/* Background line */}
              <div
                className="msg-nav-line absolute left-1/2 -translate-x-1/2 bg-gray-200"
                style={{ top: 0, bottom: 0 }}
              />
              {/* Fill line */}
              <div
                className="msg-nav-line absolute left-1/2 -translate-x-1/2 bg-primary-500 dark:bg-primary-600"
                style={{
                  top: 0,
                  height: fillRatio > 0 ? `${fillRatio * 100}%` : 0,
                  transition: 'height 0.35s cubic-bezier(0.4,0,0.2,1)',
                }}
              />
            </div>

            {/* Dots — hidden by default, shown on hover */}
            <div className="msg-nav-dots absolute inset-0 flex flex-col items-center justify-between opacity-0 transition-opacity duration-200">
              {displayItems.map((item) => {
                const i = getOriginalIndex(item)
                const isActive = i === activeIndex
                return (
                  <div
                    key={item.turnIndex}
                    className="group/dot relative z-[2] cursor-pointer"
                    style={{ padding: isDense ? '1px 0' : '2px 0' }}
                    role="button"
                    tabIndex={0}
                    aria-label={`#${item.number} ${item.preview}`}
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => handleClick(item.turnIndex)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        handleClick(item.turnIndex)
                      }
                    }}
                  >
                    <div
                      className={[
                        'rounded-full border-0 ring-2 ring-background transition-all duration-200',
                        isActive
                          ? 'bg-primary-500 dark:bg-primary-500'
                          : 'bg-primary-100/60 hover:bg-primary-500 dark:bg-primary-700/60 dark:hover:bg-primary-500',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      style={{ width: isActive ? 7 : 6, height: isActive ? 7 : 6 }}
                    />
                    {/* Tooltip — appears to the left */}
                    <div className="pointer-events-none absolute right-[calc(100%+8px)] top-1/2 z-50 -translate-y-1/2 whitespace-nowrap rounded border border-neutral-200 bg-white px-2 py-1 text-xs text-neutral-400 text-neutral-600 opacity-0 shadow-sm transition-opacity group-hover/dot:opacity-100 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-400">
                      <span className="text-neutral-400 text-neutral-500 dark:text-neutral-500">
                        #{item.number}
                      </span>{' '}
                      {item.preview}
                    </div>
                  </div>
                )
              })}
            </div>
          </nav>
        </div>
      </div>
    </div>
  )
})
