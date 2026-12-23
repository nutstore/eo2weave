'use client'

import { useEffect, useRef, useState } from 'react'
import { Icon } from '@/components/icons/hgi'
import { useT } from '@/i18n'

export interface HelpPopoverProps {
  onOpenDocs: () => void
}

/**
 * Header help button + popover (docs center / GitHub / privacy policy).
 *
 * Replaces the old full-width hero "Docs Hub" button. Closes on outside click
 * and on Escape.
 */
export function HelpPopover({ onOpenDocs }: HelpPopoverProps) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const handleClickOutside = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKey)
    }
  }, [open])

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-label={t('projectHome.help.label')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="grid h-[35px] w-[35px] place-items-center rounded-lg border border-border bg-card text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
      >
        <Icon name="book" className="h-4 w-4" />
      </button>
      {/* The menu drops below the header button, so it needs a z-index above the
          page content (extension banner, hero) to stay clickable. Geometry
          follows the design's `.help-pop`: 145px wide, 5px padding, 10px radius. */}
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-[42px] z-40 w-[145px] rounded-[10px] border border-border bg-card p-[5px] shadow-[0_12px_28px_rgba(20,58,48,0.12)]"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false)
              onOpenDocs()
            }}
            className="block w-full rounded-md px-[10px] py-[9px] text-left text-xs text-secondary transition-colors hover:bg-primary/[0.06] hover:text-primary"
          >
            {t('projectHome.help.docsHub')}
          </button>
          <a
            href="https://github.com/nutstore/eo2weave"
            target="_blank"
            rel="noopener noreferrer"
            role="menuitem"
            className="block w-full rounded-md px-[10px] py-[9px] text-left text-xs text-secondary transition-colors hover:bg-primary/[0.06] hover:text-primary"
          >
            GitHub
          </a>
          <a
            href="/privacy"
            role="menuitem"
            className="block w-full rounded-md px-[10px] py-[9px] text-left text-xs text-secondary transition-colors hover:bg-primary/[0.06] hover:text-primary"
          >
            {t('projectHome.help.privacy')}
          </a>
        </div>
      )}
    </div>
  )
}
