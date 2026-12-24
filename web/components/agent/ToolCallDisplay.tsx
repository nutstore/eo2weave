import { isCodeRunResult } from '@creatorweave/shared/code-output'
/**
 * ToolCallDisplay - renders tool call details with tool-specific views.
 *
 * Architecture:
 *   1. ask_user_question → QuestionCard (interactive)
 *   2. web_search/web_fetch bridge error → ExtensionErrorCard
 *   3. spawn_subagent/batch_spawn → SubagentRenderer (rich progress)
 *   4. Lookup registry → tool-specific Summary + Detail
 *   5. Fallback → Generic JSON card (original behavior)
 *
 * All tool renderers are imported via the side-effect import below
 * which calls registerRenderer() at module load time.
 */

import { useId, useState, memo, useSyncExternalStore } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { selectSubagentTasks, useSubagentTaskStore } from '@/store/subagent-task.store'
import {
  ChevronDown,
  ChevronRight,
  Wrench,
  CheckCircle2,
  XCircle,
  Loader2,
  Bot,
  Braces,
  CornerDownRight,
} from 'lucide-react'
import { parse as bestEffortParse } from 'best-effort-json-parser'
import type { ToolCall } from '@/agent/message-types'
import { CopyIconButton } from './CopyIconButton'
import { MarkdownContent } from './MarkdownContent'
import { QuestionCard } from './QuestionCard'
import type { RawOption } from './QuestionCard.utils'
import { ExtensionErrorCard } from '@/components/extension'
import { useExtensionStore } from '@/store/extension.store'
import { isMobileDeviceForExtension } from '@/lib/extension-distribution'
import {
  getPendingQuestion,
  removePendingQuestion,
  subscribePendingQuestions,
} from '@/store/pending-question.store'
import { useT } from '@/i18n'
import { getRenderer } from './tool-renderers/registry'
import type { ToolRenderCtx } from './tool-renderers/types'
import { isShowcaseTool } from '@/agent/tools/tool-capabilities'
import { SubagentHistoryRow, SubagentStatusBadge } from './subagent-card-parts'

// Side-effect imports: each file calls registerRenderer() on load
import './tool-renderers/RunCodeRenderer'
import './tool-renderers/ReadImageRenderer'
import './tool-renderers/FileReadRenderer'
import './tool-renderers/FileEditRenderer'
import './tool-renderers/SearchRenderer'
import './tool-renderers/FileWriteRenderer'
import './tool-renderers/ListDirRenderer'
import './tool-renderers/SnapshotDiffRenderer'
import './tool-renderers/SnapshotStatusRenderer'
import './tool-renderers/SnapshotLogShowRenderer'
import './tool-renderers/PythonRenderer'
import './tool-renderers/WebRenderers'
import './tool-renderers/ExternalToolRenderers'
import './tool-renderers/SkillSearchRenderer'
import './tool-renderers/BashRenderer'
import './tool-renderers/ExecRenderer'
import './tool-renderers/ProcessesRenderer'
import './tool-renderers/ImageGenRenderer'
import './tool-renderers/PageScreenshotRenderer'
import './tool-renderers/ReadImageRenderer'
import './tool-renderers/SearchConversationsRenderer'
import './tool-renderers/SyncToDiskRenderer'
import { formatDuration } from '@/lib/utils'

// ─── Subagent types (kept local) ──────────────────────────────

interface SubagentEvent {
  agentId: string
  status: string
  summary: string
  timestamp: number
}

// ─── Props ────────────────────────────────────────────────────

interface ToolCallDisplayProps {
  toolCall: ToolCall
  result?: string
  /** The turn renders this commit card outside its collapsed process log. */
  hideCommitCard?: boolean
  isExecuting?: boolean
  /** Streaming tool arguments (tool_stream mode) — overrides toolCall.function.arguments for display */
  streamingArgs?: string
  /** SubAgent progress events for spawn_subagent / batch_spawn */
  subagentEvents?: SubagentEvent[]
  /** Conversation ID — needed for ask_user_question to bridge UI answer back to executor */
  conversationId?: string
  /** Panel nesting level, so a transcript inside a transcript stops deepening. */
  depth?: number
  /**
   * Render as a plain text row instead of a bordered card.
   *
   * The process log is a list of steps, not a stack of documents: borders on
   * every row turn it into a wall of boxes that fights the narration between
   * them. Used only inside the collapsed process log; every other call site
   * keeps the card.
   */
  bare?: boolean
}

// ─── Subagent helpers (kept from original) ────────────────────

const SUBAGENT_TOOLS = new Set(['spawn_subagent', 'batch_spawn'])

function parseSpawnResult(result: string | undefined): {
  content?: string
  agentId?: string
  status?: string
  usage?: { total_tokens?: number; duration_ms?: number }
} | null {
  if (!result) return null
  try {
    const parsed = JSON.parse(result) as Record<string, unknown>
    const data = (parsed.data ?? parsed) as Record<string, unknown>
    return {
      content: typeof data.content === 'string' ? data.content : undefined,
      agentId: typeof data.agentId === 'string' ? data.agentId : undefined,
      status: typeof data.status === 'string' ? data.status : undefined,
      usage: data.usage as { total_tokens?: number; duration_ms?: number } | undefined,
    }
  } catch {
    return null
  }
}

// ─── Build render context from props ─────────────────────────

function buildCtx(props: ToolCallDisplayProps): ToolRenderCtx {
  const { toolCall, result, isExecuting, streamingArgs } = props
  const rawArgs = streamingArgs ?? toolCall.function.arguments
  // Use best-effort parser so streaming (partial) JSON still yields usable args
  let args: Record<string, unknown> = {}
  try {
    args = JSON.parse(rawArgs)
  } catch {
    try {
      args = bestEffortParse(rawArgs) ?? {}
    } catch {
      /* give up */
    }
  }

  let parsedResult: Record<string, unknown> | null = null
  if (result) {
    try {
      parsedResult = JSON.parse(result) as Record<string, unknown>
    } catch {
      // Non-JSON tool results are valid (e.g. LLM provider validation errors, plain text)
      parsedResult = null
    }
  }

  // Failure detection relies on structured envelope fields only.
  // ① v2 envelope: ok:false means failure. ② Legacy/loose payloads: a TOP-LEVEL
  // `error` key with a non-null value, or `success === false`.
  // Deliberately NOT scanning the raw string for `"error"` — that flagged
  // successful calls whose payload merely embeds arbitrary content (fetched
  // page bodies, Python stdout, run_code inner traces, subagent summaries)
  // containing the literal token, rendering red badges on success.
  const envelopeSaysError =
    parsedResult != null &&
    Object.prototype.hasOwnProperty.call(parsedResult, 'ok') &&
    parsedResult.ok === false
  const hasToolError =
    envelopeSaysError ||
    (parsedResult != null &&
      Object.prototype.hasOwnProperty.call(parsedResult, 'error') &&
      parsedResult.error != null)
  const hasExplicitFailure = parsedResult?.success === false
  const isError =
    toolCall.function.name === 'run_code' && isCodeRunResult(parsedResult?.data)
      ? !parsedResult.data.ok
      : hasToolError || hasExplicitFailure
  const isStreaming = streamingArgs !== undefined && !result

  return {
    toolName: toolCall.function.name,
    toolCallId: toolCall.id,
    conversationId: props.conversationId,
    depth: props.depth ?? 0,
    args,
    rawArgs,
    result: parsedResult,
    rawResult: result,
    isExecuting: !!isExecuting,
    isStreaming,
    isError,
  }
}

// ─── Status icon (shared) ────────────────────────────────────

function StatusIcon({ ctx, executingText }: { ctx: ToolRenderCtx; executingText?: string }) {
  if (ctx.isStreaming) return <Loader2 className="h-4 w-4 animate-spin text-blue-500" />
  if (ctx.isExecuting)
    return <span className="text-xs text-blue-500">{executingText ?? 'executing...'}</span>
  if (ctx.isError) return <XCircle className="h-4 w-4 text-red-500" />
  if (ctx.rawResult) return <CheckCircle2 className="h-4 w-4 text-green-500" />
  return null
}

// ─── Main Component ──────────────────────────────────────────

export const ToolCallDisplay = memo(function ToolCallDisplay(props: ToolCallDisplayProps) {
  const t = useT()
  const { toolCall, result, subagentEvents, conversationId } = props
  const ctx = buildCtx(props)
  const toolName = toolCall.function.name

  const [expanded, setExpanded] = useState(
    // Showcase tools carry the user-visible deliverable (the generated image),
    // so their cards open by default — a collapsed card would hide the outcome
    // entirely. page_screenshot/read_image previews follow the same logic.
    isShowcaseTool(toolName) || toolName === 'page_screenshot' || toolName === 'read_image'
  )

  // ── 1. pending question → interactive QuestionCard ──
  // Keyed on the PENDING QUESTION, not on the tool name. Any tool may ask the
  // user through context.askUserQuestion(); if the card only renders for
  // ask_user_question, every other tool's question is registered and nothing
  // ever answers it — the executor blocks forever. ask_user_question and
  // switch_agent_mode are both callers today.
  //
  // Subscribed, not merely read: the executor registers the question AFTER this
  // row's render flush, and the memoized props do not change while the run
  // waits for an answer — so a plain read stays stale and the card never
  // appears, stalling the run until its timeout declines it. The snapshot is
  // the stored question object itself, whose reference is stable between
  // mutations (undefined included), which is exactly what useSyncExternalStore
  // requires. The store's listener set is shared with the sidebar's waiting
  // state, so there is one notification surface, not two.
  const pendingQuestion = useSyncExternalStore(subscribePendingQuestions, () =>
    conversationId ? getPendingQuestion(conversationId, toolCall.id) : undefined
  )
  // NOT for a failed call: a rejected ask_user_question (bad arguments, e.g.
  // `options` on a yes_no) returns an error envelope, which used to render as a
  // card marked "answered" with no answer — reading as "the agent asked and I
  // answered" for a question that was never asked. Let the generic card show
  // the error instead; that is the actionable information.
  if ((toolName === 'ask_user_question' || pendingQuestion) && !ctx.isError) {
    let resultAnswer: string | undefined
    let resultWarning: string | undefined
    let resultConfirmed: boolean | undefined
    if (result) {
      try {
        const parsed = JSON.parse(result) as Record<string, unknown>
        const data = parsed.data as Record<string, unknown> | undefined
        if (data && typeof data.answer === 'string') resultAnswer = data.answer
        if (data && typeof data.confirmed === 'boolean') resultConfirmed = data.confirmed
        if (typeof parsed.warning === 'string') resultWarning = parsed.warning
      } catch {
        /* ignore */
      }
    }
    const toolCallId = toolCall.id
    const handleAnswer = conversationId
      ? (answer: string) => {
          const q = getPendingQuestion(conversationId, toolCallId)
          if (q) {
            q.resolve({ answer, confirmed: true })
            removePendingQuestion(conversationId, toolCallId)
          }
        }
      : undefined
    const handleSkip = conversationId
      ? () => {
          const q = getPendingQuestion(conversationId, toolCallId)
          if (q) {
            const fallback =
              typeof ctx.args.default_answer === 'string' ? ctx.args.default_answer : 'skipped'
            q.resolve({ answer: fallback, confirmed: false })
            removePendingQuestion(conversationId, toolCallId)
          }
        }
      : undefined

    return (
      <QuestionCard
        question={
          pendingQuestion?.question ??
          (typeof ctx.args.question === 'string' ? ctx.args.question : '')
        }
        type={
          pendingQuestion?.type ??
          (ctx.args.type as 'yes_no' | 'single_choice' | 'multi_choice' | 'free_text') ??
          'yes_no'
        }
        options={
          pendingQuestion?.options
            ? (pendingQuestion.options as RawOption[])
            : Array.isArray(ctx.args.options)
              ? (ctx.args.options as RawOption[])
              : undefined
        }
        defaultAnswer={
          pendingQuestion?.defaultAnswer ??
          (typeof ctx.args.default_answer === 'string' ? ctx.args.default_answer : undefined)
        }
        context={
          pendingQuestion?.context ??
          (ctx.args.context as { affected_files?: string[]; preview?: string } | undefined)
        }
        fileChanges={pendingQuestion?.fileChanges}
        conversationId={conversationId}
        answered={!!result}
        resultAnswer={resultAnswer}
        resultWarning={resultWarning}
        resultConfirmed={resultConfirmed}
        onAnswer={handleAnswer}
        onSkip={handleSkip}
      />
    )
  }

  // ── 2. web bridge error → ExtensionErrorCard ──
  const isWebBridgeTool = toolName === 'web_search' || toolName === 'web_fetch'
  if (
    isWebBridgeTool &&
    ctx.result &&
    !ctx.result.ok &&
    (ctx.result.error as { code?: string })?.code === 'BRIDGE_UNAVAILABLE'
  ) {
    // Mobile devices can't install the extension — no install prompt there.
    if (!isMobileDeviceForExtension()) {
      const openInstallGuide = useExtensionStore.getState().openInstallGuide
      return <ExtensionErrorCard onInstallClick={() => openInstallGuide()} />
    }
  }

  // ── 3. spawn_subagent / batch_spawn → rich subagent view ──
  if (SUBAGENT_TOOLS.has(toolName)) {
    return (
      <SubagentCard
        ctx={ctx}
        toolCallId={toolCall.id}
        expanded={expanded}
        onToggle={() => setExpanded(!expanded)}
        subagentEvents={subagentEvents}
        conversationId={conversationId}
        depth={props.depth ?? 0}
        bare={!!props.bare}
        t={t}
      />
    )
  }

  // ── 4. Registry lookup → tool-specific renderer ──
  const renderer = getRenderer(toolName)
  if (renderer) {
    const inline = renderer.Inline?.(ctx)
    if (inline != null) {
      return <div className={props.bare ? 'min-w-0 text-xs' : 'my-1.5'}>{inline}</div>
    }
    return (
      <>
        <div
          className={
            props.bare
              ? 'min-w-0 text-xs'
              : 'my-1.5 overflow-hidden rounded-lg border border-neutral-200 bg-neutral-50 text-sm transition-colors hover:border-neutral-300 dark:border-neutral-800 dark:bg-neutral-900/50 dark:hover:border-neutral-700'
          }
        >
          <button
            type="button"
            className={
              props.bare
                ? 'flex w-full items-center gap-1.5 py-1 pr-1 text-left text-xs text-neutral-500 transition-colors hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200'
                : 'flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-neutral-100/60 dark:hover:bg-neutral-800/40'
            }
            onClick={() => setExpanded(!expanded)}
          >
            {renderer.icon ?? (
              <Wrench
                className={
                  props.bare ? 'h-3 w-3 shrink-0' : 'h-3.5 w-3.5 shrink-0 text-neutral-500'
                }
              />
            )}
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <renderer.Summary {...ctx} />
            </span>
            <span className="shrink-0">
              <StatusIcon ctx={ctx} executingText={t('toolCallDisplay.executing')} />
            </span>
            {/* Arrow trails the summary, matching the design. */}
            {expanded ? (
              <ChevronDown
                className={
                  props.bare ? 'h-3 w-3 shrink-0' : 'h-3.5 w-3.5 shrink-0 text-neutral-400'
                }
              />
            ) : (
              <ChevronRight
                className={
                  props.bare ? 'h-3 w-3 shrink-0' : 'h-3.5 w-3.5 shrink-0 text-neutral-400'
                }
              />
            )}
          </button>
          {!expanded && renderer.Aside && (
            /* empty:hidden — an Aside that yields nothing (no step agents) must not
             leave an empty bordered strip under the header. */
            <div
              className={
                props.bare
                  ? 'empty:hidden'
                  : 'border-t border-neutral-200 px-3 py-1.5 empty:hidden dark:border-neutral-800'
              }
            >
              <renderer.Aside {...ctx} />
            </div>
          )}
          {expanded && (
            <div
              className={
                props.bare ? 'pb-1' : 'border-t border-neutral-200 dark:border-neutral-800'
              }
            >
              <renderer.Detail {...ctx} />
            </div>
          )}
        </div>
        {/* No RunChangesCard here: SyncToDiskRenderer.Detail already lists every
          path the flush wrote, so appending the legacy card would show the same
          files twice. The card is still used by the turn-level commit summary
          (AssistantTurnBubble) and by every other call site. */}
      </>
    )
  }

  // ── 5. Fallback: generic JSON card (original behavior) ──
  //
  // Every tool without a registered renderer lands here — delete, sync-to-disk,
  // detect_conflicts, sync-to-opfs, snapshot_restore, the canvas and page tools,
  // and anything added later. The bare switch has to be honoured HERE too: it
  // was only wired into the renderer branch, so these rows kept their border and
  // background inside the plain-text process log and read as cards among
  // sentences.
  return (
    <>
      <div
        className={
          props.bare
            ? 'min-w-0 text-xs'
            : 'my-1 min-w-0 overflow-hidden rounded border border-neutral-200 bg-neutral-50 text-sm dark:border-neutral-700 dark:bg-neutral-800'
        }
      >
        <button
          type="button"
          className={
            props.bare
              ? 'flex w-full min-w-0 items-center gap-1.5 py-1 pr-1 text-left text-xs text-neutral-500 transition-colors hover:text-neutral-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500 dark:text-neutral-400 dark:hover:text-neutral-200'
              : 'flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left hover:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500 dark:hover:bg-neutral-700'
          }
          onClick={() => setExpanded(!expanded)}
        >
          <Wrench className={props.bare ? 'h-3 w-3 shrink-0' : 'h-3.5 w-3.5 text-neutral-500'} />
          <code
            className={
              props.bare ? 'font-medium' : 'font-medium text-neutral-700 dark:text-foreground'
            }
          >
            {toolName}
          </code>
          {typeof ctx.args.path === 'string' && (
            <span className="truncate text-neutral-400 text-neutral-500 dark:text-neutral-500">
              {ctx.args.path as string}
            </span>
          )}
          <span className="ml-auto">
            <StatusIcon ctx={ctx} executingText={t('toolCallDisplay.executing')} />
          </span>
          {/* Arrow trails the summary, matching the design. */}
          {expanded ? (
            <ChevronDown
              className={props.bare ? 'h-3 w-3 shrink-0' : 'h-3.5 w-3.5 text-neutral-400'}
            />
          ) : (
            <ChevronRight
              className={props.bare ? 'h-3 w-3 shrink-0' : 'h-3.5 w-3.5 text-neutral-400'}
            />
          )}
        </button>
        {expanded && (
          <div
            className={
              props.bare
                ? 'mt-0.5 border-l-2 border-neutral-200 py-1 pl-3 dark:border-neutral-700'
                : 'border-t border-neutral-200 px-3 py-2 dark:border-neutral-700'
            }
          >
            <div className="mb-2">
              <div className="mb-1 flex items-center justify-between">
                <span
                  className={
                    props.bare
                      ? 'inline-flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide text-neutral-400 dark:text-neutral-500'
                      : 'text-xs font-medium text-neutral-400 text-neutral-500 dark:text-neutral-400'
                  }
                >
                  {props.bare && <Braces className="h-2.5 w-2.5" aria-hidden="true" />}
                  {t('toolCallDisplay.arguments')}
                </span>
                <CopyIconButton
                  content={
                    Object.keys(ctx.args).length > 0
                      ? JSON.stringify(ctx.args, null, 2)
                      : ctx.rawArgs
                  }
                />
              </div>
              <pre
                className={
                  props.bare
                    ? 'max-h-40 overflow-auto whitespace-pre-wrap break-all rounded border border-neutral-200/70 bg-white/70 p-2 text-[11px] leading-relaxed text-neutral-600 dark:border-neutral-700/70 dark:bg-neutral-900/70 dark:text-neutral-300'
                    : 'max-h-40 overflow-auto rounded bg-white p-2 text-xs text-neutral-300 text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300'
                }
              >
                {Object.keys(ctx.args).length > 0 ? JSON.stringify(ctx.args, null, 2) : ctx.rawArgs}
                {ctx.isStreaming && (
                  <span className="inline-block h-3 w-[2px] animate-pulse bg-neutral-400 align-text-bottom" />
                )}
              </pre>
            </div>
            {result && (
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <span
                    className={
                      props.bare
                        ? 'inline-flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide text-neutral-400 dark:text-neutral-500'
                        : 'text-xs font-medium text-neutral-400 text-neutral-500 dark:text-neutral-400'
                    }
                  >
                    {props.bare && <CornerDownRight className="h-2.5 w-2.5" aria-hidden="true" />}
                    {t('toolCallDisplay.result')}
                  </span>
                  <CopyIconButton content={result} />
                </div>
                <pre
                  className={
                    props.bare
                      ? 'max-h-60 overflow-auto whitespace-pre-wrap break-all rounded border border-neutral-200/70 bg-white/70 p-2 text-[11px] leading-relaxed text-neutral-600 dark:border-neutral-700/70 dark:bg-neutral-900/70 dark:text-neutral-300'
                      : 'max-h-60 overflow-auto rounded bg-white p-2 text-xs text-neutral-300 text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300'
                  }
                >
                  {result}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  )
})

// ─── Subagent card with individual execution disclosure ──────

function SubagentCard({
  ctx,
  toolCallId,
  expanded,
  onToggle,
  subagentEvents,
  conversationId,
  depth = 0,
  bare = false,
  t,
}: {
  ctx: ToolRenderCtx
  toolCallId: string
  expanded: boolean
  onToggle: () => void
  subagentEvents?: SubagentEvent[]
  conversationId?: string
  depth?: number
  /** Inside the process log: a plain text row, not a bordered card. */
  bare?: boolean
  t: (key: string) => string
}) {
  const spawnResult = parseSpawnResult(ctx.rawResult)
  const projected = useSubagentTaskStore(useShallow(selectSubagentTasks(conversationId ?? '')))
  const resultTasks: Array<{ agentId: string; name?: string; status?: string }> = []
  const rejected: Array<{ task_index?: number; reason: string }> = []
  let submitted = spawnResult?.status === 'pending' || spawnResult?.status === 'running'
  if (spawnResult?.agentId)
    resultTasks.push({ agentId: spawnResult.agentId, status: submitted ? 'submitted' : undefined })
  if (ctx.rawResult) {
    try {
      const parsed = JSON.parse(ctx.rawResult) as Record<string, unknown>
      const data = (parsed.data ?? parsed) as Record<string, unknown>
      if (Array.isArray(data.accepted)) submitted = data.accepted.length > 0
      for (const [group, status] of [
        [data.accepted, 'submitted'],
        [data.completed, 'completed'],
        [data.failed, 'failed'],
      ] as const) {
        if (!Array.isArray(group)) continue
        for (const item of group as Array<{
          agentId?: string
          name?: string
          description?: string
        }>) {
          if (item.agentId)
            resultTasks.push({ agentId: item.agentId, name: item.name || item.description, status })
        }
      }
      if (Array.isArray(data.rejected)) rejected.push(...(data.rejected as typeof rejected))
    } catch {
      /* Legacy text results have no task receipts. */
    }
  }
  const agentIds = Array.from(
    new Set([
      ...(subagentEvents ?? []).map((event) => event.agentId),
      ...resultTasks.map((task) => task.agentId),
      ...projected
        .filter((task) => task.parentToolCallId === toolCallId)
        .map((task) => task.agentId),
    ])
  )
  const tasks = projected.filter((task) => agentIds.includes(task.agentId))
  const subagentTitle =
    typeof ctx.args.purpose === 'string' && ctx.args.purpose.trim()
      ? ctx.args.purpose
      : typeof ctx.args.description === 'string' && ctx.args.description.trim()
        ? ctx.args.description
        : tasks.length === 1
          ? tasks[0].description
          : t('conversation.backgroundTasks.label')
  const status = tasks.some((task) => task.status === 'running')
    ? 'running'
    : tasks.some((task) => task.status === 'pending')
      ? 'pending'
      : tasks.some((task) => task.status === 'failed' || task.status === 'killed')
        ? 'failed'
        : tasks.length > 0 && tasks.length === agentIds.length
          ? 'completed'
          : submitted
            ? 'submitted'
            : rejected.length > 0
              ? 'rejected'
              : resultTasks.some((task) => task.status === 'failed')
                ? 'failed'
                : undefined
  const detailsId = useId()

  return (
    <div
      className={
        bare
          ? 'min-w-0 text-xs'
          : 'my-1 min-w-0 overflow-hidden rounded-lg border border-neutral-200 bg-neutral-50 text-sm dark:border-neutral-700 dark:bg-neutral-800'
      }
    >
      <button
        type="button"
        className={
          bare
            ? 'flex w-full min-w-0 items-center gap-1.5 py-1 pr-1 text-left text-xs text-neutral-500 transition-colors hover:text-neutral-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500 dark:text-neutral-400 dark:hover:text-neutral-200'
            : 'flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left hover:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500 dark:hover:bg-neutral-700'
        }
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={detailsId}
      >
        {expanded ? (
          <ChevronDown className={bare ? 'h-3 w-3 shrink-0' : 'h-3.5 w-3.5 text-neutral-400'} />
        ) : (
          <ChevronRight className={bare ? 'h-3 w-3 shrink-0' : 'h-3.5 w-3.5 text-neutral-400'} />
        )}
        <Bot
          className={
            bare ? 'h-3 w-3 shrink-0' : 'h-4 w-4 shrink-0 text-neutral-500 dark:text-neutral-400'
          }
          aria-hidden="true"
        />
        <span
          className={
            bare
              ? 'min-w-0 flex-1 truncate font-medium'
              : 'min-w-0 flex-1 truncate font-medium text-neutral-700 dark:text-foreground'
          }
          title={subagentTitle}
        >
          {subagentTitle}
        </span>
        <span className="ml-auto shrink-0">
          {status ? (
            <SubagentStatusBadge status={status} />
          ) : (
            <StatusIcon ctx={ctx} executingText={t('toolCallDisplay.executing')} />
          )}
        </span>
      </button>

      {expanded && (
        <div
          id={detailsId}
          className={
            bare
              ? 'min-w-0 py-1'
              : 'min-w-0 border-t border-neutral-200 px-3 py-2 dark:border-neutral-700'
          }
        >
          {agentIds.map((agentId) => (
            <SubagentHistoryRow
              key={agentId}
              agentId={agentId}
              conversationId={conversationId}
              depth={depth}
              bare={bare}
              name={resultTasks.find((task) => task.agentId === agentId)?.name}
              status={resultTasks.find((task) => task.agentId === agentId)?.status}
            />
          ))}
          {rejected.map((item, index) => (
            <p
              key={item.task_index ?? index}
              className="break-words py-1 text-xs text-red-600 dark:text-red-400"
            >
              {t('conversation.backgroundTasks.rejected')}: {item.reason}
            </p>
          ))}
        </div>
      )}

      {expanded && spawnResult?.content && !ctx.isExecuting && (
        <div
          className={
            bare ? 'py-1' : 'border-t border-neutral-200 px-3 py-2 dark:border-neutral-700'
          }
        >
          <div className="rounded bg-white p-2 text-xs text-neutral-300 text-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
            <div className="prose-sm max-w-none break-words">
              <MarkdownContent content={spawnResult.content} />
            </div>
          </div>
          {spawnResult.usage && (
            <div className="mt-1 flex gap-3 text-[10px] text-neutral-400">
              {spawnResult.usage.total_tokens != null && (
                <span>{spawnResult.usage.total_tokens} tokens</span>
              )}
              {spawnResult.usage.duration_ms != null && (
                <span>{formatDuration(spawnResult.usage.duration_ms)}</span>
              )}
            </div>
          )}
        </div>
      )}

      {expanded && (
        <div
          className={
            bare
              ? 'mt-0.5 border-l-2 border-primary-300 py-1 pl-3 dark:border-primary-700'
              : 'border-t border-neutral-200 px-3 py-2 dark:border-neutral-700'
          }
        >
          <div className="mb-2">
            <div className="mb-1 flex items-center justify-between">
              <span
                className={
                  bare
                    ? 'inline-flex items-center gap-1 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-blue-600 dark:bg-blue-900/30 dark:text-blue-400'
                    : 'text-xs font-medium text-neutral-400 text-neutral-500 dark:text-neutral-400'
                }
              >
                {bare && <Braces className="h-2.5 w-2.5" aria-hidden="true" />}
                {t('toolCallDisplay.arguments')}
              </span>
              <CopyIconButton
                content={
                  Object.keys(ctx.args).length > 0 ? JSON.stringify(ctx.args, null, 2) : ctx.rawArgs
                }
              />
            </div>
            <pre
              className={
                bare
                  ? 'max-h-40 overflow-auto whitespace-pre-wrap break-all rounded border border-blue-100 bg-blue-50/40 p-2 text-[11px] leading-relaxed text-neutral-700 dark:border-blue-900/30 dark:bg-blue-900/10 dark:text-neutral-300'
                  : 'max-h-40 overflow-auto rounded bg-white p-2 text-xs text-neutral-300 text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300'
              }
            >
              {Object.keys(ctx.args).length > 0 ? JSON.stringify(ctx.args, null, 2) : ctx.rawArgs}
              {ctx.isStreaming && (
                <span className="inline-block h-3 w-[2px] animate-pulse bg-neutral-400 align-text-bottom" />
              )}
            </pre>
          </div>
          {ctx.rawResult && (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span
                  className={
                    bare
                      ? 'inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-400'
                      : 'text-xs font-medium text-neutral-400 text-neutral-500 dark:text-neutral-400'
                  }
                >
                  {bare && <CornerDownRight className="h-2.5 w-2.5" aria-hidden="true" />}
                  {t('toolCallDisplay.result')}
                </span>
                <CopyIconButton content={ctx.rawResult} />
              </div>
              <pre
                className={
                  bare
                    ? 'max-h-60 overflow-auto whitespace-pre-wrap break-all rounded border border-emerald-100 bg-emerald-50/40 p-2 text-[11px] leading-relaxed text-neutral-700 dark:border-emerald-900/30 dark:bg-emerald-900/10 dark:text-neutral-300'
                    : 'max-h-60 overflow-auto rounded bg-white p-2 text-xs text-neutral-300 text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300'
                }
              >
                {ctx.rawResult}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
