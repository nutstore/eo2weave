/**
 * MarkdownTable — markdown table wrapper with a fullscreen "expand" overlay.
 *
 * Wide tables (many columns) are squeezed inside the `max-w-prose` message
 * column, so the reader only ever sees a handful of columns at a time. Hovering
 * the table reveals an expand button that re-renders the SAME table node inside
 * the shared Lightbox overlay at (almost) full viewport width.
 *
 * The overlay reuses the `children` ReactNode produced by react-markdown, so
 * links / inline code / images inside cells keep working exactly as they do
 * inline — no DOM snapshot, no second markdown parse.
 *
 * Compact + sticky styling is applied with Tailwind arbitrary variants on the
 * overlay wrapper, which keeps the `th`/`td` renderers in MarkdownContent
 * module-stable (they live in a module-level `components` object whose identity
 * must not change between renders — see the memoization note there).
 */

import { useCallback, useState } from 'react'
import { Maximize2 } from 'lucide-react'
import { Lightbox } from './Lightbox'
import { useT } from '@/i18n'

/**
 * Styling for the fullscreen copy of the table.
 *
 * - `w-max`: let the table take its natural width and scroll horizontally
 *   instead of squeezing every column down. Chinese text has a ~1-character
 *   min-content width, so a `w-full` table silently collapses a 20-column
 *   table into vertical strips rather than overflowing.
 * - `max-w-[320px]` on the cells: `w-max` alone lets a cell with a long
 *   value stretch the table to thousands of pixels with no wrapping at all.
 *   Capping each cell keeps long values readable and lets the table stay
 *   scrollable instead of becoming one endless line.
 * - `text-xs` + `px-2 py-1`: compact density buys noticeably more columns per
 *   screen, which is the whole point of expanding a wide table.
 * - first column `sticky left-0`: keeps the row identity visible while the
 *   reader scrolls across the remaining columns. The opaque background is
 *   required so the scrolling cells do not bleed through underneath.
 * - the box-shadow draws a soft edge on the pinned column. A real `border`
 *   would not travel with a sticky cell under `border-collapse: collapse`.
 */
const FULLSCREEN_TABLE_CLASSES = [
  '[&_table]:w-max',
  '[&_table]:border-collapse',
  '[&_table]:text-xs',
  '[&_th]:max-w-[320px] [&_th]:px-2 [&_th]:py-1 [&_th]:text-xs',
  '[&_td]:max-w-[320px] [&_td]:px-2 [&_td]:py-1 [&_td]:text-xs',
  '[&_th:first-child]:sticky [&_th:first-child]:left-0 [&_th:first-child]:z-20',
  '[&_td:first-child]:sticky [&_td:first-child]:left-0 [&_td:first-child]:z-10',
  '[&_td:first-child]:bg-white dark:[&_td:first-child]:bg-neutral-900',
  '[&_th:first-child]:shadow-[2px_0_4px_-2px_rgba(0,0,0,0.12)]',
  '[&_td:first-child]:shadow-[2px_0_4px_-2px_rgba(0,0,0,0.12)]',
].join(' ')

interface MarkdownTableProps {
  children: React.ReactNode
}

export function MarkdownTable({ children }: MarkdownTableProps) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)

  const handleOpen = useCallback(() => setExpanded(true), [])
  const handleClose = useCallback(() => setExpanded(false), [])

  const expandLabel = t('agent.table.expand')

  return (
    <div className="group relative my-2">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">{children}</table>
      </div>
      {/*
        Hover-revealed affordance. `pointer-events-none` while hidden keeps the
        button from swallowing text selection / clicks on the header cells;
        it is re-enabled on hover and on keyboard focus. Touch devices have no
        hover, so the button stays visible there via the (hover: none) query.
      */}
      <button
        type="button"
        onClick={handleOpen}
        aria-label={expandLabel}
        title={expandLabel}
        className="pointer-events-none absolute right-1 top-1 z-10 flex h-6 w-6 items-center justify-center rounded border border-neutral-200 bg-white/90 text-neutral-500 opacity-0 shadow-sm backdrop-blur-sm transition-opacity hover:bg-neutral-100 hover:text-neutral-700 focus-visible:pointer-events-auto focus-visible:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 dark:border-neutral-700 dark:bg-neutral-800/90 dark:text-neutral-400 dark:hover:bg-neutral-700 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100"
      >
        <Maximize2 className="h-3.5 w-3.5" />
      </button>
      {expanded && (
        <Lightbox
          onClose={handleClose}
          contentClassName="max-h-[92vh] max-w-[96vw] overflow-auto rounded-md bg-white shadow-2xl dark:bg-neutral-900"
        >
          <div className={FULLSCREEN_TABLE_CLASSES}>
            <table className="border-collapse">{children}</table>
          </div>
        </Lightbox>
      )}
    </div>
  )
}
