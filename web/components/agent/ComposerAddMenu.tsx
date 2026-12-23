/**
 * ComposerAddMenu — the composer's single "+" entry point.
 *
 * Replaces the row of five flat toolbar icons (attach · @ · # · /) with one
 * disclosure that lists the same actions with labels. Rationale: the flat row
 * made the composer look like a control panel, and four unlabeled glyphs in a
 * row are hard to tell apart at a glance. One "+" reads as "more stuff lives
 * here", and the popover can explain each action in words.
 *
 * The actions are injected by the caller rather than hardcoded, because
 * AgentRichInput owns the editor refs: `attach` opens the hidden file input,
 * while @ / # / / must go through `insertTrigger` so the same tiptap
 * suggestion popup opens as when the user types the character.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '@/components/icons/hgi'
import { useT } from '@/i18n'

export interface ComposerAddMenuProps {
  /** Opens the hidden file input owned by the composer. */
  onAttach: () => void
  /** Inserts '@' at the caret so the agent suggestion opens. */
  onMentionAgent: () => void
  /**
   * Inserts '#' at the caret so the file suggestion opens. Omitted when the
   * composer has no file search wired up — the item is then hidden rather
   * than shown as a dead entry.
   */
  onMentionFile?: () => void
  /** Inserts '/' at the caret so the slash-command suggestion opens. */
  onSlashCommand: () => void
  /**
   * Captures the current page as an image attachment. Omitted when the active
   * model cannot accept images or the page-action bridge is unavailable — the
   * item is then hidden rather than shown as a dead entry.
   */
  onCapturePage?: () => void
  disabled?: boolean
}

export function ComposerAddMenu({
  onAttach,
  onMentionAgent,
  onMentionFile,
  onSlashCommand,
  onCapturePage,
  disabled = false,
}: ComposerAddMenuProps) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [menuPosition, setMenuPosition] = useState<{ top: number; left: number } | null>(null)

  const close = useCallback(() => setOpen(false), [])

  // Close on outside click, including the portal-rendered menu.
  useEffect(() => {
    if (!open) return
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node
      if (!containerRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        close()
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [open, close])

  // Close on Escape — the menu is not a focus trap, so Escape is the only
  // keyboard exit besides selecting an item.
  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        close()
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [open, close])

  /**
   * Move focus into the menu when it opens.
   *
   * The menu is portal-rendered at the end of `document.body`, so it is the
   * LAST thing in tab order. Without this, a keyboard user who presses Enter on
   * the trigger has to Tab through every remaining control on the page to reach
   * the first item. Moving focus to the first item makes the menu behave like
   * the `role="menu"` it claims to be.
   */
  useEffect(() => {
    if (!open) return
    const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')
    first?.focus()
  }, [open])

  /**
   * Arrow-key navigation inside the menu, plus Tab-to-close.
   *
   * Tab would otherwise walk out of the portal and into whatever follows
   * `document.body`'s end — visually nowhere. Closing on Tab and returning
   * focus to the trigger keeps the keyboard path coherent.
   */
  const handleMenuKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const items = Array.from(
        menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []
      )
      if (items.length === 0) return
      const current = items.indexOf(document.activeElement as HTMLButtonElement)

      if (event.key === 'ArrowDown') {
        event.preventDefault()
        items[(current + 1) % items.length]?.focus()
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        items[(current - 1 + items.length) % items.length]?.focus()
        return
      }
      if (event.key === 'Home') {
        event.preventDefault()
        items[0]?.focus()
        return
      }
      if (event.key === 'End') {
        event.preventDefault()
        items[items.length - 1]?.focus()
        return
      }
      if (event.key === 'Tab') {
        // Let the browser move focus, but close the menu so the portal does not
        // leave focus stranded at the end of the document.
        close()
      }
    },
    [close]
  )

  // Keep the fixed-position portal aligned with its trigger while the page
  // moves (the composer is inside a scroll container).
  useLayoutEffect(() => {
    if (!open) {
      setMenuPosition(null)
      return
    }
    const updatePosition = () => {
      const trigger = triggerRef.current
      const menu = menuRef.current
      if (!trigger || !menu) return
      const triggerRect = trigger.getBoundingClientRect()
      const menuRect = menu.getBoundingClientRect()
      const margin = 8
      const left = Math.min(
        Math.max(margin, triggerRect.left),
        Math.max(margin, window.innerWidth - menuRect.width - margin)
      )
      // Prefer opening upward (the composer usually sits at the bottom).
      const aboveTop = triggerRect.top - menuRect.height - 8
      const top = aboveTop >= margin ? aboveTop : triggerRect.bottom + 8
      setMenuPosition({ top, left })
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [open])

  const run = (action: () => void) => {
    close()
    action()
  }

  const itemClass =
    'flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs text-neutral-700 transition-colors hover:bg-neutral-100 focus-visible:bg-neutral-100 focus-visible:outline-none dark:text-neutral-200 dark:hover:bg-neutral-800 dark:focus-visible:bg-neutral-800'

  return (
    <div ref={containerRef} className="relative inline-flex">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => !disabled && setOpen((prev) => !prev)}
        disabled={disabled}
        aria-label={t('conversation.input.addMenu.trigger')}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-600 disabled:cursor-not-allowed disabled:opacity-40 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200 max-sm:w-7 ${
          open ? 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-200' : ''
        }`}
      >
        <Icon name="add" className="h-[18px] w-[18px]" />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={t('conversation.input.addMenu.trigger')}
            onKeyDown={handleMenuKeyDown}
            className="fixed z-50 w-56 overflow-hidden rounded-lg border border-neutral-200 bg-white p-1 shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
            style={
              menuPosition
                ? { top: menuPosition.top, left: menuPosition.left }
                : { visibility: 'hidden', top: 0, left: 0 }
            }
          >
            <button
              type="button"
              role="menuitem"
              className={itemClass}
              onClick={() => run(onAttach)}
            >
              <Icon
                name="attach"
                className="h-4 w-4 shrink-0 text-neutral-500 dark:text-neutral-400"
              />
              {t('conversation.input.addMenu.attach')}
            </button>

            {onCapturePage && (
              <button
                type="button"
                role="menuitem"
                className={itemClass}
                onClick={() => run(onCapturePage)}
              >
                <Icon
                  name="scanEye"
                  className="h-4 w-4 shrink-0 text-neutral-500 dark:text-neutral-400"
                />
                {t('conversation.input.addMenu.capturePage')}
              </button>
            )}

            <div className="my-1 h-px bg-neutral-100 dark:bg-neutral-800" />

            <button
              type="button"
              role="menuitem"
              className={itemClass}
              onClick={() => run(onMentionAgent)}
            >
              <Icon name="at" className="h-4 w-4 shrink-0 text-neutral-500 dark:text-neutral-400" />
              {t('conversation.input.addMenu.agent')}
            </button>

            {onMentionFile && (
              <button
                type="button"
                role="menuitem"
                className={itemClass}
                onClick={() => run(onMentionFile)}
              >
                <Icon
                  name="hashtag"
                  className="h-4 w-4 shrink-0 text-neutral-500 dark:text-neutral-400"
                />
                {t('conversation.input.addMenu.file')}
              </button>
            )}

            <button
              type="button"
              role="menuitem"
              className={itemClass}
              onClick={() => run(onSlashCommand)}
            >
              <Icon
                name="command"
                className="h-4 w-4 shrink-0 text-neutral-500 dark:text-neutral-400"
              />
              {t('conversation.input.addMenu.command')}
            </button>
          </div>,
          document.body
        )}
    </div>
  )
}
