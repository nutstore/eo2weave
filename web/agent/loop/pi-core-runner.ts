import { reconcileContext, requestEnvelope, type ContextObservation } from '@/agent/context/journal'
import { bashCommandRegistry } from '@/agent/bash-commands/registry'
import type { StreamFn } from '@earendil-works/pi-agent-core'
import { streamSimple as piAiStreamSimple } from '@earendil-works/pi-ai'
import { useSettingsStore } from '@/store/settings.store'
import type { AgentMode } from '../agent-mode'
import type { ContextManager } from '../context-manager'
import type { PiAIProvider } from '../llm/pi-ai-provider'
import {
  applyMaxThinkingOverride,
  stripDeveloperRoleForDynamicProviders,
  type ExtendedThinkingLevel,
} from '../llm/pi-ai-custom-openai-fetch'
import { opencodeGoSessionHeaders } from '../llm/opencode-go-session'
import { generateId, type Message } from '../message-types'
import type { ToolRegistry } from '../tool-registry'
import type { ToolDefinition } from '../tools/tool-types'
import type { ToolContext } from '../tools/tool-types'
import type { CompressionBaselineState } from './context-compression'
import { buildAgentTools } from './build-agent-tools'
import { convertAgentMessagesToLlm } from './convert-bridge'
import { extractTextContent, piToInternalMessage, internalToPiMessages } from './message-mappers'
import { applyPiAssistantUpdate } from './pi-events'
import { processPiLoopEvents } from './process-loop-events'
import { continueAgentLoop } from './agent-loop-stream'
import type { AgentCallbacks, AgentLoopConfig, CompressionSummaryMode } from './types'

function normalizeResponsesInputPayload(payload: Record<string, unknown>): void {
  if (!Array.isArray(payload.input)) return

  const normalizeContentItem = (item: unknown): unknown => {
    if (!item || typeof item !== 'object') return item
    const src = item as Record<string, unknown>

    if (src.type === 'input_text') {
      return { type: 'input_text', text: typeof src.text === 'string' ? src.text : '' }
    }
    if (src.type === 'output_text') {
      return { type: 'output_text', text: typeof src.text === 'string' ? src.text : '' }
    }
    if (src.type === 'function_call') {
      return {
        type: 'function_call',
        call_id: src.call_id,
        name: src.name,
        arguments: src.arguments,
      }
    }
    return item
  }

  payload.input = payload.input.map((entry) => {
    if (!entry || typeof entry !== 'object') return entry
    const msg = entry as Record<string, unknown>

    if (msg.type === 'message' && (msg.role === 'user' || msg.role === 'assistant')) {
      const normalizedContent = Array.isArray(msg.content)
        ? msg.content.map(normalizeContentItem)
        : msg.role === 'user'
          ? [{ type: 'input_text', text: '' }]
          : [{ type: 'output_text', text: '' }]
      return {
        role: msg.role,
        content: normalizedContent,
      }
    }

    if (msg.role === 'user' || msg.role === 'assistant') {
      const normalizedContent = Array.isArray(msg.content)
        ? msg.content.map(normalizeContentItem)
        : msg.content
      return {
        ...msg,
        content: normalizedContent,
      }
    }

    return entry
  })
}

export interface ExecutePiCoreLoopInput {
  signal?: AbortSignal
  collectContext?: () => Promise<ContextObservation[]>
  initialMessages: Message[]
  callbacks?: AgentCallbacks
  baseSystemPrompt: string
  mode: AgentMode
  /**
   * Re-read the run's mode between turns. The loop rebuilds the tool list when
   * it returns something different from `mode` — that is what makes a mid-run
   * `switch_agent_mode` effective (see AgentLoopConfig.resolveMode).
   */
  getMode?: () => AgentMode
  toolRegistry: ToolRegistry
  beforeToolCall?: AgentLoopConfig['beforeToolCall']
  afterToolCall?: AgentLoopConfig['afterToolCall']
  getToolContext: () => ToolContext
  provider: PiAIProvider
  contextManager: ContextManager
  toolExecutionTimeout: number
  toolTimeoutExemptions: Set<string>
  maxIterations: number
  convertCallCount: number
  lastSummaryConvertCall: number
  compressedMemoryPrefix: string
  generateContextSummaryWithLLM: (
    droppedContent: string,
    maxSummaryTokens: number,
    messages?: Message[],
    replay?: { systemPrompt: string; tools: ToolDefinition[] }
  ) => Promise<{ summary: string | null; mode: CompressionSummaryMode }>
  onAbortRequested?: () => void
  /** Restored compression baseline from a previous run's persisted state. */
  initialCompressionBaseline?: CompressionBaselineState | null
  /** When true, force-disable thinking/reasoning regardless of global settings. */
  disableThinking?: boolean
  /**
   * Forwarded to `processPiLoopEvents`. When this returns `true` after a
   * tool execution completes, the loop yields so the caller can consume
   * queued user messages (see `shouldYield` on `ProcessPiLoopEventsInput`).
   */
  shouldYieldForQueue?: () => boolean
  /**
   * Stable conversation identifier (workspaceId), used as prompt_cache_key
   * for providers that support it (e.g. ChatGPT Responses API via Codex).
   */
  sessionId?: string
}

export interface ExecutePiCoreLoopResult {
  compressionBaseline?: CompressionBaselineState | null
  allMessages: Message[]
  shouldStopForElicitation: boolean
  reachedMaxIterations: boolean
  /** The loop exited via the soft-interrupt (queued messages / subagent returns). */
  yielded: boolean
  convertCallCount: number
  lastSummaryConvertCall: number
}

/**
 * OpenAI reasoning models (o-series, gpt-5 series) reject `temperature` outright
 * (400 "Unsupported parameter"), so the user's temperature setting must never be
 * sent to them. Non-reasoning OpenAI models (gpt-4o, gpt-4.1, …) honor it.
 *
 * Gate by ENDPOINT rather than by pi-ai api handler: custom providers resolve to
 * 'cw-openai-fetch' (or 'openai-responses'), so an api-type guard would miss
 * custom providers pointed at api.openai.com — while an unconditional strip
 * would wrongly drop temperature for proxy endpoints (openrouter.ai,
 * llm-gateway, …) where it is a valid param.
 *
 * Exported for tests: this guard protects a wiring change against a 400
 * regression on a valid pre-change configuration.
 */
export function shouldStripTemperatureForModel(model: {
  id: string
  provider: string
  baseUrl?: string
}): boolean {
  const isOpenAiEndpoint =
    model.provider === 'openai' || /api\.openai\.com/i.test(model.baseUrl || '')
  return isOpenAiEndpoint && /^(o[134](-|$)|gpt-5)/.test(model.id)
}

export async function executePiCoreLoop(
  input: ExecutePiCoreLoopInput
): Promise<ExecutePiCoreLoopResult> {
  if (!input.signal) {
    return {
      allMessages: input.initialMessages,
      shouldStopForElicitation: false,
      yielded: false,
      reachedMaxIterations: false,
      convertCallCount: input.convertCallCount,
      lastSummaryConvertCall: input.lastSummaryConvertCall,
    }
  }

  let allMessages = input.initialMessages
  const messageState = { allMessages }
  let shouldStopForElicitation = false
  let yielded = false
  let reachedMaxIterations = false
  let compressionBaseline: CompressionBaselineState | null =
    input.initialCompressionBaseline ?? null
  let convertCallCount = input.convertCallCount
  let lastSummaryConvertCall = input.lastSummaryConvertCall

  const model = input.provider.getModel()
  const apiKey = input.provider.getApiKey()

  await bashCommandRegistry.refresh()
  const buildToolsForMode = (mode: AgentMode) =>
    buildAgentTools({
      stableDescriptions: !!input.collectContext,
      toolRegistry: input.toolRegistry,
      mode,
      callbacks: input.callbacks,
      beforeToolCall: input.beforeToolCall,
      afterToolCall: input.afterToolCall,
      getAllMessages: () => allMessages,
      getAbortSignal: () => input.signal,
      getToolContext: input.getToolContext,
      provider: input.provider,
      contextManager: input.contextManager,
      toolExecutionTimeout: input.toolExecutionTimeout,
      toolTimeoutExemptions: input.toolTimeoutExemptions,
      onElicitationDetected: () => {
        shouldStopForElicitation = true
        input.onAbortRequested?.()
      },
    })

  let appliedMode = input.mode
  let agentTools = buildToolsForMode(appliedMode)

  const context = {
    systemPrompt: input.contextManager.getConfig().systemPrompt || input.baseSystemPrompt,
    messages: internalToPiMessages(input.initialMessages, model, input.compressedMemoryPrefix),
    tools: agentTools,
  }

  const streamFn = ((
    streamModel: unknown,
    streamContext: unknown,
    streamOptions?: Record<string, unknown>
  ) => {
    const prevOnPayload =
      streamOptions && typeof streamOptions.onPayload === 'function'
        ? (streamOptions.onPayload as (payload: Record<string, unknown>) => void)
        : undefined

    // pi-ai 0.78.0 does not know `max` (its ThinkingLevel stops at xhigh) and
    // its clamp silently downgrades unknown levels to `off`, which would turn
    // thinking off entirely when the user picks max. Detect the requested
    // level from the stream options and, for max, rewrite the payload after
    // the built-in handler built it (see applyMaxThinkingOverride).
    const requestedReasoning = (
      streamOptions as (Record<string, unknown> & { reasoning?: ExtendedThinkingLevel }) | undefined
    )?.reasoning

    // OpenCode Go rejects requests without a session header; the conversation
    // id is stable across every turn of the same conversation. Loops built
    // without one (headless runs, compression) fall back to the provider's
    // stable id — a generated session still routes, a missing one is a 400.
    const goSessionHeaders = opencodeGoSessionHeaders(
      model.provider,
      input.sessionId || input.provider.getSessionId(),
      streamOptions?.headers as Record<string, string> | undefined
    )

    const mergedOptions: Record<string, unknown> = {
      ...(streamOptions || {}),
      ...(goSessionHeaders ? { headers: goSessionHeaders } : {}),
      onPayload: (payload: Record<string, unknown>) => {
        normalizeResponsesInputPayload(payload)
        // Responses API may omit tool_choice on some paths; default to "auto" when tools exist.
        if (
          Array.isArray(payload.tools) &&
          payload.tools.length > 0 &&
          payload.tool_choice == null
        ) {
          payload.tool_choice = 'auto'
        }
        // openai-responses API: 'instructions' is required
        // chat-completions API does NOT support 'instructions' — uses system message instead
        if (model.api === 'openai-responses' && !payload.instructions && context.systemPrompt) {
          payload.instructions = context.systemPrompt
        }
        // Codex API does not support max_output_tokens or temperature
        if (model.provider === 'codex-oauth') {
          delete payload.max_output_tokens
          delete payload.temperature
        }
        // OpenAI reasoning models (o-series, gpt-5 series) reject `temperature`
        // outright (400 "Unsupported parameter"). Before the user temperature
        // setting was wired through, these models simply omitted the field;
        // strip it again here so wiring the setting doesn't break them.
        // Non-reasoning OpenAI models (gpt-4o, gpt-4.1, …) still honor it.
        if (shouldStripTemperatureForModel(model)) {
          delete payload.temperature
        }
        // Codex (ChatGPT Responses API): set prompt_cache_key for server-side
        // prompt caching. The key is the conversation's sessionId (workspaceId),
        // which is stable across all turns in the same conversation. This tells
        // ChatGPT's cache layer to reuse the cached prefix across requests that
        // share the same key, even though store=false (OAuth path doesn't persist
        // responses, so previous_response_id is not usable).
        //
        // See codex-rs/core/src/client.rs: prompt_cache_key = thread_id.to_string()
        if (model.provider === 'codex-oauth' && input.sessionId) {
          payload.prompt_cache_key = input.sessionId
        }
        // Restore the max thinking tier after built-in handlers clamp it away.
        if (requestedReasoning === 'max' && model.reasoning) {
          applyMaxThinkingOverride(payload, model.baseUrl, model.thinkingLevelMap)
        }
        // Dynamically-registered providers (llm-gateway, custom-*) never emit
        // developer role — pi-ai's responses handler hardcodes it for
        // reasoning models and ignores compat.supportsDeveloperRole (see
        // stripDeveloperRoleForDynamicProviders). No-op for built-in providers.
        stripDeveloperRoleForDynamicProviders(payload, model.provider)
        prevOnPayload?.(payload)
      },
    }

    // ── Codex OAuth: fetch is permanently wrapped by installCodexBridgeFetch() ──
    // The openai-responses handler calls fetch() internally. For codex-oauth,
    // fetch() is already intercepted at the global level to route through
    // the extension bridge. No special handling needed here.

    return piAiStreamSimple(
      streamModel as Parameters<typeof piAiStreamSimple>[0],
      streamContext as Parameters<typeof piAiStreamSimple>[1],
      mergedOptions as Parameters<typeof piAiStreamSimple>[2]
    )
  }) as unknown as StreamFn

  const settingsState = useSettingsStore.getState()
  const rawThinkingLevel = input.disableThinking
    ? undefined
    : settingsState.enableThinking
      ? settingsState.thinkingLevel
      : undefined

  // pi-ai 0.78.0's ThinkingLevel stops at xhigh; a raw 'max' would be clamped
  // to 'off' by its handlers (disabling thinking entirely). We pass a supported
  // level ('high') to the loop so thinking stays enabled, and the streamFn
  // onPayload wrapper restores the true max tier via applyMaxThinkingOverride.
  const reasoning = rawThinkingLevel === 'max' ? 'high' : rawThinkingLevel

  let emptyTurnRetryPending = false
  let emptyTurnRetried = false

  const loop = continueAgentLoop(
    context,
    {
      model,
      getApiKey: () => apiKey,
      maxTokens: model.maxTokens,
      // Forward the user's Temperature setting (Settings → Advanced) into the
      // LLM request. pi-ai's handlers only set payload.temperature when this is
      // defined, so leaving it undefined means providers apply their own default.
      temperature: settingsState.temperature,
      reasoning,
      prepareNextTurn: ({ message, context: turnContext }) => {
        // Mid-run mode switch: rebuild the tool list when the mode changed, so
        // the next turn is advertised (and gated) under the new mode instead of
        // waiting for the next user message. Only on a real change — rebuilding
        // every turn would churn the prompt cache.
        const turnMode = input.getMode?.() ?? appliedMode
        const toolsChanged = turnMode !== appliedMode
        if (toolsChanged) {
          appliedMode = turnMode
          agentTools = buildToolsForMode(turnMode)
        }
        const nextTurn = () =>
          toolsChanged ? { context: { ...turnContext, tools: agentTools } } : undefined

        // Image-capable providers deliver generated images as image content
        // blocks on the assistant message (not expressible in AssistantMessage's
        // static type, hence the cast). An image is visible output: the
        // empty-turn recovery must neither retry nor flag the turn as empty.
        const hasOutput = message.content.some(
          (item) =>
            item.type === 'toolCall' ||
            (item as { type?: string }).type === 'image' ||
            (item.type === 'text' && item.text.trim().length > 0)
        )
        if (hasOutput) {
          emptyTurnRetried = false
          return nextTurn()
        }
        if (
          message.stopReason === 'error' ||
          message.stopReason === 'aborted' ||
          emptyTurnRetried ||
          input.signal?.aborted ||
          input.shouldYieldForQueue?.()
        )
          return nextTurn()
        emptyTurnRetried = true
        emptyTurnRetryPending = true
        return {
          context: {
            ...turnContext,
            messages: turnContext.messages.slice(0, -1),
            tools: toolsChanged ? agentTools : turnContext.tools,
          },
        }
      },
      getFollowUpMessages: async () => {
        if (!emptyTurnRetryPending || input.signal?.aborted) return []
        if (input.shouldYieldForQueue?.()) {
          emptyTurnRetryPending = false
          return []
        }
        emptyTurnRetryPending = false
        return [
          {
            role: 'user',
            content: 'Your previous response was empty. Please respond or call a tool.',
            timestamp: Date.now(),
          },
        ]
      },
      convertToLlm: async (agentMessages) => {
        await bashCommandRegistry.refresh()
        const contextConfig = input.contextManager.getConfig()
        const summaryTools: ToolDefinition[] = agentTools.map((tool) => ({
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters as never,
          },
        }))
        const observations = await input.collectContext?.()
        input.signal?.throwIfAborted()
        const history = messageState.allMessages
        const summaryIndex = history.map((message) => message.kind).lastIndexOf('context_summary')
        const contextIndex = history.map((message) => message.kind).lastIndexOf('context_update')
        const envelope = requestEnvelope({
          provider: model.provider,
          model: model.id,
          api: model.api,
          baseUrl: model.baseUrl,
          tools: agentTools.map(({ name, description, parameters }) => ({
            name,
            description,
            parameters,
          })),
        })
        let pendingSummary: Message | undefined
        const converted = await convertAgentMessagesToLlm({
          sessionId: input.sessionId,
          signal: input.signal,
          systemPrompt: context.systemPrompt,
          tools: summaryTools,
          getContextUpdate: observations
            ? (visibleMessages, afterCompression) => {
                const latestCommit = history[contextIndex]
                const latestCommitVisible =
                  !latestCommit || visibleMessages.some((message) => message.id === latestCommit.id)
                return (
                  reconcileContext(
                    history,
                    observations,
                    envelope,
                    afterCompression || summaryIndex > contextIndex || !latestCommitVisible
                  ) ?? null
                )
              }
            : undefined,
          agentMessages,
          model,
          provider: input.provider,
          callbacks: input.callbacks,
          compressedMemoryPrefix: input.compressedMemoryPrefix,
          convertCallCount,
          lastSummaryConvertCall,
          compressionBaseline,
          maxContextTokens: contextConfig.maxContextTokens,
          reserveTokens: contextConfig.reserveTokens ?? 0,
          compressionEnabled: contextConfig.enableSummarization,
          contextBudgetRatio: contextConfig.contextBudgetRatio,
          generateContextSummaryWithLLM: (content, budget, messages) =>
            input.generateContextSummaryWithLLM(content, budget, messages, {
              systemPrompt: context.systemPrompt,
              tools: summaryTools,
            }),
          onSummaryInjected: (summary, cutoffTimestamp, throughMessageId, preservedMessageIds) => {
            pendingSummary = {
              id: generateId(),
              role: 'user',
              content: summary,
              kind: 'context_summary',
              ...(throughMessageId
                ? {
                    compressionBoundary: { throughMessageId, cutoffTimestamp, preservedMessageIds },
                  }
                : {}),
              timestamp: Math.max(0, cutoffTimestamp - 1),
            }
          },
        })
        const update = converted.contextUpdate
        if (pendingSummary || update) {
          const nextMessages = [
            ...messageState.allMessages,
            ...(pendingSummary ? [pendingSummary] : []),
            ...(update ? [update] : []),
          ]
          await input.callbacks?.onContextCommit?.(nextMessages)
          input.signal?.throwIfAborted()
          messageState.allMessages = nextMessages
          allMessages = nextMessages
          input.callbacks?.onMessagesUpdated?.(nextMessages)
          if (update)
            agentMessages.push(
              ...internalToPiMessages([update], model, input.compressedMemoryPrefix)
            )
        }

        convertCallCount = converted.convertCallCount
        lastSummaryConvertCall = converted.lastSummaryConvertCall
        compressionBaseline = converted.compressionBaseline
        return converted.piMessages
      },
    },
    input.signal,
    streamFn
  )

  const processed = await processPiLoopEvents({
    loop,
    initialMessages: messageState.allMessages,
    messageState,
    callbacks: input.callbacks,
    maxIterations: input.maxIterations,
    applyAssistantUpdate: applyPiAssistantUpdate,
    mapPiToInternal: (message) => piToInternalMessage(message),
    extractTextContent,
    shouldYield: input.shouldYieldForQueue,
  })
  allMessages = processed.allMessages
  reachedMaxIterations = processed.reachedMaxIterations
  yielded = processed.yielded

  if (
    !input.signal?.aborted &&
    !reachedMaxIterations &&
    !input.shouldYieldForQueue?.() &&
    allMessages.at(-1)?.kind === 'empty'
  ) {
    throw new Error('The model returned an empty response after retrying. Please try again.')
  }

  return {
    allMessages,
    compressionBaseline,
    shouldStopForElicitation,
    reachedMaxIterations,
    yielded,
    convertCallCount,
    lastSummaryConvertCall,
  }
}
