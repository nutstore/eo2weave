import { ModelQuickSwitch } from '@/components/layout/ModelQuickSwitch'
import type { ExtendedThinkingLevel } from '@/agent/llm/pi-ai-custom-openai-fetch'

interface ModelThinkingControlsProps {
  enableThinking: boolean
  thinkingLevel: ExtendedThinkingLevel
  setEnableThinking: (enabled: boolean) => void
  setThinkingLevel: (level: ExtendedThinkingLevel) => void
  /** Show the static vision-capability badge inside the model trigger. */
  showVisionBadge?: boolean
}

/** Compact model and thinking controls grouped for the composer toolbar. */
export function ModelThinkingControls({
  enableThinking,
  thinkingLevel,
  setEnableThinking,
  setThinkingLevel,
  showVisionBadge = false,
}: ModelThinkingControlsProps) {
  // No `w-full`/`justify-end` here: this used to own the whole right-hand row,
  // so it pushed itself to the far edge. It now shares that row with the
  // context ring and the pills, and a self-stretching child would shove the
  // ring to the left edge and leave a dead gap in between. The parent row does
  // the aligning. It must still be allowed to SHRINK (no `shrink-0`): on a
  // phone the model name is the only elastic element, and without shrinking it
  // overflows onto the pills instead.
  return (
    <div className="flex min-w-0 items-center">
      <ModelQuickSwitch
        compact
        enableThinking={enableThinking}
        thinkingLevel={thinkingLevel}
        setEnableThinking={setEnableThinking}
        setThinkingLevel={setThinkingLevel}
        showVisionBadge={showVisionBadge}
      />
    </div>
  )
}
