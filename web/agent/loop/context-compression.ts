import { projectCompressionHistory } from './compression-history'
import type { ChatMessage } from '../llm/llm-provider'
import type { Message } from '../message-types'

/**
 * Compression trigger threshold as a fraction of the SELECTED context budget.
 * When real token usage exceeds this ratio of the budget, compression fires.
 */
export const COMPRESSION_TRIGGER_RATIO = 0.9

/**
 * Context-budget tiers offered for large-window models, as fractions of the
 * model's advertised window: a 1M window offers 300K / 600K / 900K.
 *
 * The user picks a budget and compression fires at
 * `COMPRESSION_TRIGGER_RATIO × budget`, so a 300K budget compresses at 270K.
 */
export const CONTEXT_BUDGET_TIERS = [0.3, 0.6, 0.9] as const

/**
 * Ratio meaning "no budget below the window", i.e. the plain window-ratio gate.
 * Headless paths (scheduled runs) pass this so they never inherit a tier the
 * user picked for interactive chats.
 */
export const NO_CONTEXT_BUDGET_RATIO = 1

/**
 * Windows below this are small models: they get no tier choice and keep the
 * plain ratio gate (90% of the whole window). Tiers exist to let a user cap a
 * huge window for cost, and a 30% tier of a 400K window (120K) is not the
 * 300K/600K/900K shape this feature was designed around.
 */
export const CONTEXT_BUDGET_TIER_MIN_WINDOW = 1_000_000

/**
 * The absolute cap this feature replaced, i.e. the old gate
 * `min(trigger ratio × window, 400K)`. Kept only to derive the default tier,
 * so an untouched setting lands near the gate users already had.
 */
const LEGACY_COMPRESSION_CAP = 400_000

/** Whether this window offers the tier choice at all. */
export function hasContextBudgetTiers(maxContextTokens: number): boolean {
  return maxContextTokens >= CONTEXT_BUDGET_TIER_MIN_WINDOW
}

/** Tier budgets in tokens for a window; empty for small windows. */
export function resolveContextBudgetTiers(maxContextTokens: number): number[] {
  if (!hasContextBudgetTiers(maxContextTokens)) return []
  return CONTEXT_BUDGET_TIERS.map((ratio) => Math.max(1, Math.floor(maxContextTokens * ratio)))
}

/**
 * Ratio of the tier closest to the pre-tier gate, used until the user picks
 * one: 1M → 300K, 400K → 360K, 256K → 230K.
 */
export function resolveDefaultContextBudgetRatio(maxContextTokens: number): number {
  const legacy = Math.min(
    Math.floor(maxContextTokens * COMPRESSION_TRIGGER_RATIO),
    LEGACY_COMPRESSION_CAP
  )
  let best: number = CONTEXT_BUDGET_TIERS[0]
  let bestDistance = Number.POSITIVE_INFINITY
  for (const ratio of CONTEXT_BUDGET_TIERS) {
    const distance = Math.abs(maxContextTokens * ratio - legacy)
    if (distance < bestDistance) {
      bestDistance = distance
      best = ratio
    }
  }
  return best
}

export interface ContextBudgetInput {
  /** The model's advertised context window. */
  maxContextTokens: number
  /** Selected tier as a fraction of the window; null/undefined = default tier. */
  contextBudgetRatio?: number | null
}

/**
 * Fraction of the window the conversation may use: the selected tier, or the
 * whole window for small models (which have no tiers).
 */
export function resolveContextBudgetRatio(input: ContextBudgetInput): number {
  if (!hasContextBudgetTiers(input.maxContextTokens)) return NO_CONTEXT_BUDGET_RATIO
  const configured = input.contextBudgetRatio
  if (configured === NO_CONTEXT_BUDGET_RATIO) return NO_CONTEXT_BUDGET_RATIO
  // Only an offered tier may drive the budget: a hand-edited snapshot must not
  // land on a budget the slider cannot show.
  if (
    typeof configured === 'number' &&
    (CONTEXT_BUDGET_TIERS as readonly number[]).includes(configured)
  ) {
    return configured
  }
  return resolveDefaultContextBudgetRatio(input.maxContextTokens)
}

/** The budget in tokens the conversation may use. */
export function resolveContextBudgetTokens(input: ContextBudgetInput): number {
  return Math.max(1, Math.floor(input.maxContextTokens * resolveContextBudgetRatio(input)))
}

export interface CompressionTriggerInput extends ContextBudgetInput {
  /** Capacity reserved for the next model response. */
  reserveTokens?: number
}

/**
 * Tokens at which compression starts: `COMPRESSION_TRIGGER_RATIO × budget`,
 * never above what a single request can actually carry.
 *
 * Every compression gate must go through this function.
 */
export function resolveCompressionTriggerTokens(input: CompressionTriggerInput): number {
  const safetyTokens = Math.ceil(input.maxContextTokens * 0.05)
  const inputLimit = Math.max(
    1,
    input.maxContextTokens - Math.max(0, input.reserveTokens ?? 0) - safetyTokens
  )
  const budget = resolveContextBudgetTokens(input)
  return Math.max(1, Math.min(Math.floor(budget * COMPRESSION_TRIGGER_RATIO), inputLimit))
}

export interface CompressionBaselineState {
  summary: string
  cutoffTimestamp: number
  throughMessageId?: string
  preservedMessageIds?: string[]
}

export function injectSummaryMessage(
  messages: ChatMessage[],
  summary: string,
  compressedMemoryPrefix: string
): ChatMessage[] {
  // Inject as a user message so internalToPiMessages() can correctly map it
  // (system-role ChatMessages are silently dropped by internalToPiMessages).
  const summaryMessage: ChatMessage = {
    role: 'user',
    content: `${compressedMemoryPrefix}\n${summary}`,
  }

  return [summaryMessage, ...messages]
}

/**
 * Find cutoff timestamp for rebuilding context after compression.
 * We drop all current messages covered by the summary, and keep only messages
 * that arrive after compression.
 */
export function getCompressionCutoffTimestamp(messages: Message[]): number | null {
  const latestTimestamp = messages.reduce<number | null>((max, msg) => {
    if (typeof msg.timestamp !== 'number') return max
    if (max == null || msg.timestamp > max) return msg.timestamp
    return max
  }, null)
  if (latestTimestamp == null) return null
  // Set cutoff strictly after the latest summarized message so the immediate
  // compressed request can be summary-only.
  return latestTimestamp + 1
}

/**
 * Rebuild model input context from compression baseline:
 * [summary] + [messages at/after cutoff].
 */
export function applyCompressionBaseline(
  messages: Message[],
  baseline: CompressionBaselineState,
  _compressedMemoryPrefix: string
): Message[] {
  return projectCompressionHistory(messages, baseline)
}

/** Restore the authoritative checkpoint boundary, independently of its UI timestamp. */
export function restoreCompressionBaseline(messages: Message[]): CompressionBaselineState | null {
  const marker = messages.findLast((message) => message.kind === 'context_summary')
  if (!marker?.content) return null
  return {
    summary: marker.content,
    cutoffTimestamp: marker.compressionBoundary?.cutoffTimestamp ?? marker.timestamp + 1,
    throughMessageId: marker.compressionBoundary?.throughMessageId,
    preservedMessageIds: marker.compressionBoundary?.preservedMessageIds,
  }
}
