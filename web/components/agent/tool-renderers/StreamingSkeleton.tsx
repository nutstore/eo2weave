/**
 * Shared streaming-placeholder skeleton for tool renderers.
 *
 * Replaces the per-renderer private `StreamingPlaceholder` copies that all
 * render the same "pulse lines" shape. The three genuinely distinct variants
 * (FileEdit's diff-colored lines, Search's query layout, ExternalTool's card
 * list) keep their local components.
 */

interface StreamingSkeletonProps {
  /** Bar widths in percent. Defaults to the most common [50, 70, 40, 60]. */
  widths?: number[]
  /** Vertical gap between rows. */
  gap?: 'space-y-1' | 'space-y-1.5'
  /** Prefix each row with a small icon square (list-style renderers). */
  icons?: boolean
  /** Icon square size classes when `icons` is set. */
  iconSize?: string
  /** Render a static header bar above the lines (file-content renderers). */
  header?: boolean
}

export function StreamingSkeleton({
  widths = [50, 70, 40, 60],
  gap = 'space-y-1',
  icons = false,
  iconSize = 'h-3 w-3',
  header = false,
}: StreamingSkeletonProps) {
  const pulse = ' animate-pulse'
  return (
    <div className={`px-3 py-2 ${gap}`}>
      {header && (
        <div className={`mb-2 h-3 w-24 rounded bg-neutral-200 dark:bg-neutral-700${pulse}`} />
      )}
      {widths.map((w, i) => (
        <div key={i} className={icons ? 'flex items-center gap-2' : undefined}>
          {icons && (
            <div className={`${iconSize} rounded bg-neutral-200 dark:bg-neutral-700${pulse}`} />
          )}
          <div
            className={`h-3 rounded bg-neutral-100 dark:bg-neutral-800${pulse}`}
            style={{ width: w + '%' }}
          />
        </div>
      ))}
    </div>
  )
}
