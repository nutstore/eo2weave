/**
 * AssistantTurnBubble - renders a grouped agent turn (one avatar, multiple steps, summary footer).
 *
 * Rendering model:
 * ┌─────────────────────────────────────────────┐
 * │  [avatar]  │  Step 1: reasoning (streaming)  │
 * │            │  Step 2: content (committed)     │
 * │            │  Step 3: tool_call (streaming)   │
 * │            │  Step 4: compression (committed) │
 * │            │  Step 5: content (streaming)     │
 * │            │  ─── summary footer ───          │
 * └─────────────────────────────────────────────┘
 *
 * A "step" is either:
 * - A **committed message** (persisted, immutable) from `turn.messages`
 * - A **runtime step** (streaming, mutable) from `draftAssistant.steps`
 *
 * During streaming (isProcessing=true on the last turn):
 *   Committed messages + runtime steps are merged into a single timeline
 *   sorted by timestamp. This allows context_summary, tool calls, and
 *   compression cards to appear in chronological order.
 *
 * When not processing:
 *   Only committed messages are rendered (no runtime steps).
 */

import { Fragment, memo, type ReactNode, useContext, useRef, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { projectWorkspacePath, chatPath } from '@/lib/route-paths'
import { formatTokens } from '@/lib/utils'
import {
  ChevronDown,
  ChevronRight,
  Database,
  Split,
  AlertTriangle,
  Download,
  Minus,
  Plus,
} from 'lucide-react'
import { AgentIdentity } from './AgentIdentity'
import type { Turn } from './group-messages'
import type { DraftAssistantStep, Message, ToolCall } from '@/agent/message-types'
import { isInteractiveTool, isShowcaseTool } from '@/agent/tools/tool-capabilities'
import { ReasoningSection } from './ReasoningSection'
import { ToolCallDisplay } from './ToolCallDisplay'
import { MarkdownContent } from './MarkdownContent'
import { useStreamingMarkdown } from './use-streaming-markdown'
import { CopyButton } from './CopyButton'
import { ShareButton } from './ShareButton'
import { ContextSummaryCard } from './ContextSummaryCard'
import { RunChangesCard } from './RunChangesCard'
import { getSyncCommitResult, type SyncCommitResult } from './sync-commit-result'
import { TextSelectionToolbar } from './TextSelectionToolbar'
import { AssetCompactList } from './AssetCard'
import { useT } from '@/i18n'
import { toast } from 'sonner'
import { useConversationStore } from '@/store/conversation.store'
import { useSettingsStore } from '@/store/settings.store'
import { ConversationActionContext } from './ConversationActionContext'
import { downloadImage } from './image-utils'
import { Lightbox } from './Lightbox'

// ─── Types ────────────────────────────────────────────────────────────

interface StreamingState {
  reasoning?: boolean
  content?: boolean
}

interface StreamingContent {
  reasoning?: string
  content?: string
}

/** A single item in the unified timeline */
type TimelineItem =
  | { kind: 'committed'; key: string; message: Message }
  | { kind: 'runtime'; key: string; step: DraftAssistantStep }
  | { kind: 'fallback-content'; key: string; content: StreamingContent; streaming: StreamingState }
  | { kind: 'fallback-toolcall'; key: string; toolCall: ToolCall; streamingArgs?: string }

interface AssistantTurnBubbleProps {
  turn: Extract<Turn, { type: 'assistant' }>
  toolResults: Map<string, string>
  /** Whether to render the bot avatar column for this bubble */
  showAvatar?: boolean
  /** Whether agent is still processing this turn */
  isProcessing?: boolean
  /** Whether agent is waiting (pending - request sent, waiting for response) */
  isWaiting?: boolean
  /** Streaming state flags (only for last turn when processing) */
  streamingState?: StreamingState
  /** Streaming content (only for last turn when processing) */
  streamingContent?: StreamingContent
  /** Current tool call being streamed (only for last turn when tool_calling) */
  currentToolCall?: ToolCall | null
  /** Streaming tool arguments (only for last turn when tool_calling) */
  streamingToolArgs?: string | null
  /** Streaming tool args keyed by tool call id */
  streamingToolArgsByCallId?: Record<string, string>
  /** Runtime tool calls captured during this run (for providers that don't emit tool_calls in assistant messages) */
  runtimeToolCalls?: ToolCall[]
  /** Runtime ordered streaming timeline (reasoning/content/tool calls) */
  runtimeSteps?: DraftAssistantStep[]
  /** Conversation ID — needed for ask_user_question to bridge UI answer back to executor */
  conversationId?: string | null
  /** Open the shared FilePreview drawer with a pre-loaded blob */
  onPreviewAsset?: (name: string, blob: Blob) => void
  /** When set, shows an inline hint that the agent stopped due to max iterations */
  iterationLimitReached?: number | null
}

// ─── Timeline builder ─────────────────────────────────────────────────

/**
 * Build a unified timeline from committed messages and runtime steps.
 *
 * Strategy:
 * 1. When NOT processing: just render committed messages in array order.
 * 2. When processing:
 *    a. Collect "already committed" info for dedup.
 *    b. Filter runtime steps: hide steps that duplicate committed content.
 *    c. Merge committed + visible runtime steps, sorted by timestamp.
 *    d. If no runtime steps visible, add fallback streaming content/tool calls.
 */
function buildTimeline(
  committed: Message[],
  runtimeSteps: DraftAssistantStep[],
  runtimeToolCalls: ToolCall[],
  currentToolCall: ToolCall | null,
  streamingContent: StreamingContent | undefined,
  streamingState: StreamingState | undefined,
  isProcessing: boolean,
  turnTimestamp: number
): TimelineItem[] {
  // ── Non-processing: just committed messages in array order ──
  if (!isProcessing) {
    return committed.map((msg) => ({
      kind: 'committed' as const,
      key: `msg-${msg.id}`,
      message: msg,
    }))
  }

  // ── Processing mode: merge committed + runtime steps ──

  // Collect committed info for dedup
  const committedToolCallIds = new Set(
    committed.flatMap((msg) => msg.toolCalls?.map((tc) => tc.id) || [])
  )
  const latestCommittedTs = committed.reduce(
    (max, msg) => Math.max(max, typeof msg.timestamp === 'number' ? msg.timestamp : 0),
    0
  )

  // Filter runtime steps
  const visibleSteps: DraftAssistantStep[] = []
  const runtimeToolCallIds = new Set<string>()

  for (const step of runtimeSteps) {
    // Streaming steps are always visible — they represent currently active blocks
    if (step.streaming) {
      visibleSteps.push(step)
      if (step.type === 'tool_call') runtimeToolCallIds.add(step.toolCall.id)
      continue
    }

    // Completed steps: hide if their content is already represented in committed messages
    switch (step.type) {
      case 'tool_call':
        // Hide if this tool call ID already appears in a committed message
        if (!committedToolCallIds.has(step.toolCall.id)) {
          visibleSteps.push(step)
          runtimeToolCallIds.add(step.toolCall.id)
        }
        break
      case 'content':
      case 'reasoning': {
        // Keep only latest in-flight completed reasoning/content.
        //
        // Dedup by CONTENT, not just timestamp: when a turn finishes, the
        // assistant message (carrying the same reasoning/content) is committed
        // while the completed runtime step can still be alive. The step's and
        // the message's clocks come from different code paths, so a pure
        // `stepTs >= latestCommittedTs` check lets the step survive when its
        // timestamp drifted past the message — rendering the same thinking
        // block twice. If the step's text is already committed anywhere in this
        // turn, it is by definition already represented — hide it.
        const stepTs = typeof step.timestamp === 'number' ? step.timestamp : 0
        const alreadyCommitted = committed.some(
          (msg) =>
            (step.type === 'reasoning' ? msg.reasoning : msg.content) === step.content &&
            step.content !== ''
        )
        if (stepTs >= latestCommittedTs && !alreadyCommitted) visibleSteps.push(step)
        break
      }
      case 'compression':
        // Hide if stale: completed compression from a previous iteration
        // (its timestamp is older than the latest committed message)
        {
          const stepTs = typeof step.timestamp === 'number' ? step.timestamp : 0
          if (stepTs >= latestCommittedTs) visibleSteps.push(step)
        }
        break
    }
  }

  // ── Build interleaved timeline sorted by timestamp ──
  type SortableItem = {
    timestamp: number
    subIndex: number
    source: 'committed' | 'runtime'
    sourceIndex: number
    item: TimelineItem
  }
  const sortableItems: SortableItem[] = []

  // Committed messages get even sub-indices for stable ordering at same timestamp
  committed.forEach((msg, idx) => {
    sortableItems.push({
      timestamp: typeof msg.timestamp === 'number' ? msg.timestamp : 0,
      subIndex: idx * 2,
      source: 'committed',
      sourceIndex: idx,
      item: { kind: 'committed', key: `msg-${msg.id}`, message: msg },
    })
  })

  // Runtime steps get odd sub-indices
  visibleSteps.forEach((step, idx) => {
    const ts = typeof step.timestamp === 'number' ? step.timestamp : turnTimestamp + idx + 1
    sortableItems.push({
      timestamp: ts,
      subIndex: idx * 2 + 1,
      source: 'runtime',
      sourceIndex: idx,
      item: { kind: 'runtime', key: `step-${step.id}`, step },
    })
  })

  // Committed messages first (array order), then runtime steps (LLM emission order).
  // The visibleSteps filter already guarantees that visible runtime steps are from
  // after the last committed message, so no timestamp-based interleaving is needed.
  sortableItems.sort((a, b) => {
    if (a.source !== b.source) {
      return a.source === 'committed' ? -1 : 1
    }
    return a.sourceIndex - b.sourceIndex
  })

  const items: TimelineItem[] = sortableItems.map((si) => si.item)

  // ── Fallbacks (only when no runtime steps are visible) ──
  const hasVisibleRuntimeSteps = visibleSteps.length > 0

  // Fallback: draft tool calls not yet in steps or committed
  if (!hasVisibleRuntimeSteps) {
    for (const tc of runtimeToolCalls) {
      if (committedToolCallIds.has(tc.id)) continue
      items.push({
        kind: 'fallback-toolcall',
        key: `draft-tc-${tc.id}`,
        toolCall: tc,
      })
    }
  }

  // Fallback: streaming content blobs
  if (
    !hasVisibleRuntimeSteps &&
    streamingContent &&
    (streamingContent.reasoning || streamingContent.content)
  ) {
    items.push({
      kind: 'fallback-content',
      key: 'fallback-streaming',
      content: streamingContent,
      streaming: streamingState ?? {},
    })
  }

  // Fallback: current tool call not yet in steps/draft
  const allToolCallIds = new Set([
    ...committedToolCallIds,
    ...runtimeToolCallIds,
    ...runtimeToolCalls.map((tc) => tc.id),
  ])
  if (currentToolCall && !allToolCallIds.has(currentToolCall.id)) {
    items.push({
      kind: 'fallback-toolcall',
      key: `current-tc-${currentToolCall.id}`,
      toolCall: currentToolCall,
    })
  }

  return items
}

/**
 * Compute tool call IDs to suppress in committed message rendering.
 * A tool call is suppressed when it's actively executing (streaming, no result)
 * and already shown as a runtime step — avoids "double card" for the same call.
 */
function buildSuppressedIds(
  runtimeSteps: DraftAssistantStep[],
  toolResults: Map<string, string>,
  currentToolCall: ToolCall | null
): Set<string> {
  const suppressed = new Set<string>()
  for (const step of runtimeSteps) {
    if (step.type !== 'tool_call') continue
    const hasResult = !!(step.result ?? toolResults.get(step.toolCall.id))
    if (step.streaming && !hasResult) {
      suppressed.add(step.toolCall.id)
    }
  }
  if (currentToolCall && !toolResults.get(currentToolCall.id)) {
    suppressed.add(currentToolCall.id)
  }
  return suppressed
}

// ─── Stable empty set for suppressed IDs (avoids new Set() per render) ──
const EMPTY_STRING_SET: Set<string> = new Set()

// ─── Process log (bounded container) ────────────────────────

/**
 * Every round that produces no user-facing text (tool calls, thinking) belongs
 * to ONE bounded container, and that container exists from the first round — so
 * a round is never rendered inline and then re-parented into a box later.
 */

// ─── Turn segmentation (process log vs narrative) ────────────────────

/**
 * Layout contract for an agent turn: everything that is pure agent process
 * (tool rounds, thinking, compression) folds into ONE bounded disclosure, and
 * every user-facing round renders in the main flow. One classifier decides for
 * both live streaming and the finished turn, so a round never changes region
 * when the run completes — the disclosure simply closes to its header.
 */

/** One render unit: a timeline round plus which of its parts render in the
 *  assigned region. 'process'/'narrative' split a MIXED committed message
 *  (reasoning + tool calls vs text/media/failure) across the two regions. */
interface SplitItem {
  item: TimelineItem
  parts: 'all' | 'process' | 'narrative'
}

function roundToolCalls(round: TimelineItem): ToolCall[] {
  switch (round.kind) {
    case 'committed':
      return round.message.toolCalls ?? []
    case 'runtime':
      return round.step.type === 'tool_call' ? [round.step.toolCall] : []
    case 'fallback-toolcall':
      return [round.toolCall]
    case 'fallback-content':
      return []
  }
}

/**
 * The status a round carries, if any. `aborted` is NOT a failure — it is the
 * user pressing Stop — but it still needs a header marker: when later work
 * follows, `segmentTurnTimeline` folds its "Generation stopped" text into the
 * collapsible body, so collapsing the box would hide it entirely.
 */
function roundStatus(message: Message): 'failed' | 'stopped' | 'empty' | null {
  if (message.kind === 'error') return 'failed'
  if (message.kind === 'aborted') return 'stopped'
  if (message.kind === 'empty') return 'empty'
  if (message.stopReason === 'length') return 'failed'
  return null
}

/**
 * The status a process segment holds, if any. Scoped to the segment on purpose:
 * a turn can hold several boxes (a question card splits them), and only the box
 * that actually contains the status may say so — a turn-wide flag marked
 * healthy boxes as failed too.
 */
function segmentStatus(items: SplitItem[]): 'failed' | 'stopped' | 'empty' | null {
  let found: 'failed' | 'stopped' | 'empty' | null = null
  for (const { item, parts } of items) {
    // Only the process half suppresses its status text (`failureStatus` is null
    // when `showNarrativeParts` is false). A mixed round that has later work
    // puts BOTH halves in this box, and the narrative half DOES render the
    // status — so it must count, or collapsing the box hides the signal.
    if (parts === 'process' || item.kind !== 'committed') continue
    const status = roundStatus(item.message)
    if (status === 'failed') return 'failed'
    if (status && !found) found = status
  }
  return found
}

/**
 * Whether a committed message carries narrative payload — text, failure
 * status, the run-changes card or media. Collapsing must never hide an
 * outcome, so these parts always render in the main flow.
 */
function hasNarrativePayload(message: Message): boolean {
  return Boolean(
    message.content ||
    message.errorMessage ||
    message.runChanges ||
    message.kind === 'error' ||
    message.kind === 'aborted' ||
    message.kind === 'empty' ||
    (message.images && message.images.length > 0) ||
    (message.assets && message.assets.length > 0)
  )
}

/**
 * Region of ONE timeline round: pure process (folds into the log), pure
 * narrative (main flow), or a mix of both. A round is mixed when the model
 * narrates AND acts in the same round (reasoning + text + tool calls in one
 * committed message) — its parts split instead of dragging each other along:
 * the reasoning/tool cards fold while the text stays readable. An interactive
 * round (ask_user_question) is always narrative, wherever it appears. A
 * showcase round (generate_image) is narrative too — its card IS the outcome
 * the user asked for, never a step to bury in the log.
 */
function classifyRound(round: TimelineItem): 'process' | 'narrative' | 'mixed' {
  if (
    roundToolCalls(round).some(
      (tc) => isInteractiveTool(tc.function.name) || isShowcaseTool(tc.function.name)
    )
  )
    return 'narrative'
  switch (round.kind) {
    case 'committed': {
      // A compression summary is bookkeeping about the process (what the
      // earlier context held), not the agent speaking. It reads as part of
      // the process timeline — above the rounds it precedes — not as a
      // narrative beat that breaks the flow open (PM review, 2026-11-30).
      if (round.message.kind === 'context_summary') return 'process'
      const narrative = hasNarrativePayload(round.message)
      // What makes a round ACT is its tool calls; reasoning alone is not work.
      // A wrap-up round (thinking + answer, no tools) stays fully in the flow:
      // ReasoningSection is already a self-collapsing row, and a box holding a
      // single thinking row above the answer reads as an orphan (user
      // feedback, 2026-11-30).
      const acts = (round.message.toolCalls?.length ?? 0) > 0
      if (narrative && acts) return 'mixed'
      return narrative ? 'narrative' : 'process'
    }
    case 'runtime':
      return round.step.type === 'content' ? 'narrative' : 'process'
    case 'fallback-toolcall':
      return 'process'
    case 'fallback-content':
      return 'narrative'
  }
}

/**
 * Split a turn into renderable segments following the human-in-the-loop rule:
 *
 * ONE disclosure accumulates every autonomous process round (including the
 * process halves of mixed rounds — that work is what the following text
 * narrates). Only an interactive (ask_user_question) or showcase
 * (generate_image) round CLOSES the box: its card renders in the flow, and
 * the next autonomous round opens a fresh box instead of rejoining the one
 * above the card. Narration never closes a box. Reading order stays causal:
 * a box always contains rounds that happened BEFORE the texts below it
 * (user model, 2026-11-30).
 *
 * Narration that is FOLLOWED by more work is commentary about that work, not
 * an answer — "let me look at the next file" explains the tool call under it.
 * It folds into the box with the round it introduces, so a finished turn
 * collapses to its final answer instead of a wall of intermediate musings.
 * Only the TRAILING narrative stays in the flow: it is what the user is
 * reading. A turn with no trailing answer keeps its last narration outside —
 * a fully collapsed turn would otherwise show nothing at all.
 *
 * A box's identity is its first round, so keys survive streaming appends and
 * per-segment open state never reattaches to another box.
 */
type TurnSegment =
  | { kind: 'process'; key: string; items: SplitItem[]; continuation?: boolean }
  | { kind: 'narrative'; key: string; item: SplitItem }

function segmentTurnTimeline(timeline: TimelineItem[]): TurnSegment[] {
  const segments: TurnSegment[] = []
  // The CURRENT epoch box; null once a question has closed it.
  let currentBox: Extract<TurnSegment, { kind: 'process' }> | null = null
  // True once an interactive/showcase card has closed an epoch. The next box
  // opened after that point is a CONTINUATION: same turn, resumed after the
  // user answered. It keeps its fold affordance but says "继续处理" instead of
  // "已完成", so two headers in one turn do not read as two finished tasks.
  let nextBoxIsContinuation = false
  const pushProcess = (item: TimelineItem, parts: SplitItem['parts']) => {
    if (!currentBox) {
      currentBox = {
        kind: 'process',
        key: `seg-${item.key}`,
        items: [],
        ...(nextBoxIsContinuation ? { continuation: true } : {}),
      }
      segments.push(currentBox)
      nextBoxIsContinuation = false
    }
    currentBox.items.push({ item, parts })
  }
  // A narrative round is "trailing" when nothing after it does work. Only then
  // is it the answer the user came for; everything earlier is commentary.
  const hasWorkAfter = (index: number): boolean =>
    timeline.slice(index + 1).some((later) => classifyRound(later) !== 'narrative')

  for (const [index, item] of timeline.entries()) {
    switch (classifyRound(item)) {
      case 'process':
        pushProcess(item, 'all')
        break
      case 'narrative': {
        // An interactive round needs its answer in the flow; a showcase round
        // puts its deliverable there. Either closes the epoch: the next
        // autonomous round opens a fresh box BELOW the card instead of pulling
        // it into the box above (reading order stays causal).
        const closesEpoch = roundToolCalls(item).some(
          (tc) => isInteractiveTool(tc.function.name) || isShowcaseTool(tc.function.name)
        )
        // Only a QUESTION resumes the turn — the user answered and the agent
        // picked the work back up. A showcase card (generate_image) is a
        // deliverable, not an interruption: the work after it is ordinary
        // follow-on work and keeps the plain "已完成" header.
        const resumesAfterAnswer = roundToolCalls(item).some((tc) =>
          isInteractiveTool(tc.function.name)
        )
        if (hasWorkAfter(index) && !closesEpoch) {
          // Commentary: fold it in with the work it introduces. Its text half
          // joins the box, so expanding the box still shows the narration in
          // causal order.
          pushProcess(item, 'all')
          break
        }
        segments.push({ kind: 'narrative', key: item.key, item: { item, parts: 'all' } })
        if (closesEpoch) {
          currentBox = null
          nextBoxIsContinuation = resumesAfterAnswer
        }
        break
      }
      case 'mixed':
        // The process half joins the running epoch box; only the text goes to
        // the flow. Mixed rounds never carry an interactive tool (classifyRound
        // routes those to 'narrative'), so they never close the epoch.
        pushProcess(item, 'process')
        if (hasWorkAfter(index)) {
          // Same rule as above: text that introduces more work is commentary.
          pushProcess(item, 'narrative')
        } else {
          segments.push({
            kind: 'narrative',
            key: `${item.key}-narr`,
            item: { item, parts: 'narrative' },
          })
        }
        break
    }
  }
  return segments
}

// ─── Iteration limit stepper ──────────────────────────────────

/** Min/max for the inline stepper — must stay in sync with settings.store `setMaxIterations` clamp */
const ITERATION_LIMIT_MIN = 1
const ITERATION_LIMIT_MAX = 100
/** Step size for the −/+ buttons */
const ITERATION_LIMIT_STEP = 5
/** Finite value restored when toggling back from unlimited (matches Settings page default) */
const ITERATION_LIMIT_DEFAULT = 20

/**
 * Inline `[−] [20] [+]` editor for the max-iterations limit, shown in the
 * iteration-limit hint bar so the user can raise the limit and continue
 * without leaving the conversation. Writes through the same settings store
 * setter the Settings page uses; the next "continue" picks up the new value.
 *
 * Rendered as `∞` when the limit is 0 (unlimited). The editor is only
 * reachable for finite limits in practice (the hint bar hides when the
 * run never stops), but it still handles a mid-session switch gracefully.
 * The `∞` button mirrors the Settings page "unlimited" switch (0 = unlimited)
 * and restores the last finite value when toggled back off.
 */
const IterationLimitStepper = memo(function IterationLimitStepper() {
  const t = useT()
  const maxIterations = useSettingsStore((s) => s.maxIterations)
  const setMaxIterations = useSettingsStore((s) => s.setMaxIterations)
  const [draft, setDraft] = useState<string | null>(null)
  const [lastFinite, setLastFinite] = useState(() =>
    maxIterations === 0 ? ITERATION_LIMIT_DEFAULT : maxIterations
  )

  /** Write through the store; remember the last finite value for the ∞ toggle */
  const applyValue = (value: number) => {
    setMaxIterations(value)
    if (value !== 0) setLastFinite(value)
  }

  const commitDraft = () => {
    if (draft === null) return
    const parsed = Number.parseInt(draft, 10)
    // Garbage/empty input just discards the draft (clamping lives in the store setter)
    if (!Number.isNaN(parsed)) applyValue(parsed)
    setDraft(null)
  }

  const display = maxIterations === 0 ? '∞' : String(maxIterations)

  return (
    <div
      className="flex shrink-0 items-center gap-0.5 rounded-md border border-neutral-200 p-0.5 dark:border-neutral-700"
      data-testid="iteration-limit-stepper"
    >
      <button
        type="button"
        aria-label={t('conversation.iterationLimit.decrease')}
        disabled={maxIterations === 0 || maxIterations <= ITERATION_LIMIT_MIN}
        onClick={() => applyValue(maxIterations - ITERATION_LIMIT_STEP)}
        className="flex h-5 w-5 items-center justify-center rounded text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-600 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-neutral-800 dark:hover:text-neutral-300"
      >
        <Minus className="h-3 w-3" />
      </button>
      {draft !== null ? (
        <input
          type="text"
          inputMode="numeric"
          autoFocus
          value={draft}
          aria-label={t('settings.maxIterations')}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitDraft}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitDraft()
            if (e.key === 'Escape') setDraft(null)
          }}
          className="border-brand-400 h-5 w-8 rounded border bg-white text-center text-xs tabular-nums text-neutral-700 outline-none dark:bg-neutral-900 dark:text-neutral-200"
        />
      ) : (
        <button
          type="button"
          aria-label={t('settings.maxIterations')}
          title={t('settings.maxIterations')}
          onClick={() => setDraft(maxIterations === 0 ? '' : String(maxIterations))}
          className="h-5 w-8 rounded text-center text-xs font-medium tabular-nums text-neutral-500 transition-colors hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
        >
          {display}
        </button>
      )}
      <button
        type="button"
        aria-label={t('conversation.iterationLimit.increase')}
        disabled={maxIterations === 0 || maxIterations >= ITERATION_LIMIT_MAX}
        onClick={() => applyValue(maxIterations + ITERATION_LIMIT_STEP)}
        className="flex h-5 w-5 items-center justify-center rounded text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-600 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-neutral-800 dark:hover:text-neutral-300"
      >
        <Plus className="h-3 w-3" />
      </button>
      <button
        type="button"
        aria-label={t('settings.maxIterationsUnlimited')}
        title={t('settings.maxIterationsUnlimited')}
        aria-pressed={maxIterations === 0}
        onClick={() => applyValue(maxIterations === 0 ? lastFinite : 0)}
        className={`flex h-5 w-5 items-center justify-center rounded text-xs transition-colors ${
          maxIterations === 0
            ? 'text-brand-500'
            : 'text-neutral-400 hover:bg-neutral-100 hover:text-neutral-600 dark:hover:bg-neutral-800 dark:hover:text-neutral-300'
        }`}
      >
        ∞
      </button>
    </div>
  )
})

// ─── Main component ───────────────────────────────────────────────────

export const AssistantTurnBubble = memo(function AssistantTurnBubble({
  turn,
  toolResults,
  showAvatar = true,
  isProcessing,
  isWaiting,
  streamingState,
  streamingContent,
  currentToolCall,
  streamingToolArgs,
  streamingToolArgsByCallId,
  runtimeToolCalls,
  runtimeSteps,
  conversationId,
  onPreviewAsset,
  iterationLimitReached,
}: AssistantTurnBubbleProps) {
  const t = useT()
  const navigate = useRouter()
  const { projectId, chatId } = useParams<{ projectId?: string; chatId?: string }>()
  const conversationActions = useContext(ConversationActionContext)
  const isStreamingReasoning = streamingState?.reasoning ?? false
  const isStreamingContent = streamingState?.content ?? false

  // Lightbox state for image click-to-enlarge
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null)

  // Build unified timeline
  const timeline = buildTimeline(
    turn.messages,
    runtimeSteps || [],
    runtimeToolCalls || [],
    currentToolCall ?? null,
    streamingContent,
    streamingState,
    !!isProcessing,
    turn.timestamp
  )

  // Compute suppressed tool call IDs for committed message rendering
  const suppressedIds = isProcessing
    ? buildSuppressedIds(runtimeSteps || [], toolResults, currentToolCall ?? null)
    : EMPTY_STRING_SET

  // ── The process area ──
  // Rounds that produce no user-facing output (tool calls, thinking) fold into
  // disclosures, and the run of consecutive process rounds forms ONE such
  // disclosure at its real timeline position — narration renders between the
  // boxes, so reading top-to-bottom is the true causal order (the fix for the
  // "process hoisted above the text that explains it" inversion).
  // While streaming the box is open (it IS the progress indicator); once the
  // run ends it closes to its header. Same object, fewer pixels.
  // Whether ANY round in this turn ended without success. Drives the
  // open-by-default state only — the visible marker is scoped per segment (see
  // `segmentStatus`), because a turn can hold several boxes and a turn-wide
  // marker accused the healthy ones.
  const turnIncomplete = turn.messages.some((msg) => roundStatus(msg) !== null)
  const segments = segmentTurnTimeline(timeline)
  const processSegments = segments.filter(
    (seg): seg is Extract<TurnSegment, { kind: 'process' }> => seg.kind === 'process'
  )
  // Completed disk writes remain visible when their raw process calls collapse:
  // one commit card per snapshot, placed under the segment holding that call.
  const legacySnapshots = new Set(
    turn.messages.flatMap((message) => (message.runChanges ? [message.runChanges.snapshotId] : []))
  )
  const commitSnapshotsBySegment = !isProcessing
    ? processSegments
        .map((seg) => {
          const snapshots = new Map<string, SyncCommitResult>()
          for (const { item } of seg.items) {
            if (item.kind !== 'committed') continue
            for (const call of item.message.toolCalls ?? []) {
              const commit = getSyncCommitResult(call.function.name, toolResults.get(call.id))
              if (commit && !legacySnapshots.has(commit.snapshotId))
                snapshots.set(commit.snapshotId, commit)
            }
          }
          return { key: seg.key, snapshots: [...snapshots.values()] }
        })
        .filter((entry) => entry.snapshots.length > 0)
    : []
  // While streaming the box is open (it IS the progress indicator); once the
  // run ends it closes to its header. A turn with an incomplete round opens its
  // boxes by default — that is exactly when the rounds matter. null = user has
  // not overridden it yet.
  // Per-segment open state: the newest (likely still-growing) segment stays
  // open while streaming; closed segments remember the user's override.
  const [closedSegments, setClosedSegments] = useState<Set<string>>(new Set())
  const lastSegmentKey = processSegments[processSegments.length - 1]?.key
  const isSegmentOpen = (key: string): boolean => {
    if (isProcessing) return key === lastSegmentKey ? true : !closedSegments.has(key)
    return turnIncomplete ? !closedSegments.has(key) : closedSegments.has(key)
  }
  const toggleSegment = (key: string) => {
    setClosedSegments((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  // No inner scroll region to keep pinned: the process box lays out in full
  // and the message list owns scrolling (which ConversationMessages already
  // follows while a turn streams, guarded by isUserAtBottomRef).

  // Last message with content for copy button
  const lastMessageWithContent = [...turn.messages].reverse().find((msg) => msg.content)

  // Branch conversation state
  const [isBranching, setIsBranching] = useState(false)
  const handleBranch = async () => {
    if (!conversationId || isBranching) return
    // Use the last message in this turn as the branch point
    const branchPointMessageId = turn.messages[turn.messages.length - 1]?.id
    if (!branchPointMessageId) return
    setIsBranching(true)
    try {
      const branched = await useConversationStore
        .getState()
        .branchConversation(conversationId, branchPointMessageId)
      // Navigate to the new branched conversation so syncFromRoute triggers workspace switching.
      // Standalone chats have no project segment: navigate inside /chats, otherwise the
      // route keeps the old chat id and the chats gate pins its loading spinner on the
      // newly active (branched) conversation forever.
      if (branched) {
        if (chatId) navigate.push(chatPath(branched.id))
        else if (projectId) navigate.push(projectWorkspacePath(projectId, branched.id))
      }
    } catch (error) {
      console.error('[AssistantTurnBubble] Failed to branch conversation:', error)
      toast.error(t('conversation.toast.branchFailed') || 'Failed to branch the conversation')
    } finally {
      setIsBranching(false)
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      {showAvatar && <AgentIdentity />}

      {/* Steps column */}
      <div className="w-full min-w-0 space-y-2">
        {/* Timeline segments — each process disclosure sits at its real
            timeline position; narration flows between the boxes, so
            top-to-bottom reading is the true causal order. */}
        {segments.map((seg) => {
          if (seg.kind === 'narrative') {
            const { item, parts } = seg.item
            return (
              <Fragment key={seg.key}>
                {renderTimelineItem(
                  item,
                  parts,
                  toolResults,
                  suppressedIds,
                  streamingToolArgs ?? null,
                  streamingToolArgsByCallId,
                  conversationId,
                  onPreviewAsset,
                  (src: string) => setLightboxSrc(src),
                  false,
                  // In the answer flow only reasoning goes borderless: a tool
                  // card there is a result the user may want to inspect.
                  false,
                  true
                )}
              </Fragment>
            )
          }
          const commits = commitSnapshotsBySegment.find((entry) => entry.key === seg.key)
          const isLive = !!isProcessing && seg.key === lastSegmentKey
          const failure = segmentStatus(seg.items)
          return (
            <Fragment key={seg.key}>
              <ProcessDisclosure
                elapsed={segmentElapsed(seg)}
                open={isSegmentOpen(seg.key)}
                live={isLive}
                failure={failure}
                continuation={seg.continuation}
                onToggle={() => toggleSegment(seg.key)}
              >
                <ProcessBoxBody
                  items={seg.items}
                  renderItem={(item, parts) =>
                    renderTimelineItem(
                      item,
                      parts,
                      toolResults,
                      suppressedIds,
                      streamingToolArgs ?? null,
                      streamingToolArgsByCallId,
                      conversationId,
                      onPreviewAsset,
                      (src: string) => setLightboxSrc(src),
                      !isProcessing,
                      // Inside the box: plain text rows, not a stack of cards.
                      true,
                      true
                    )
                  }
                />
              </ProcessDisclosure>
              {/* Completed disk writes stay visible under the segment whose
                  calls made them — outside the disclosure, so a collapsed
                  segment never hides an outcome. */}
              {commits &&
                commits.snapshots.map((commit) => (
                  <RunChangesCard
                    key={commit.snapshotId}
                    snapshotId={commit.snapshotId}
                    syncedPaths={commit.syncedPaths}
                    defaultExpanded
                  />
                ))}
            </Fragment>
          )
        })}

        {/* Waiting indicator */}
        {isWaiting && !currentToolCall && !isStreamingReasoning && !isStreamingContent && (
          <div className="inline-block max-w-full text-base text-neutral-800 dark:text-neutral-100">
            <span className="flex items-center gap-1.5">
              <span
                className="h-1.5 w-1.5 animate-pulse rounded-full bg-neutral-400 dark:bg-neutral-500"
                style={{ animationDelay: '0ms' }}
              />
              <span
                className="h-1.5 w-1.5 animate-pulse rounded-full bg-neutral-400 dark:bg-neutral-500"
                style={{ animationDelay: '200ms' }}
              />
              <span
                className="h-1.5 w-1.5 animate-pulse rounded-full bg-neutral-400 dark:bg-neutral-500"
                style={{ animationDelay: '400ms' }}
              />
            </span>
          </div>
        )}

        {/* Iteration limit reached hint (only when not processing) */}
        {!isProcessing && !isWaiting && iterationLimitReached && (
          <div className="flex items-start gap-1.5 rounded-md px-2.5 py-1.5 text-xs leading-relaxed text-neutral-400 dark:text-neutral-500">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="flex-1">
              {t('conversation.iterationLimit.reached', { count: iterationLimitReached })}
              <span className="text-neutral-350 dark:text-neutral-550 ml-1">
                {t('conversation.iterationLimit.hint')}
              </span>
            </span>
            <IterationLimitStepper />
            {conversationActions?.sendMessage && (
              <button
                type="button"
                onClick={() =>
                  conversationActions.sendMessage!('继续', {
                    consumePendingAssets: false,
                    isResume: true,
                  })
                }
                className="shrink-0 rounded px-1.5 py-0.5 text-xs font-medium text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-700 dark:text-neutral-400 dark:hover:bg-neutral-800/30 dark:hover:text-neutral-300"
              >
                {t('conversation.iterationLimit.continue')}
              </button>
            )}
          </div>
        )}

        {/* Summary footer (only when not processing) */}
        {!isProcessing && !isWaiting && (
          <div className="flex items-center gap-2 text-xs text-neutral-400">
            <span
              title={new Date(turn.timestamp).toLocaleString('zh-CN', {
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              })}
            >
              {new Date(turn.timestamp).toLocaleTimeString('zh-CN', {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
            {turn.totalUsage && (
              <span className="inline-flex items-center gap-1.5">
                <span title={t('conversation.usage.input') || 'input (excl. cache)'}>
                  ↑
                  {formatTokens(
                    turn.totalUsage.accumulatedPromptTokens ?? turn.totalUsage.promptTokens
                  )}
                </span>
                <span title={t('conversation.usage.output') || 'output'}>
                  ↓
                  {formatTokens(
                    turn.totalUsage.accumulatedCompletionTokens ?? turn.totalUsage.completionTokens
                  )}
                </span>
                {(() => {
                  const cache =
                    turn.totalUsage.accumulatedCacheTokens ?? turn.totalUsage.cacheReadTokens
                  return cache ? (
                    <span
                      className="inline-flex items-center gap-0.5"
                      title={t('conversation.usage.cache') || 'cache hit'}
                    >
                      <Database className="h-3 w-3 text-neutral-400" />
                      {formatTokens(cache)}
                    </span>
                  ) : null
                })()}
              </span>
            )}
            {lastMessageWithContent?.content && (
              <CopyButton content={lastMessageWithContent.content} />
            )}
            {lastMessageWithContent?.content && (
              <ShareButton
                content={lastMessageWithContent.content}
                messageId={lastMessageWithContent.id}
              />
            )}
            <button
              type="button"
              onClick={handleBranch}
              disabled={isBranching || !conversationId}
              className={`inline-flex items-center rounded p-1 text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-neutral-300 disabled:cursor-not-allowed disabled:opacity-50`}
              title={t('conversation.branch') || 'Branch from here'}
              aria-label={t('conversation.branch') || 'Branch from here'}
            >
              <Split className={`h-3.5 w-3.5 ${isBranching ? 'animate-pulse' : ''}`} />
            </button>
          </div>
        )}
      </div>

      {/* Lightbox overlay for click-to-enlarge images */}
      {lightboxSrc && <Lightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />}
    </div>
  )
})

// ─── Timeline rendering helpers ───────────────────────────────────────

function renderTimelineItem(
  item: TimelineItem,
  /** Which parts of the round render here — mixed committed messages render
   *  their process halves inside the log and their narrative halves in the flow. */
  parts: SplitItem['parts'],
  toolResults: Map<string, string>,
  suppressedIds: Set<string>,
  streamingToolArgs: string | null,
  streamingToolArgsByCallId: Record<string, string> | undefined,
  conversationId: string | null | undefined,
  onPreviewAsset?: (name: string, blob: Blob) => void,
  onImageClick?: (src: string) => void,
  hideCommitCards = false,
  /** Inside the process log: tool rows render as plain text, not cards. */
  bareTools = false,
  /** Reasoning rows render as plain text wherever they appear. */
  bareReasoning = false
): ReactNode {
  switch (item.kind) {
    case 'committed':
      return (
        <AssistantStep
          message={item.message}
          parts={parts}
          toolResults={toolResults}
          showDivider={false}
          suppressExecutingToolCallIds={suppressedIds}
          conversationId={conversationId ?? undefined}
          onPreviewAsset={onPreviewAsset}
          onImageClick={onImageClick}
          hideCommitCards={hideCommitCards}
          bare={bareTools}
          bareReasoning={bareReasoning}
        />
      )

    case 'runtime':
      return renderRuntimeStep(
        item.step,
        toolResults,
        streamingToolArgs,
        streamingToolArgsByCallId,
        conversationId,
        bareTools,
        bareReasoning
      )

    case 'fallback-content':
      return (
        <StreamingContentSection
          reasoning={item.content.reasoning}
          content={item.content.content}
          isStreamingReasoning={item.streaming.reasoning ?? false}
          isStreamingContent={item.streaming.content ?? false}
          lightweight={false}
          showDivider={false}
        />
      )

    case 'fallback-toolcall':
      return (
        <ToolCallDisplay
          toolCall={item.toolCall}
          isExecuting={true}
          bare={bareTools}
          streamingArgs={
            streamingToolArgsByCallId?.[item.toolCall.id] || streamingToolArgs || undefined
          }
          conversationId={conversationId ?? undefined}
        />
      )
  }
}

function renderRuntimeStep(
  step: DraftAssistantStep,
  toolResults: Map<string, string>,
  streamingToolArgs: string | null,
  streamingToolArgsByCallId: Record<string, string> | undefined,
  conversationId: string | null | undefined,
  bareTools = false,
  bareReasoning = false
): ReactNode {
  if (step.type === 'reasoning') {
    if (!step.content) return null
    return (
      <StreamingContentSection
        reasoning={step.content}
        reasoningStartedAt={step.timestamp}
        reasoningDurationMs={step.durationMs}
        isStreamingReasoning={step.streaming}
        isStreamingContent={false}
        lightweight={true}
        showDivider={false}
        bare={bareReasoning}
      />
    )
  }

  if (step.type === 'content') {
    if (!step.content) return null
    return (
      <StreamingContentSection
        content={step.content}
        isStreamingReasoning={false}
        isStreamingContent={step.streaming}
        lightweight={true}
        // Content steps always use the incremental-markdown path: the hook
        // keeps the 60fps plain-text fallback while tokens arrive, promotes
        // to a formatted snapshot during quiet windows, and renders the
        // final markdown once the step completes (no flash back to plain).
        renderMarkdownWhileStreaming={true}
        showDivider={false}
      />
    )
  }

  if (step.type === 'compression') {
    return <CompressionStatusCard text={step.content} streaming={step.streaming} />
  }

  // tool_call
  return (
    <ToolCallDisplay
      toolCall={step.toolCall}
      result={step.result ?? toolResults.get(step.toolCall.id)}
      bare={bareTools}
      isExecuting={step.streaming && !(step.result ?? toolResults.get(step.toolCall.id))}
      streamingArgs={
        step.streaming
          ? step.args ||
            streamingToolArgsByCallId?.[step.toolCall.id] ||
            streamingToolArgs ||
            undefined
          : undefined
      }
      subagentEvents={step.subagentEvents}
      conversationId={conversationId ?? undefined}
    />
  )
}

// ─── Sub-components ───────────────────────────────────────────────────

/**
 * Renders one box's items in timeline order.
 *
 * Consecutive tool calls used to fold into a ToolCallGroup row, which put the
 * individual calls TWO clicks from the collapsed turn (open the box, then open
 * the group). The group was meant to keep a six-call box readable, but it read
 * as a redundant level: the box header already says how the work went, and the
 * group only repeated "N tool calls" before showing the same rows one click
 * later. The rows now sit directly in the box, so one click opens the log.
 */
const ProcessBoxBody = memo(function ProcessBoxBody({
  items,
  renderItem,
}: {
  items: SplitItem[]
  renderItem: (item: TimelineItem, parts: SplitItem['parts']) => ReactNode
}) {
  return (
    <>
      {items.map(({ item, parts }) => (
        // A mixed round contributes TWO entries with the same `item.key` (its
        // process half and its narrative half), so the bare key collided and
        // React warned about duplicate children. The parts discriminator makes
        // it unique without changing the item's identity.
        <Fragment key={`${item.key}:${parts}`}>{renderItem(item, parts)}</Fragment>
      ))}
    </>
  )
})

/**
 * Wall-clock duration of one process segment, from its first to its last
 * timestamped round. Committed messages carry `timestamp`; runtime steps carry
 * their own. Returns undefined when the segment has no usable span (a single
 * round, or a live segment still waiting on its first step) — the header then
 * shows the state alone rather than a misleading "0 秒".
 */
function segmentElapsed(seg: Extract<TurnSegment, { kind: 'process' }>): string | undefined {
  let first: number | undefined
  let last: number | undefined
  for (const { item } of seg.items) {
    const at =
      item.kind === 'committed'
        ? item.message.timestamp
        : item.kind === 'runtime'
          ? item.step.timestamp
          : undefined
    if (typeof at !== 'number' || !Number.isFinite(at)) continue
    if (first === undefined || at < first) first = at
    if (last === undefined || at > last) last = at
  }
  if (first === undefined || last === undefined) return undefined
  const seconds = Math.max(0, Math.round((last - first) / 1000))
  if (seconds < 1) return undefined
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  return `${minutes} 分 ${seconds % 60} 秒`
}

/**
 * One foldable run-process disclosure at its timeline position. While streaming
 * the live segment stays open (it IS the progress indicator) and its toggle is
 * disabled — collapsing it would fight the auto-open and lie about the chevron.
 * Once the run ends it closes to its header. A segment containing a failure
 * opens by default — that is exactly when the rounds matter. Its `open` state
 * is owned by the parent, which tracks per-segment overrides in
 * `closedSegments`.
 *
 * No failure styling on this container: the failure signal is a word in the
 * header below. An amber ring here only repeated it as decoration.
 */
const ProcessDisclosure = memo(function ProcessDisclosure({
  elapsed,
  open,
  live,
  failure,
  continuation = false,
  onToggle,
  children,
}: {
  /** Human-readable duration of this segment's work ("30 秒"). */
  elapsed?: string
  open: boolean
  /** This segment is the one still receiving steps in the live run. */
  live: boolean
  /**
   * The status THIS segment holds, if any — scoped to the segment, not the
   * turn: a turn can hold several boxes and only the one holding the status
   * may say so. Drives the header marker below, NOT container styling.
   */
  failure: 'failed' | 'stopped' | 'empty' | null
  /**
   * This box resumed the turn AFTER a question card. Its work is the same
   * turn's work, not a new finished task, so the header says "继续处理"
   * instead of "已完成". The fold affordance stays: the rows still need an
   * owner when collapsed.
   */
  continuation?: boolean
  onToggle: () => void
  children: ReactNode
}) {
  const t = useT()
  // The header states WHERE the work stands, not what it is called: "已处理"
  // while it runs, "已完成" once it ends, "继续处理" when this box picked the
  // turn back up after the user answered a question. A static label would
  // leave the user guessing whether the turn is still going.
  const title = live
    ? t('conversation.turnProcess.running')
    : continuation
      ? t('conversation.turnProcess.continued')
      : t('conversation.turnProcess.done')
  return (
    <div>
      <button
        type="button"
        onClick={onToggle}
        disabled={live}
        aria-expanded={open}
        className={`flex w-full items-center gap-1.5 px-0 py-1 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 ${
          live
            ? 'cursor-default text-neutral-500 dark:text-neutral-400'
            : 'text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200'
        }`}
      >
        {/* Arrow trails the label, matching the design: the header reads as a
            sentence that happens to be expandable, not as a tree node. */}
        <span>{title}</span>
        {/* The failure marker lives in the HEADER, not on the container.
            segmentTurnTimeline folds a failure-status round into this segment
            whenever later work exists, so its status text renders inside the
            collapsible body and disappears when collapsed — which is the state
            most finished turns are in. The narrative flow does NOT cover for
            it: `failureStatus` is suppressed on process-only parts, so the
            folded round's status is reachable only by opening the box. Keeping
            the signal in the header makes it readable either way. */}
        {failure && !live && (
          <span className="text-amber-600 dark:text-amber-400">
            {failure === 'empty'
              ? t('conversation.error.emptyTurn')
              : failure === 'stopped'
                ? t('conversation.error.aborted')
                : t('conversation.turnProcess.failed')}
          </span>
        )}
        {elapsed && (
          <span className="tabular-nums text-neutral-400 dark:text-neutral-500">{elapsed}</span>
        )}
        {/* While streaming, the container must read as "live progress",
            not as a finished summary the user can only click open. */}
        {live && (
          <span
            className="ml-0.5 h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-primary-500"
            aria-hidden="true"
          />
        )}
        {open ? (
          <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
        )}
      </button>
      {open && (
        /* No max-height: the user clicked to see the whole log, so it lays out
           in full and the message list does the only scrolling. A capped box
           nested a second scroll region inside the first, which is what made a
           long log feel stuck in a narrow side panel. Individual rows keep
           their own caps (reasoning, tool args/results) — one oversized result
           is a different problem from the log being long. */
        <div className="space-y-1 py-1">{children}</div>
      )}
    </div>
  )
})

/**
 * Renders streaming content section within the turn.
 *
 * `renderMarkdownWhileStreaming` opts the content block into incremental
 * markdown rendering during the live stream: the hook keeps the 60fps
 * plain-text path while tokens arrive, then promotes to a formatted
 * markdown snapshot during quiet windows (see use-streaming-markdown).
 */
const StreamingContentSection = memo(function StreamingContentSection({
  reasoning,
  reasoningStartedAt,
  reasoningDurationMs,
  content,
  isStreamingReasoning,
  isStreamingContent,
  lightweight = false,
  showDivider = true,
  renderMarkdownWhileStreaming = false,
  bare = false,
}: {
  reasoning?: string
  reasoningStartedAt?: number
  reasoningDurationMs?: number
  content?: string
  isStreamingReasoning: boolean
  isStreamingContent: boolean
  lightweight?: boolean
  showDivider?: boolean
  /** When true, streamed content renders markdown incrementally (quiet-window promotion). */
  renderMarkdownWhileStreaming?: boolean
  /** Inside the process log: rows render as plain text, not cards. */
  bare?: boolean
}) {
  const streamingMarkdown = useStreamingMarkdown(
    content ?? '',
    isStreamingContent && !!renderMarkdownWhileStreaming
  )
  return (
    <>
      {showDivider && <div className="border-t border-neutral-100 dark:border-neutral-700" />}

      {/* Reasoning */}
      {reasoning && (
        <ReasoningSection
          reasoning={reasoning}
          streaming={isStreamingReasoning}
          startedAt={reasoningStartedAt}
          durationMs={reasoningDurationMs}
          bare={bare}
        />
      )}

      {/* Content */}
      {content && (
        <div className="text-base text-neutral-800 dark:text-neutral-100">
          {(() => {
            // Incremental markdown during live stream: use the hook's
            // decision (plain 60fps vs markdown snapshot). Non-streaming
            // content always renders markdown directly.
            if (renderMarkdownWhileStreaming) {
              return streamingMarkdown.renderMarkdown ? (
                <div className="prose max-w-prose overflow-x-auto break-words">
                  <MarkdownContent
                    content={streamingMarkdown.content}
                    streaming={isStreamingContent}
                  />
                </div>
              ) : (
                <div className="max-w-prose whitespace-pre-wrap break-words">{content}</div>
              )
            }
            return lightweight ? (
              <div className="max-w-prose whitespace-pre-wrap break-words">{content}</div>
            ) : (
              <div className="prose max-w-prose overflow-x-auto break-words">
                <MarkdownContent content={content} streaming={isStreamingContent} />
              </div>
            )
          })()}
          {/* Cursor when actively streaming content */}
          {isStreamingContent && (
            <span className="ml-0.5 inline-block h-4 w-[2px] animate-pulse bg-neutral-400 align-text-bottom" />
          )}
        </div>
      )}
    </>
  )
})

/** Renders one assistant message step inside a turn */
const AssistantStep = memo(
  function AssistantStep({
    message,
    parts,
    toolResults,
    showDivider,
    suppressExecutingToolCallIds,
    conversationId,
    onPreviewAsset,
    onImageClick,
    hideCommitCards,
    bare = false,
    bareReasoning = false,
  }: {
    message: Message
    /** Which halves of the round render here — a mixed message contributes its
     *  reasoning/tool calls to the process log and its text/media to the flow. */
    parts: SplitItem['parts']
    toolResults: Map<string, string>
    showDivider: boolean
    suppressExecutingToolCallIds?: Set<string>
    conversationId?: string
    onPreviewAsset?: (name: string, blob: Blob) => void
    onImageClick?: (src: string) => void
    hideCommitCards?: boolean
    /** Inside the process log: tool rows render as plain text, not cards. */
    bare?: boolean
    /** Reasoning rows render as plain text wherever they appear. */
    bareReasoning?: boolean
  }) {
    const t = useT()
    const conversationActions = useContext(ConversationActionContext)
    const contentRef = useRef<HTMLDivElement>(null)
    // Mixed committed messages render in BOTH regions with different halves:
    // the log gets reasoning + tool calls, the flow gets text/media/failure.
    const showNarrativeParts = parts !== 'process'
    const showProcessParts = parts !== 'narrative'
    const hasReasoning = showProcessParts && !!message.reasoning
    const hasContent = showNarrativeParts && !!message.content
    const hasImages = showNarrativeParts && !!(message.images && message.images.length > 0)
    const hasAssets = showNarrativeParts && !!(message.assets && message.assets.length > 0)
    const visibleToolCalls = showProcessParts
      ? message.toolCalls?.filter((tc) => !suppressExecutingToolCallIds?.has(tc.id)) || []
      : []
    const hasToolCalls = visibleToolCalls.length > 0
    const isContextSummary = message.kind === 'context_summary'
    const isRunChanges = showNarrativeParts && message.kind === 'run_changes'
    const failureStatus = !showNarrativeParts
      ? null
      : message.kind === 'empty'
        ? t('conversation.error.emptyTurn')
        : message.kind === 'error'
          ? t('conversation.error.failed')
          : message.kind === 'aborted'
            ? t('conversation.error.aborted')
            : // A turn with visible text can still be INCOMPLETE (stop reason
              // 'length') — chat must say so, aligning with the export path
              // which already surfaces the same status (issue #165, item 5).
              message.stopReason === 'length'
              ? t('conversation.error.truncated')
              : null
    const failureStatusClass =
      message.kind === 'error'
        ? 'text-sm text-red-700 dark:text-red-300'
        : message.kind === 'aborted'
          ? 'text-sm text-neutral-600 dark:text-neutral-300'
          : 'text-sm text-amber-700 dark:text-amber-300'

    return (
      <>
        {showDivider && <div className="border-t border-neutral-100 dark:border-neutral-700" />}

        {isRunChanges && message.runChanges && (
          <RunChangesCard snapshotId={message.runChanges.snapshotId} />
        )}

        {!isRunChanges &&
          (hasReasoning ||
            hasContent ||
            hasImages ||
            hasToolCalls ||
            hasAssets ||
            failureStatus ||
            message.errorMessage) && (
            <div className="space-y-2">
              {failureStatus && (
                <div role="status" className={failureStatusClass}>
                  {failureStatus}
                </div>
              )}
              {showNarrativeParts && message.errorMessage && (
                <div className="break-words text-xs text-neutral-600 dark:text-neutral-300">
                  {message.errorMessage}
                </div>
              )}
              {hasReasoning && (
                <ReasoningSection
                  reasoning={message.reasoning!}
                  durationMs={message.reasoningDurationMs}
                  bare={bareReasoning}
                />
              )}

              {hasContent && (
                <div
                  data-message-id={message.id}
                  className={
                    isContextSummary
                      ? 'rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-base text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100'
                      : // The answer is the page, not a card on it: a white box with a
                        // ring around it made every reply look like a quoted document
                        // and fought the process rows above it.
                        'text-base text-neutral-800 dark:text-neutral-100'
                  }
                >
                  {isContextSummary && <ContextSummaryCard content={message.content!} />}
                  {!isContextSummary && (
                    <div
                      ref={contentRef}
                      className="prose max-w-prose select-text overflow-x-auto break-words"
                    >
                      <MarkdownContent content={message.content!} />
                      <TextSelectionToolbar
                        containerRef={contentRef}
                        onQuote={conversationActions?.insertQuote}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Generated images — inline display */}
              {hasImages && (
                <div className="space-y-3">
                  {message.images!.map((img, idx) => (
                    <div
                      key={idx}
                      className="group relative overflow-hidden rounded-lg ring-1 ring-neutral-200 dark:ring-neutral-700"
                    >
                      <img
                        src={`data:${img.mimeType};base64,${img.data}`}
                        alt={`Generated image ${idx + 1}`}
                        className="block h-auto max-w-full cursor-zoom-in"
                        onClick={() => onImageClick?.(`data:${img.mimeType};base64,${img.data}`)}
                      />
                      {/* Hover overlay with action buttons */}
                      <div className="absolute inset-0 flex items-end justify-end gap-1.5 bg-gradient-to-t from-black/40 via-transparent to-transparent p-2 opacity-0 transition-opacity group-hover:opacity-100">
                        <button
                          type="button"
                          className="rounded-md bg-white/90 p-1.5 text-neutral-700 shadow-sm backdrop-blur-sm transition-colors hover:bg-white dark:bg-neutral-800/90 dark:text-neutral-200 dark:hover:bg-neutral-700"
                          title={t('conversation.imageGen.downloadImage')}
                          aria-label={t('conversation.imageGen.downloadImage')}
                          onClick={() => downloadImage(img.data, img.mimeType, `image-${idx + 1}`)}
                        >
                          <Download className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {hasToolCalls && (
                <div className={bare ? 'space-y-0' : 'space-y-1'}>
                  {visibleToolCalls.map((tc) => (
                    <ToolCallDisplay
                      key={tc.id}
                      toolCall={tc}
                      result={toolResults.get(tc.id)}
                      hideCommitCard={hideCommitCards}
                      bare={bare}
                      conversationId={conversationId}
                    />
                  ))}
                </div>
              )}

              {message.assets && message.assets.length > 0 && (
                <AssetCompactList assets={message.assets} onPreview={onPreviewAsset} />
              )}
            </div>
          )}
      </>
    )
  },
  (prev, next) => {
    // Fast-path: same references → skip
    if (
      prev.message === next.message &&
      prev.parts === next.parts &&
      prev.toolResults === next.toolResults &&
      prev.showDivider === next.showDivider &&
      prev.suppressExecutingToolCallIds === next.suppressExecutingToolCallIds &&
      prev.conversationId === next.conversationId &&
      prev.hideCommitCards === next.hideCommitCards
    ) {
      return true
    }

    // Message identity is the primary key — if it's the same message object, no re-render needed
    if (prev.message !== next.message) return false

    // A mixed message renders in both regions with different parts — parts can
    // change while the message object stays identical.
    if (prev.parts !== next.parts) return false

    if (prev.hideCommitCards !== next.hideCommitCards) return false
    if (prev.showDivider !== next.showDivider) return false
    if (prev.conversationId !== next.conversationId) return false
    if (prev.onPreviewAsset !== next.onPreviewAsset) return false

    // Only check tool results for the tool calls this message actually uses
    const toolCalls = prev.message.toolCalls
    if (toolCalls && toolCalls.length > 0) {
      for (const tc of toolCalls) {
        if (prev.toolResults.get(tc.id) !== next.toolResults.get(tc.id)) return false
      }
    }

    // Shallow-compare suppressed set by checking each entry
    const prevSup = prev.suppressExecutingToolCallIds
    const nextSup = next.suppressExecutingToolCallIds
    if (prevSup !== nextSup) {
      if (!prevSup || !nextSup) return false
      if (prevSup.size !== nextSup.size) return false
      for (const id of prevSup) {
        if (!nextSup.has(id)) return false
      }
    }

    return true
  }
)

/** Compression status card — shows progress of context compression */
function CompressionStatusCard({ text, streaming }: { text: string; streaming: boolean }) {
  return (
    <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900/50 dark:text-slate-300">
      <span>{text}</span>
      {streaming && (
        <span className="ml-1 inline-block h-3 w-3 animate-spin rounded-full border-2 border-slate-400 border-t-transparent align-text-bottom" />
      )}
    </div>
  )
}
