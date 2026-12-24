/**
 * ConfirmDialog - anchored confirmation bubble
 *
 * Replaces `window.confirm()` with a small popover bubble anchored to the
 * control that triggered it (no full-screen overlay, so the surrounding list
 * stays visible). Same design language as the app's dialogs, sized for a
 * one-line confirmation.
 *
 * Controlled: the caller owns the open state, the anchor element and the
 * pending payload, so the dialog never blocks the event loop and can await an
 * async action before closing.
 *
 * @example
 * const [pending, setPending] = useState<{ item: Item; anchor: HTMLElement } | null>(null)
 * <ConfirmDialog
 *   open={!!pending}
 *   anchor={pending?.anchor ?? null}
 *   title={t('...')}
 *   description={t('...', { name: pending?.item.name ?? '' })}
 *   tone="danger"
 *   onOpenChange={(open) => { if (!open) setPending(null) }}
 *   onConfirm={async () => { await remove(pending!.item.id); setPending(null) }}
 * />
 */

import { useCallback, useId, useMemo, useState } from 'react'
import { BrandButton, Popover, PopoverAnchor, PopoverContent } from '@creatorweave/ui'
import { useT } from '@/i18n'

export interface ConfirmDialogProps {
  /** Whether the bubble is open */
  open: boolean
  /** Element the bubble is anchored to (the control that triggered it) */
  anchor: HTMLElement | null
  /** Bubble heading (also the accessible name of the dialog) */
  title: string
  /** Optional one-line body copy explaining the consequence */
  description?: React.ReactNode
  /** Confirm button label. Defaults to `common.confirm` */
  confirmLabel?: string
  /** Prevent confirmation while required preflight checks are running. */
  confirmDisabled?: boolean
  /** Cancel button label. Defaults to `common.cancel` */
  cancelLabel?: string
  /** Visual tone of the confirm button. Defaults to `primary` */
  tone?: 'primary' | 'danger'
  /**
   * Optional extra action rendered before Cancel — an escape hatch for "not
   * now, let me go look first". Closing the bubble is the caller's job.
   */
  extraAction?: { label: string; onClick: () => void }
  /** Preferred side relative to the anchor. Defaults to `bottom` */
  side?: 'top' | 'bottom' | 'left' | 'right'
  /** Called when the bubble requests open/close (Esc, outside click, cancel) */
  onOpenChange: (open: boolean) => void
  /** Runs on confirm; the bubble stays busy until the returned promise settles */
  onConfirm: () => void | Promise<void>
}

export function ConfirmDialog({
  open,
  anchor,
  title,
  description,
  confirmLabel,
  confirmDisabled = false,
  cancelLabel,
  tone = 'primary',
  extraAction,
  side = 'bottom',
  onOpenChange,
  onConfirm,
}: ConfirmDialogProps) {
  const t = useT()
  const titleId = useId()
  const descriptionId = useId()
  const [busy, setBusy] = useState(false)
  // Radix Popper anchors to a virtual element; keep the ref object stable per anchor.
  const anchorRef = useMemo(() => ({ current: anchor }), [anchor])

  // Ignore dismissals while the confirmed action is still running.
  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (busy) return
      onOpenChange(next)
    },
    [busy, onOpenChange]
  )

  const handleConfirm = useCallback(async () => {
    if (busy || confirmDisabled) return
    setBusy(true)
    try {
      await onConfirm()
    } finally {
      setBusy(false)
    }
  }, [busy, confirmDisabled, onConfirm])

  return (
    <Popover open={open && !!anchor} onOpenChange={handleOpenChange} modal={false}>
      <PopoverAnchor virtualRef={anchorRef} />
      <PopoverContent
        side={side}
        align="end"
        sideOffset={8}
        collisionPadding={8}
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        // Only outside pointer presses and Escape dismiss the bubble. Focus
        // changes are ignored: when the bubble opens from a menu item, the
        // closing menu still restores focus asynchronously, which would
        // dismiss the bubble the moment it appears.
        onFocusOutside={(event) => event.preventDefault()}
        // Keep focus where it was: inside a modal dialog the dialog's focus
        // scope would otherwise pull focus back out of this portaled bubble.
        onOpenAutoFocus={(event) => event.preventDefault()}
        className="z-modal w-64 rounded-xl p-3 shadow-[0_8px_24px_rgba(15,23,42,0.14),0_1px_3px_rgba(15,23,42,0.08)]"
      >
        <div id={titleId} className="text-xs font-semibold text-foreground">
          {title}
        </div>
        {description ? (
          <p id={descriptionId} className="mt-1 text-xs leading-relaxed text-secondary">
            {description}
          </p>
        ) : null}
        <div className="mt-3 flex justify-end gap-2">
          {extraAction ? (
            <BrandButton
              variant="ghost"
              className="h-8 px-3 text-xs"
              onClick={extraAction.onClick}
              disabled={busy}
            >
              {extraAction.label}
            </BrandButton>
          ) : null}
          <BrandButton
            variant="ghost"
            className="h-8 px-3 text-xs"
            onClick={() => handleOpenChange(false)}
            disabled={busy}
          >
            {cancelLabel ?? t('common.cancel')}
          </BrandButton>
          <BrandButton
            variant={tone}
            className="h-8 px-3 text-xs"
            onClick={() => void handleConfirm()}
            disabled={busy || confirmDisabled}
          >
            {confirmLabel ?? t('common.confirm')}
          </BrandButton>
        </div>
      </PopoverContent>
    </Popover>
  )
}
