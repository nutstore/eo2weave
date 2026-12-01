/**
 * DiskWritePolicySelect - choose how pending file changes reach the real disk.
 *
 * This is intentionally controlled: persistence lives in the workspace
 * preferences store, so callers own the selected policy and change handler.
 */

import { createPortal } from 'react-dom'
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useT } from '@/i18n'

export type DiskWritePolicy = 'confirm' | 'direct'

export interface DiskWritePolicySelectProps {
  /** The workspace's current disk-write policy. */
  diskWritePolicy: DiskWritePolicy
  /** Called after the user chooses a different policy. */
  onDiskWritePolicyChange: (policy: DiskWritePolicy) => void
  /** Prevent policy changes while the surrounding experience is unavailable. */
  disabled?: boolean
  className?: string
}

const POLICIES: DiskWritePolicy[] = ['confirm', 'direct']

function ChevronIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 5l3 3 3-3" />
    </svg>
  )
}

function CheckIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 6.5l2.5 2.5 4.5-5" />
    </svg>
  )
}

export function DiskWritePolicySelect({
  diskWritePolicy,
  onDiskWritePolicyChange,
  disabled = false,
  className = '',
}: DiskWritePolicySelectProps) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const optionRefs = useRef<Partial<Record<DiskWritePolicy, HTMLButtonElement | null>>>({})
  const pendingFocusPolicyRef = useRef<DiskWritePolicy>(diskWritePolicy)
  const menuId = useId()
  const menuRef = useRef<HTMLDivElement>(null)
  const [menuPosition, setMenuPosition] = useState<{ top: number; left: number } | null>(null)
  const isOpen = open && !disabled

  const labelFor = (policy: DiskWritePolicy) =>
    policy === 'confirm' ? t('agent.diskWritePolicy.confirm') : t('agent.diskWritePolicy.direct')
  const descriptionFor = (policy: DiskWritePolicy) =>
    policy === 'confirm'
      ? t('agent.diskWritePolicy.confirmDescription')
      : t('agent.diskWritePolicy.directDescription')

  useEffect(() => {
    if (disabled) {
      setOpen(false)
    }
  }, [disabled])

  useEffect(() => {
    if (!isOpen) return

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (!containerRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setOpen(false)
      }
    }

    document.addEventListener('mousedown', handlePointerDown)
    optionRefs.current[pendingFocusPolicyRef.current]?.focus()
    return () => document.removeEventListener('mousedown', handlePointerDown)
  }, [isOpen])

  // Keep the fixed-position portal aligned with its trigger while the page moves.
  useLayoutEffect(() => {
    if (!isOpen) {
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
        Math.max(margin, window.innerWidth - menuRect.width - margin),
      )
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
  }, [isOpen])

  const openMenu = (initialFocusPolicy: DiskWritePolicy = diskWritePolicy) => {
    if (disabled) return
    pendingFocusPolicyRef.current = initialFocusPolicy
    setOpen(true)
  }

  const closeAndRestoreFocus = () => {
    setOpen(false)
    triggerRef.current?.focus()
  }

  const handleSelect = (policy: DiskWritePolicy) => {
    onDiskWritePolicyChange(policy)
    closeAndRestoreFocus()
  }

  const handleOptionKeyDown = (event: KeyboardEvent<HTMLButtonElement>, policy: DiskWritePolicy) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeAndRestoreFocus()
      return
    }

    // Let the browser continue its normal tab order, but do not leave an
    // orphaned menu visible after focus has moved outside this control.
    if (event.key === 'Tab') {
      setOpen(false)
      return
    }

    let targetIndex: number | null = null
    const index = POLICIES.indexOf(policy)
    if (event.key === 'ArrowDown') targetIndex = (index + 1) % POLICIES.length
    if (event.key === 'ArrowUp') targetIndex = (index - 1 + POLICIES.length) % POLICIES.length
    if (event.key === 'Home') targetIndex = 0
    if (event.key === 'End') targetIndex = POLICIES.length - 1

    if (targetIndex !== null) {
      event.preventDefault()
      optionRefs.current[POLICIES[targetIndex]]?.focus()
    }
  }

  const currentLabel = labelFor(diskWritePolicy)

  /** "Direct" gets a teal tint (the agent commits on its own); "confirm" stays gray. */
  const triggerClass =
    diskWritePolicy === 'direct'
      ? 'bg-primary-100/60 text-primary-700 dark:bg-primary-100/15 dark:text-primary-300'
      : 'bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400'

  return (
    <div ref={containerRef} className={`relative inline-flex shrink-0 ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-controls={isOpen ? menuId : undefined}
        aria-expanded={isOpen}
        aria-label={t('agent.diskWritePolicy.currentAriaLabel', { policy: currentLabel })}
        onClick={() => {
          if (isOpen) {
            setOpen(false)
          } else {
            openMenu()
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            openMenu(POLICIES[0])
          }
          if (event.key === 'ArrowUp') {
            event.preventDefault()
            openMenu(POLICIES[POLICIES.length - 1])
          }
        }}
        className={`inline-flex h-7 min-h-0 shrink-0 items-center gap-1 rounded-full border-none px-2 text-[11px] font-medium transition-colors sm:h-auto sm:min-h-8 sm:gap-1.5 sm:px-2.5 sm:text-xs ${triggerClass} ${
          disabled
            ? 'cursor-not-allowed opacity-40'
            : 'hover:brightness-95 dark:hover:brightness-110'
        } focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-neutral-900`}
      >
        <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${diskWritePolicy === 'direct' ? 'bg-primary-500' : 'bg-neutral-400'}`} />
        <span>{currentLabel}</span>
        <ChevronIcon className={`h-3 w-3 text-neutral-400 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      {isOpen && typeof document !== 'undefined' && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={t('agent.diskWritePolicy.menuLabel')}
          className="fixed z-50 w-72 max-w-[calc(100vw-1rem)] overflow-hidden rounded-lg border border-neutral-200 bg-white py-1 shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
          style={menuPosition ? { top: menuPosition.top, left: menuPosition.left } : { visibility: 'hidden', top: 0, left: 0 }}
        >
          {/* Visible section label. The two options only make sense once the
              user knows this control governs writes to the REAL DISK (not the
              OPFS pending layer), and that it is a separate switch from YOLO. */}
          <div role="presentation" className="px-3 pb-1.5 pt-1">
            <div className="text-[11px] font-semibold text-neutral-600 dark:text-neutral-300">
              {t('agent.diskWritePolicy.menuLabel')}
            </div>
            <div className="mt-0.5 text-[11px] leading-snug text-neutral-400 dark:text-neutral-500">
              {t('agent.diskWritePolicy.menuHint')}
            </div>
          </div>
          <div role="separator" className="mb-1 h-px bg-neutral-100 dark:bg-neutral-800" />
          {POLICIES.map((policy) => {
            const selected = policy === diskWritePolicy
            return (
              <button
                key={policy}
                ref={(element) => { optionRefs.current[policy] = element }}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                onClick={() => handleSelect(policy)}
                onKeyDown={(event) => handleOptionKeyDown(event, policy)}
                className="flex w-full items-start gap-2.5 px-3 py-2 text-left text-neutral-700 transition-colors hover:bg-neutral-50 dark:text-neutral-200 dark:hover:bg-neutral-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500"
              >
                <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${policy === 'direct' ? 'bg-primary-500' : 'bg-neutral-400'}`} aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-medium">{labelFor(policy)}</span>
                  <span className="mt-0.5 block break-words text-[11px] leading-snug text-neutral-500 dark:text-neutral-400">
                    {descriptionFor(policy)}
                  </span>
                </span>
                {selected && <CheckIcon className="mt-1 h-3.5 w-3.5 shrink-0 text-primary-600 dark:text-primary-400" />}
              </button>
            )
          })}
        </div>,
        document.body,
      )}
    </div>
  )
}
