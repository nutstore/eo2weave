//=============================================================================
// Conversation persistence (SQLite) — extracted from conversation.store.sqlite.ts
//
// Module-private persistence helpers, now exported for the store facade to
// import. Signatures unchanged; this is a pure module-level extraction.
//=============================================================================

import type { Conversation, Message } from '@/agent/message-types'
import { getConversationRepository, getMessageRepository } from '@/sqlite'
import { getAgentModeForWorkspace } from './workspace-preferences.store'

//=============================================================================
// Persistence Functions (SQLite)
//=============================================================================

export const pendingConversationMetaPersists = new Map<string, Promise<void>>()

/**
 * In-flight loadFromDB promise. StrictMode (dev only) double-mounts effects
 * synchronously, and both invocations see `loaded === false` before the first
 * one finishes. Without this guard, the full N-conversation load runs twice
 * on every page refresh in dev — observed 2×5.3s back-to-back. Production
 * builds mount once, so this is a dev-only no-op there.
 */
let inflightLoadFromDB: Promise<void> | null = null

/**
 * Monotonic generation counter for conversation-store loads. A forced retry
 * (`retryLoadFromDB`) can start while an earlier load is still pending; once
 * it does, the earlier run is stale and must not write store state or
 * persisted records when it eventually settles (PR #149 round-6 review,
 * "Stale retries overwrite recovered state"). Every load run claims a
 * generation on entry; only the most recently claimed one may write.
 */
let conversationLoadGeneration = 0

/** Claim a fresh load generation — call once at the start of each load run. */
export function beginConversationLoadGeneration(): number {
  return ++conversationLoadGeneration
}

/** Whether `generation` is still the current (most recently started) run. */
export function isCurrentConversationLoadGeneration(generation: number): boolean {
  return generation === conversationLoadGeneration
}

/**
 * Run `fn` under the module-level inflight guard: while a wrapped load is in
 * flight, subsequent calls receive the same in-flight promise instead of
 * starting a duplicate load. The guard clears when the wrapped promise settles.
 *
 * `force` bypasses the guard: an explicit user retry must be able to start a
 * FRESH load even while the previous one is still pending (e.g. wedged past
 * the sidebar's 15s retry timeout) — reusing the stuck promise would make the
 * Retry button a no-op until the original operation settles on its own
 * (PR #149 round-4 review, "Retry cannot restart stuck load"). The stuck
 * promise keeps running; its `.finally` below simply clears the slot it no
 * longer owns only if it still owns it.
 */
export async function withInflightLoad(
  fn: () => Promise<void>,
  options?: { force?: boolean }
): Promise<void> {
  if (inflightLoadFromDB && !options?.force) return inflightLoadFromDB
  const promise = fn().finally(() => {
    // Only clear the slot if THIS load still owns it — a forced load may
    // have replaced this one while it was still pending.
    if (inflightLoadFromDB === promise) {
      inflightLoadFromDB = null
    }
  })
  inflightLoadFromDB = promise
  return promise
}

/**
 * Test-only: a test that deliberately leaves a load/retry leg hung (e.g. a
 * workspace ensure whose promise never settles) keeps `inflightLoadFromDB`
 * occupied forever — its `.finally` never runs — so the NEXT test's
 * `loadFromDB()` silently receives the stuck promise instead of starting a
 * fresh run, and every assertion about load state reads a load that never
 * happened. Test setups call this between scenarios to release the slot.
 * The abandoned run keeps running in the background; per-run load-generation
 * checks discard its late writes, and its `.finally`'s ownership check leaves
 * the (already null) slot alone when it eventually settles.
 */
export function resetInflightLoadForTests(): void {
  inflightLoadFromDB = null
}

export async function waitForConversationMetaPersist(convId: string): Promise<void> {
  const pending = pendingConversationMetaPersists.get(convId)
  if (pending) {
    await pending
  }
}

//=============================================================================
// Incremental persist baseline
//=============================================================================

/**
 * Last-persisted snapshot per conversation: message id -> (object reference, seq).
 *
 * `doPersist` diffs the incoming full snapshot against this baseline using
 * OBJECT IDENTITY (plus seq), which is sound because conversation messages are
 * immutable-by-convention in the store (all mutations go through immer's
 * `set(produce)`, so any content change produces a new message object), and
 * `reconcileMessageSnapshot`/`attachReasoningDurations` preserve references
 * for unchanged messages. When a baseline exists, a persist writes only the
 * changed rows instead of DELETE + re-INSERTing the entire history (which is
 * O(N) writes per block boundary and O(N²) over a run).
 *
 * A missing baseline simply falls back to the full `replaceAll` path.
 */
interface PersistedMessageEntry {
  ref: Message
  seq: number
}
const lastPersistedMessages = new Map<string, Map<string, PersistedMessageEntry>>()

/**
 * Record `messages` as exactly what the database holds for `convId`.
 * Call right after loading messages from the DB (loadFromDB / setActive), so
 * the first persist after a reload is already incremental.
 */
export function primePersistBaseline(convId: string, messages: Message[]): void {
  const baseline = new Map<string, PersistedMessageEntry>()
  for (let i = 0; i < messages.length; i++) {
    baseline.set(messages[i].id, { ref: messages[i], seq: i })
  }
  lastPersistedMessages.set(convId, baseline)
}

/** Forget the baseline for `convId` — the next persist performs a full rewrite. */
export function invalidatePersistBaseline(convId: string): void {
  lastPersistedMessages.delete(convId)
}

export async function persistNewMessage(
  convId: string,
  message: Message,
  seq: number
): Promise<void> {
  await waitForConversationMetaPersist(convId)
  const msgRepo = getMessageRepository()
  const convRepo = getConversationRepository()
  await msgRepo.insert(convId, message, seq)
  await convRepo.touch(convId)
  // Keep the incremental baseline in sync so the next diff does not re-write this row.
  lastPersistedMessages.get(convId)?.set(message.id, { ref: message, seq })
}

/**
 * Debounced persist scheduler — coalesces rapid fire-and-forget calls into
 * a single database write while guaranteeing immediate flush for final saves.
 *
 * Why: During an agent run, `persistAfterBlockComplete` and `onNotification`
 * can fire many times per second. Each triggers a full DELETE + INSERT in a
 * manual transaction. If two calls overlap, SQLite throws
 * "cannot start a transaction within a transaction".
 *
 * How: We debounce non-critical calls (300 ms window) so only the latest
 * messages snapshot is written. Critical calls (flush=true) skip the timer
 * and execute immediately, chained after any in-flight write.
 */
export const persistSchedulers = new Map<
  string,
  {
    timer: ReturnType<typeof setTimeout> | null
    flushInProgress: Promise<void> | null
    // Resolve function for the currently-pending debounce Promise, so a
    // pre-empting call can settle it immediately instead of leaving it hanging.
    pendingResolve: (() => void) | null
  }
>()

export const PERSIST_DEBOUNCE_MS = 300

export async function doPersist(convId: string, messages: Message[]): Promise<void> {
  await waitForConversationMetaPersist(convId)
  const msgRepo = getMessageRepository()
  const convRepo = getConversationRepository()

  const baseline = lastPersistedMessages.get(convId)
  if (!baseline) {
    // No baseline (first persist after startup / invalidation): full rewrite,
    // then the snapshot taken below becomes the incremental baseline.
    await msgRepo.replaceAll(convId, messages)
  } else {
    // Incremental path: write only new/changed messages, delete removed ids.
    // Ref changes imply content changes (immutable-message convention);
    // seq changes catch reordering after mid-history deletions.
    const upserts: Array<{ message: Message; seq: number }> = []
    const seen = new Set<string>()
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i]
      seen.add(msg.id)
      const prev = baseline.get(msg.id)
      if (!prev || prev.ref !== msg || prev.seq !== i) {
        upserts.push({ message: msg, seq: i })
      }
    }
    const deleteIds: string[] = []
    for (const id of baseline.keys()) {
      if (!seen.has(id)) deleteIds.push(id)
    }
    await msgRepo.applyDiff(convId, upserts, deleteIds)
  }

  // Rebuild the baseline only AFTER a successful write, so a failed persist
  // leaves the old baseline in place and the next attempt re-writes the diff.
  const next = new Map<string, PersistedMessageEntry>()
  for (let i = 0; i < messages.length; i++) {
    next.set(messages[i].id, { ref: messages[i], seq: i })
  }
  lastPersistedMessages.set(convId, next)

  await convRepo.touch(convId)
}

/**
 * Schedule (or immediately execute) a message persist for a conversation.
 *
 * @param flush  `true` = skip debounce, write immediately. Use for final
 *               saves (complete, cancel, user edits). `false` = debounce
 *               to coalesce rapid intermediate writes (block-complete,
 *               notifications).
 */
export function persistMessageReplace(
  convId: string,
  messages: Message[],
  flush: boolean = true
): Promise<void> {
  let entry = persistSchedulers.get(convId)
  if (!entry) {
    entry = { timer: null, flushInProgress: null, pendingResolve: null }
    persistSchedulers.set(convId, entry)
  }

  // Cancel any pending debounced write — settle the old Promise immediately
  // so its caller (which uses .catch() / void) doesn't hang.
  if (entry.timer !== null) {
    clearTimeout(entry.timer)
    entry.timer = null
  }
  if (entry.pendingResolve !== null) {
    entry.pendingResolve() // resolve old debounce Promise harmlessly
    entry.pendingResolve = null
  }

  // Flush: chain immediately after any in-flight write
  if (flush) {
    const prev = entry.flushInProgress?.catch(() => undefined) ?? Promise.resolve()
    const next = prev.then(() => doPersist(convId, messages))
    entry.flushInProgress = next
    void next.then(
      () => {
        if (entry!.flushInProgress === next) entry!.flushInProgress = null
        if (entry!.timer === null && entry!.flushInProgress === null) {
          persistSchedulers.delete(convId)
        }
      },
      () => {
        // A failed final save still blocks eviction until a retry succeeds.
        if (entry!.flushInProgress === next) entry!.flushInProgress = null
      }
    )
    return next
  }

  // Debounce: schedule a write after PERSIST_DEBOUNCE_MS.
  // The returned Promise resolves when the actual write completes (or
  // immediately with void if superseded by a later call).
  let resolveDebounce!: (value: void | PromiseLike<void>) => void
  let rejectDebounce!: (reason?: unknown) => void
  const debouncePromise = new Promise<void>((r, j) => {
    resolveDebounce = r
    rejectDebounce = j
  })

  entry.timer = setTimeout(() => {
    entry!.timer = null
    entry!.pendingResolve = null

    const prev = entry!.flushInProgress?.catch(() => undefined) ?? Promise.resolve()
    const next = prev.then(() => doPersist(convId, messages))
    entry!.flushInProgress = next

    // Settle the debounce Promise once the write settles
    void next.then(
      () => resolveDebounce(),
      (err) => rejectDebounce(err)
    )
    void next.then(
      () => {
        if (entry!.flushInProgress === next) entry!.flushInProgress = null
        if (entry!.timer === null && entry!.flushInProgress === null) {
          persistSchedulers.delete(convId)
        }
      },
      () => {
        if (entry!.flushInProgress === next) entry!.flushInProgress = null
        // Mirror the final-save path above: a failed write keeps the
        // conversation marked as "still saving". Eviction is gated on this
        // map (`hasPendingPersist`), so releasing the guard after a failure
        // would let the recycler unload the only copy of messages that never
        // reached SQLite — a transient write error would become data loss.
      }
    )
  }, PERSIST_DEBOUNCE_MS)

  // Store resolve so a pre-empting flush or newer debounce can settle early
  entry.pendingResolve = resolveDebounce

  return debouncePromise
}

/** Persist only conversation metadata (title, contextUsage, etc.) — no messages */
export async function persistConversationMeta(conversation: Conversation): Promise<void> {
  const repo = getConversationRepository()
  await repo.saveMeta({
    id: conversation.id,
    title: conversation.title,
    titleMode: conversation.titleMode || 'manual',
    contextUsage: conversation.lastContextWindowUsage || null,
    compressedContextSummary: conversation.compressedContextSummary || null,
    compressedContextCutoffTimestamp: conversation.compressedContextCutoffTimestamp ?? null,
    kind: conversation.kind,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
  })
}

/**
 * Persist ONLY the conversation kind via the repository's dedicated
 * kind-transition write. Generic meta saves (persistConversationMeta) snapshot
 * `kind` when the call starts, so a meta save racing a kind change could write
 * the stale kind back after the transition commits — the repository layer now
 * guards against that, and kind changes go exclusively through this path.
 */
export async function persistConversationKind(
  convId: string,
  kind: 'project' | 'direct'
): Promise<void> {
  // Ensure the row exists (createNew's meta INSERT may still be in flight);
  // an UPDATE against a missing row would silently match nothing.
  await waitForConversationMetaPersist(convId)
  const repo = getConversationRepository()
  await repo.updateKind(convId, kind)
}

/** Load all conversation metadata from SQLite (without messages) */
export async function loadConversationsMeta(): Promise<Conversation[]> {
  const repo = getConversationRepository()
  const metas = await repo.findAllMeta()
  // Create Conversation objects with empty messages (loaded on demand)
  return metas.map((meta) => ({
    id: meta.id,
    title: meta.title,
    titleMode: meta.titleMode || 'manual',
    messages: [] as Message[], // Messages loaded lazily when conversation is opened
    messagesLoaded: false, // meta-only: in-memory snapshot must not be trusted for writes
    lastContextWindowUsage: meta.lastContextWindowUsage || null,
    compressedContextSummary: meta.compressedContextSummary || null,
    compressedContextCutoffTimestamp: meta.compressedContextCutoffTimestamp ?? null,
    kind: meta.kind === 'direct' ? 'direct' : undefined,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    status: 'idle' as const,
    streamingContent: '',
    streamingReasoning: '',
    isReasoningStreaming: false,
    completedReasoning: null,
    isContentStreaming: false,
    completedContent: null,
    currentToolCall: null,
    activeToolCalls: [],
    streamingToolArgs: '',
    streamingToolArgsByCallId: {},
    error: null,
    activeRunId: null,
    runEpoch: 0,
    draftAssistant: null,
    contextWindowUsage: meta.lastContextWindowUsage || null,
    mountRefCount: 0,
    compressionConvertCallCount: 0,
    compressionLastSummaryConvertCall: Number.NEGATIVE_INFINITY,
    collectedAssets: [],
    agentMode: getAgentModeForWorkspace(meta.id),
  }))
}

/** Delete a conversation from SQLite */
export async function deleteConversationFromDB(id: string): Promise<void> {
  invalidatePersistBaseline(id)
  const repo = getConversationRepository()
  await repo.delete(id)
}
