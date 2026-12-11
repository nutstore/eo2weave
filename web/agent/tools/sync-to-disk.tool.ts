/**
 * Sync-to-Disk Tool — agent-initiated flush of pending OPFS changes to the
 * real disk, through the full authorization chain.
 *
 * This is the SAFE counterpart to what exec's auto-flush used to do silently
 * (removed in this PR — see exec.tool.ts): writing to the real disk is a
 * risk-bearing operation, so it must prompt via the policy engine.
 *
 * Guarantees (redesign doc §3.6, as amended by the "authorized deletions"
 * follow-up):
 *   - Policy level 'prompt' → ToolAuthModal every time unless the user picked
 *     "Always allow for this conversation". A flush that includes delete-type
 *     changes uses a DELETION-SPECIFIC description (lists the paths) and its
 *     own memory key (`sync-to-disk:delete`), so a plain write grant can
 *     never silently cover deletions — the modal IS the informed consent,
 *     and the user's approval is honored: deletions ARE applied.
 *   - forceOverwrite is FORCED to false and not exposed to the LLM; conflicting
 *     paths are skipped per-file and reported (second line of defense,
 *     independent from the modal).
 *   - Only this AUTHORIZED channel may apply delete-type changes. Unattended
 *     paths (run-level auto-apply) still exclude them (see
 *     pending-disk-eligibility.ts for the fork).
 *   - Snapshot pipeline is reused (createApprovedSnapshotForPaths → syncToDisk
 *     → markSnapshotAsSynced) so synced — and deleted — files stay
 *     rollback-able (the snapshot captures deleted files' before-content).
 */

import type { ToolDefinition, ToolExecutor, ToolPromptDoc } from './tool-types'
import type { WorkspaceRuntime } from '@/opfs/workspace/workspace-runtime'
import { toolErrorJson, toolOkJson } from './tool-envelope'
import { t } from '@creatorweave/i18n'
import { useI18nStore } from '@/i18n/store'
import { partitionPathsByDiskEligibility } from '@/opfs/workspace/pending-disk-eligibility'
import { useConversationContextStore } from '@/store/conversation-context.store'

const TOOL_NAME = 'sync-to-disk'

/**
 * Cap on the structured file-change list sent to the authorization modal.
 * PendingChange objects are lightweight (no content), but a flush with
 * thousands of entries would bloat the modal payload for little UX gain —
 * the modal itself only renders the first 50 rows anyway.
 */
const AUTH_FILE_CHANGES_LIMIT = 200

export const syncToDiskDefinition: ToolDefinition = {
  type: 'function',
  function: {
    name: TOOL_NAME,
    description:
      'Write your pending changes (from write/edit/delete tools) to the real disk so that subsequent ' +
      'shell commands can see them. Use this when a command result depends on the latest file ' +
      'content. Under the "confirm" write policy every call asks the user (YOLO does not cover this ' +
      'tool there); under the "direct" write policy creates and edits are pre-authorized and never ' +
      'prompt. Prefer ONE call per coherent change set instead of one call per file. PENDING ' +
      'DELETIONS ARE INCLUDED BUT ALWAYS PROMPT: no policy pre-authorizes deleting local files, so ' +
      'the modal lists the doomed paths explicitly (irreversible on disk, rollback-able via ' +
      'snapshots). Never overwrites conflicting disk files — conflicts come back per file so you can ' +
      'decide what to do. Returns the snapshot id of what was written.',
    parameters: {
      type: 'object',
      properties: {
        paths: {
          type: 'array',
          description:
            'Pending change paths to sync (defaults to ALL pending changes, including pending ' +
            'deletions). ' +
            'Examples: ["src/app.ts"] or ["creatorweave/src/a.ts", "creatorweave/src/b.ts"]. ' +
            'Multi-root paths include the root name prefix.',
          items: { type: 'string' },
        },
        summary: {
          type: 'string',
          description:
            'Short human-readable note about WHAT this sync delivers (e.g. "fix homepage ' +
            'redirect"). Appended to the snapshot title shown in the snapshot list, after the ' +
            'mechanical "sync-to-disk (N files)" prefix. Keep it under ~100 characters. ' +
            'Omit only when there is genuinely nothing meaningful to say.',
        },
      },
    },
  },
}

interface SyncToDiskOutcome {
  synced: string[]
  skippedConflicts: string[]
  failed: number
  /** Paths that were attempted and errored — distinct from `unsynced`. */
  failedPaths: string[]
  unsynced: string[]
  complete: boolean
  excludedDeletions: Array<{ path: string; type: 'delete' | 'unknown' }>
  /** Paths in `synced` whose pending change was a deletion (authorized channel only). */
  appliedDeletions: string[]
  snapshotId?: string
}

/**
 * Shared flush implementation (also used by exec's post-execution hint path —
 * actually NOT: exec no longer flushes; this helper is exclusive to this tool).
 * Mirrors the snapshot pipeline of autoApplyCompletedRunChanges.
 */
async function flushPendingToDisk(
  runtime: WorkspaceRuntime,
  requestedPaths: string[] | undefined,
  includeDeletions: boolean,
  summary?: string,
): Promise<SyncToDiskOutcome> {
  const outcome: SyncToDiskOutcome = {
    synced: [],
    skippedConflicts: [],
    failed: 0,
    failedPaths: [],
    unsynced: [],
    complete: true,
    excludedDeletions: [],
    appliedDeletions: [],
  }

  // Filter the requested paths (or all pending) to the disk-eligible set
  // BEFORE passing onlyPaths to syncToDisk (§3.9 constraint 8). On this
  // authorized channel deletions pass through when the user approved a flush
  // containing them; the shared eligibility rule (pending-disk-eligibility.ts)
  // keeps run-level auto-apply deletion-free.
  const requestedSet = requestedPaths?.length ? new Set(requestedPaths) : null
  const allPending = runtime.getPendingChanges()
  const candidatePaths = requestedSet
    ? allPending.filter((c) => requestedSet.has(c.path)).map((c) => c.path)
    : allPending.map((c) => c.path)
  const { eligible, excluded } = partitionPathsByDiskEligibility(
    candidatePaths,
    allPending,
    { includeDeletions },
  )
  for (const e of excluded) {
    // Report deletions always; report not-pending paths only when the caller
    // explicitly asked for them (unrequested extras are just noise).
    if (e.reason === 'delete' || requestedSet?.has(e.path)) {
      outcome.excludedDeletions.push({
        path: e.path,
        type: e.reason === 'delete' ? 'delete' : 'unknown',
      })
    }
  }

  if (eligible.length === 0) {
    return outcome
  }

  // Snapshot FIRST (before/after contents for diff + rollback), mirroring
  // autoApplyCompletedRunChanges.
  //
  // Snapshot title: keep the predictable "sync-to-disk (N files)" prefix — it
  // is the mechanism marker that makes sync-created snapshots recognizable
  // and grep-able in the list (repo-level fallback would otherwise be the
  // generic "Saved N file modifications"). The optional AI summary is APPENDED
  // (not substituted) so the title also says WHAT the sync delivers. Clamped
  // to a sane length; whitespace-only input degrades to the bare prefix.
  const titlePrefix = `sync-to-disk (${eligible.length} file${eligible.length === 1 ? '' : 's'})`
  const trimmedSummary = summary?.trim().slice(0, 160)
  const snapshot = await runtime.createApprovedSnapshotForPaths(
    eligible,
    trimmedSummary ? `${titlePrefix}: ${trimmedSummary}` : titlePrefix,
    null,
    null,
  )

  // Tool layer FORCES forceOverwrite: false — the parameter is not exposed.
  const result = await runtime.syncToDisk(null, eligible, false)

  if (result.conflicts.length > 0) {
    // Per-file conflicts are skipped (workspace-pending.ts semantics); the
    // snapshot remains as a record but conflicting files stay pending for the
    // manual review flow.
    outcome.skippedConflicts = result.conflicts.map((c) => c.path)
  }
  if (result.failed > 0) {
    outcome.failed = result.failed
    outcome.failedPaths = result.failedPaths
  }
  // Successful writes remove their pending entries. Counts alone cannot tell us
  // which path failed, and absence from the conflict list does not mean saved.
  const remaining = new Set(runtime.getPendingChanges().map(change => change.path))
  const completed = eligible.filter(path => !remaining.has(path))
  outcome.synced = completed.length === result.success ? completed : []
  outcome.unsynced = eligible.filter(path => !outcome.synced.includes(path))
  outcome.complete = outcome.unsynced.length === 0 && result.failed === 0 && result.conflicts.length === 0

  // Deletions that actually reached the disk on this authorized flush.
  const pendingByPath = new Map(allPending.map((c) => [c.path, c]))
  outcome.appliedDeletions = outcome.synced.filter(
    (p) => pendingByPath.get(p)?.type === 'delete',
  )

  if (snapshot && outcome.complete) {
    await runtime.markSnapshotAsSynced(snapshot.snapshotId)
  }
  outcome.snapshotId = snapshot?.snapshotId
  return outcome
}

export const syncToDiskExecutor: ToolExecutor = async (args, context) => {
  const requestedPaths = Array.isArray(args.paths)
    ? (args.paths as unknown[]).map((p) => String(p ?? '').trim()).filter(Boolean)
    : undefined

  // Resolve workspace runtime (same pattern as sync-opfs).
  let runtime: WorkspaceRuntime | null = null
  try {
    if (context.workspaceId) {
      const { getWorkspaceManager } = await import('@/opfs')
      const manager = await getWorkspaceManager()
      runtime = (await manager.getWorkspace(context.workspaceId)) ?? null
    }
  } catch {
    runtime = null
  }
  if (!runtime) {
    return toolErrorJson(
      TOOL_NAME,
      'no_workspace',
      'No active workspace available for sync-to-disk.',
      {
        // Redesign §3.6: guide the agent toward the user-side recovery flow
        // instead of a dead end — directory access is granted by the USER.
        hint:
          'No directory is authorized for this conversation yet. Ask the user to authorize a ' +
          'local folder for this conversation first (folder authorization happens through the ' +
          'directory access prompt), then retry sync-to-disk.',
      },
    )
  }

  // Pre-compute scope for the authorization modal BEFORE prompting.
  const pending = runtime.getPendingChanges()
  const requestedSet = requestedPaths?.length ? new Set(requestedPaths) : null
  const eligibleCount = pending.filter(
    (c) =>
      (c.type === 'create' || c.type === 'modify') &&
      (!requestedSet || requestedSet.has(c.path)),
  ).length
  const deletionPaths = pending
    .filter((c) => c.type === 'delete' && (!requestedSet || requestedSet.has(c.path)))
    .map((c) => c.path)

  if (eligibleCount === 0 && deletionPaths.length === 0 && pending.length === 0) {
    return toolOkJson(TOOL_NAME, {
      synced: [],
      message: 'No pending changes to sync.',
    })
  }

  // --- Authorization (prompt level). Regular writes and deletions use
  // DIFFERENT memory keys and descriptions: the modal for a deletion-bearing
  // flush explicitly lists the doomed paths, and "always allow" for writes
  // never covers deletions (and vice versa) — each grant is informed.
  //
  // The disk-write policy answers exactly one question: does this call need the
  // user? "confirm" → yes, every time (policy-engine's explicit-approval gate:
  // no YOLO, no standing grant, no trusted-source shortcut). "direct" → no, this
  // tool IS the pre-authorized commit channel; the agent owns the timing. Both
  // policies still route DELETIONS through the modal — nothing pre-authorizes
  // removing files from the user's disk. Read the policy for THIS conversation
  // (workspaceId === conversation id) so a run elsewhere cannot change it; if
  // the preferences are unavailable, fall back to the strict reading.
  let confirmPolicy = true
  try {
    const { isConfirmWritePolicy } = await import('@/store/workspace-preferences.store')
    confirmPolicy = isConfirmWritePolicy(context.workspaceId)
  } catch (error) {
    // Strict fallback, but never silent: a broken module graph would otherwise
    // degrade every flush to "always ask" with no trace explaining why.
    console.warn('[sync-to-disk] disk-write policy unavailable; requiring approval:', error)
    confirmPolicy = true
  }
  const includeDeletions = deletionPaths.length > 0
  // Structured list for the modal: every eligible change (create/modify AND
  // delete) mapped to FileChange shape so ToolAuthModal can render a
  // clickable list (click → diff preview). FileChange.type uses 'add' for
  // creations; PendingChange.type uses 'create'.
  const eligibleFileChanges = pending
    .filter((c) => !requestedSet || requestedSet.has(c.path))
    .slice(0, AUTH_FILE_CHANGES_LIMIT)
    .map((c) => ({
      type: (c.type === 'create' ? 'add' : c.type) as 'add' | 'modify' | 'delete',
      path: c.path,
      deleteMode: c.deleteMode,
    }))
  // Two independent reasons to ask — and both are also reasons to suppress
  // every shortcut: the policy says "the user commits" (confirm), or this batch
  // DELETES files. A deletion-bearing flush must stay interactive even under
  // "direct write": otherwise YOLO silently turns an approve-each-time disk
  // deletion into an unattended, irreversible one (both the tool description and
  // the settings copy promise that deletions always ask). Anything else in
  // "direct" mode runs without asking at all.
  const requiresExplicitApproval = confirmPolicy || includeDeletions

  // Consent lives in the conversation flow (the same card as ask_user_question),
  // next to the work it belongs to, and it shows the same clickable file list the
  // authorization modal used to. No standing grant is offered: "confirm" means
  // ask every time, and nothing pre-authorizes deleting the user's files.
  let approved = true
  if (requiresExplicitApproval) {
    if (!context.askUserQuestion) {
      // No UI to ask through (script agent, nested invocation): never assume
      // consent the user never gave.
      return toolErrorJson(TOOL_NAME, 'AUTH_DENIED_BY_USER',
        'This flush needs the user\'s approval, but no question handler is available in this context.',
        { retryable: false })
    }
    const question = t(
      useI18nStore.getState().locale,
      includeDeletions ? 'agent.diskWritePolicy.syncQuestionDeletions' : 'agent.diskWritePolicy.syncQuestion',
      { count: eligibleCount },
    )
    // Bounded wait: tool-invocation.ts exempts prompt-level tools from the
    // execution timeout, so the executor owns the bound. A timeout is a decline.
    let timeoutId: ReturnType<typeof setTimeout> | undefined
    const timeoutPromise = new Promise<{ answer: string; confirmed: boolean; timed_out: boolean }>((resolve) => {
      timeoutId = setTimeout(() => resolve({ answer: 'no', confirmed: false, timed_out: true }), 300_000)
    })
    let answer: { answer: string; confirmed: boolean; timed_out: boolean } = {
      answer: 'no',
      confirmed: false,
      timed_out: false,
    }
    try {
      answer = await Promise.race([
        context.askUserQuestion({
          question,
          type: 'yes_no',
          // Highlight "No": writing to the user's disk is opt-in.
          defaultAnswer: 'no',
          context: {
            affected_files: eligibleFileChanges.map((c) => c.path),
          },
          fileChanges: eligibleFileChanges,
          signal: context.abortSignal,
          toolCallId: context.currentToolCallId,
        }),
        timeoutPromise,
      ])
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId)
    }
    // `confirmed` separates "the user said no" from "nobody answered".
    approved = answer.confirmed && answer.answer.trim().toLowerCase() === 'yes'
    if (!approved) {
      return toolErrorJson(TOOL_NAME, 'AUTH_DENIED_BY_USER',
        answer.confirmed
          ? 'The user declined to write these changes to disk.'
          : 'Nobody answered the write request; nothing was written to disk.',
        {
          retryable: false,
          // Under the "confirm" policy the denial is not a hiccup: the user owns
          // the apply step, so point the agent at the real next action instead of
          // letting it retry the same flush.
          hint: confirmPolicy
            ? 'This conversation applies changes manually: the pending changes stay in the review panel for the user to apply. Do not retry the flush; continue with work that does not depend on disk state, or tell the user which files are waiting to be applied.'
            : undefined,
        })
    }
  }
  // Stale-approval guard (executor layer).
  if (context.abortSignal?.aborted) {
    return toolErrorJson(
      TOOL_NAME,
      'AUTH_STALE_APPROVAL',
      'Approval arrived after the run was aborted; not syncing.',
      { retryable: false },
    )
  }

  try {
    const outcome = await flushPendingToDisk(
      runtime,
      requestedPaths?.length ? requestedPaths : undefined,
      includeDeletions,
      typeof args.summary === 'string' ? args.summary : undefined,
    )

    // Refresh the change-review panel (left-side pending list) so synced
    // files disappear immediately — otherwise the UI keeps showing stale
    // entries until some other action triggers a refresh.
    try {
      await useConversationContextStore.getState().refreshPendingChanges(true)
    } catch {
      // Non-fatal: the next refresh cycle will reconcile the list.
    }

    const deletedPending = outcome.excludedDeletions.filter((e) => e.type === 'delete')
    const hints: string[] = []
    if (outcome.appliedDeletions.length > 0) {
      hints.push(
        `${outcome.appliedDeletions.length} deletion(s) were applied to the real disk as part of ` +
          `this authorized sync: ${outcome.appliedDeletions.join(', ')}`,
      )
    }
    if (deletedPending.length > 0) {
      hints.push(
        `${deletedPending.length} delete-type change(s) were NOT synced — deletions require the ` +
          `user's explicit approval of a deletion-bearing flush: ${deletedPending.map((d) => d.path).join(', ')}`,
      )
    }
    if (outcome.skippedConflicts.length > 0) {
      hints.push(
        `${outcome.skippedConflicts.length} path(s) skipped — the disk version changed since the ` +
          `baseline (no force overwrite): ${outcome.skippedConflicts.join(', ')}`,
      )
    }
    if (outcome.failed > 0) {
      hints.push(`${outcome.failed} path(s) failed to write.`)
    }

    if (!outcome.complete) {
      hints.push(`Not all requested changes reached disk. Still unsynced: ${outcome.unsynced.join(', ')}. Do not assume shell commands see these pending changes.`)
    }

    return toolOkJson(
      TOOL_NAME,
      {
        complete: outcome.complete,
        failed_count: outcome.failed,
        failed: outcome.failedPaths,
        unsynced_count: outcome.unsynced.length,
        unsynced: outcome.unsynced,
        synced: outcome.synced,
        synced_count: outcome.synced.length,
        skipped_conflicts: outcome.skippedConflicts,
        excluded_deletions: deletedPending.map((d) => d.path),
        applied_deletions: outcome.appliedDeletions,
        snapshot_id: outcome.snapshotId,
      },
      // Success envelopes have no hint field — advisory notes ride in meta
      // so the LLM still sees the deletions/conflicts explanation.
      { meta: hints.length > 0 ? { hint: hints.join(' ') } : undefined },
    )
  } catch (err) {
    return toolErrorJson(
      TOOL_NAME,
      'sync_failed',
      `Failed to sync pending changes to disk: ${err instanceof Error ? err.message : String(err)}`,
      { retryable: true },
    )
  }
}

export const syncToDiskPromptDoc: ToolPromptDoc = {
  category: 'file-ops',
  section: '### File Sync (OPFS → disk)',
  lines: [
    '- `sync-to-disk(paths?, summary?)` - Commit your pending changes to the real disk. You are the only writer: nothing is committed behind your back at the end of a run, so tell the user what is on disk from what you actually synced, not from what is pending.',
    '- WHEN to call: before a shell command that needs the new content, and once a coherent change set is complete and verified. Prefer ONE call covering that set over one call per file, and pass `summary` (short note about what it delivers — it becomes the snapshot title).',
    '- Policy: under "confirm each time" every call asks the user, even in YOLO — if they decline, leave the changes pending and do not retry. Under "write directly" creates/edits are pre-authorized and never prompt.',
    '- DELETIONS always prompt regardless of policy, and approving applies them (rollback-able via snapshots). Never overwrites conflicting disk files: read the per-file conflict list and decide (adjust the content, or leave that path pending and tell the user).',
  ],
}
