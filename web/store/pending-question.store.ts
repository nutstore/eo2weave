/**
 * Pending Question Store — bridges ask_user_question executor (Promise)
 * with the UI (QuestionCard component).
 *
 * Flow:
 * 1. Executor calls context.askUserQuestion() → creates Promise, stores resolver
 * 2. UI (QuestionCard) reads pending question from this store
 * 3. User clicks answer → UI calls resolve() → executor unblocks
 *
 * This is intentionally kept as a simple module-level map (not Zustand)
 * because it's a runtime bridge that shouldn't be persisted.
 */

import type { FileChange } from '@/opfs/types/opfs-types'

export interface PendingQuestion {
  /** The conversation ID this question belongs to */
  conversationId: string
  /** The tool call ID that triggered this question */
  toolCallId: string
  /** The question text */
  question: string
  /** Question type */
  type: 'yes_no' | 'single_choice' | 'multi_choice' | 'free_text'
  /** Options for choice types */
  options?: Array<string | { label: string; description?: string; recommended?: boolean }>
  /** Default answer */
  defaultAnswer?: string
  /** Additional context */
  context?: {
    affected_files?: string[]
    preview?: string
  }
  /**
   * Structured pending changes for a write-consent question (clickable list with
   * a diff viewer). Carried separately from `context` because it is a first-class
   * review surface, not decoration.
   */
  fileChanges?: FileChange[]
  /** Resolve the pending question with the user's answer */
  resolve: (result: { answer: string; confirmed: boolean; timed_out: boolean }) => void
}

/**
 * Map from `${conversationId}::${toolCallId}` to PendingQuestion.
 * Uses composite key because a conversation may have multiple pending questions
 * (though typically only one at a time).
 */
const pendingQuestions = new Map<string, PendingQuestion>()

/**
 * Subscription surface for UI that must react to questions appearing or being
 * answered (e.g. the sidebar's "waiting for you" row state).
 *
 * This stays a plain Map on purpose (see the header) — but a Map is invisible to
 * React, so consumers need an explicit channel. `getPendingConversationIds()`
 * returns a CACHED set: `useSyncExternalStore` re-renders on every new
 * reference, so building a fresh Set per call would loop forever. Same pattern
 * as `credential-state.ts` (one snapshot per epoch).
 */
const listeners = new Set<() => void>()
let epoch = 0
let idsSnapshot: ReadonlySet<string> | null = null
let idsSnapshotEpoch = -1

function notify(): void {
  epoch += 1
  idsSnapshot = null
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch (error) {
      // A broken subscriber must not stop the others or the mutation.
      console.error('[pending-question] listener failed:', error)
    }
  }
}

/** Subscribe to any pending-question change. Returns an unsubscribe function. */
export function subscribePendingQuestions(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Conversation ids that currently have at least one pending question.
 *
 * Reference-stable until the next mutation, so it can be handed straight to
 * `useSyncExternalStore`.
 */
export function getPendingConversationIds(): ReadonlySet<string> {
  if (idsSnapshot && idsSnapshotEpoch === epoch) return idsSnapshot
  const ids = new Set<string>()
  for (const [, question] of pendingQuestions) ids.add(question.conversationId)
  idsSnapshot = ids
  idsSnapshotEpoch = epoch
  return ids
}

function makeKey(conversationId: string, toolCallId: string): string {
  return `${conversationId}::${toolCallId}`
}

/** Register a pending question (called by the executor) */
export function setPendingQuestion(question: PendingQuestion): void {
  pendingQuestions.set(makeKey(question.conversationId, question.toolCallId), question)
  notify()
}

/** Get the pending question for a given tool call (called by UI) */
export function getPendingQuestion(
  conversationId: string,
  toolCallId: string
): PendingQuestion | undefined {
  return pendingQuestions.get(makeKey(conversationId, toolCallId))
}

/** Remove a pending question after it's resolved */
export function removePendingQuestion(conversationId: string, toolCallId: string): void {
  // Only notify on an actual removal: every answer path calls this, including
  // ones where the question was already cleared by a reset.
  if (pendingQuestions.delete(makeKey(conversationId, toolCallId))) notify()
}

/** Get all pending questions for a conversation */
export function getPendingQuestionsForConversation(
  conversationId: string
): PendingQuestion[] {
  const results: PendingQuestion[] = []
  for (const [, q] of pendingQuestions) {
    if (q.conversationId === conversationId) {
      results.push(q)
    }
  }
  return results
}

/** Clear all pending questions for a conversation (e.g. on cancel) */
export function clearPendingQuestions(conversationId: string): void {
  let removed = false
  for (const [key, q] of pendingQuestions) {
    if (q.conversationId === conversationId) {
      // Resolve with cancelled to unblock any waiting executors
      q.resolve({ answer: q.defaultAnswer ?? 'cancelled', confirmed: false, timed_out: false })
      pendingQuestions.delete(key)
      removed = true
    }
  }
  if (removed) notify()
}
