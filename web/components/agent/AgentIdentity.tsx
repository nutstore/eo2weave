/**
 * AgentIdentity — the stacked header of an assistant turn.
 *
 * The design moved the avatar out of a left column: the brand mark and the
 * agent name sit on their own row, and the answer below spans the full width
 * of the transcript instead of being squeezed into the remaining 90%.
 *
 * The name is region-fixed (`AGENT_DISPLAY_NAME`), not locale-driven: the
 * domestic and international sites are separate builds and each ships one
 * name regardless of the UI language.
 */
import { BrandName } from '@/components/BrandName'
import { AGENT_DISPLAY_NAME } from '@/lib/deploy-region'

export function AgentIdentity({ className = '' }: { className?: string }) {
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-white ring-1 ring-neutral-200 dark:bg-neutral-800 dark:ring-neutral-700">
        {/* eslint-disable-next-line @next/next/no-img-element -- static brand
            mark, 16px, no layout shift worth optimizing for */}
        <img src="/favicon.svg" alt="" aria-hidden="true" className="h-4 w-4" />
      </span>
      <span className="text-[13px] text-secondary dark:text-neutral-200">
        <BrandName name={AGENT_DISPLAY_NAME} />
      </span>
    </div>
  )
}
