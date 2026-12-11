/**
 * Switch Agent Mode Tool - allows the agent to switch between Plan and Act modes.
 *
 * This is a meta-tool: it doesn't modify files, but changes the agent's own execution mode.
 * It is classified as a "read" tool so it's available in both Plan and Act modes —
 * Plan is the only mode that needs it (Plan → Act).
 *
 * Two hard boundaries live in the executor, not in the schema:
 *   - Delegated subagents are refused. They inherit the mode they were spawned
 *     with (a snapshot, see subagent/runtime.ts) and must never change it.
 *   - Every switch asks the user first, in the conversation flow (the same card
 *     as ask_user_question) — no session memory, no yolo, no trusted-source
 *     shortcut can pre-authorize widening the run's safety boundary.
 */

import type { ToolDefinition, ToolExecutor, ToolPromptDoc } from './tool-types'
import type { AgentMode } from '../agent-mode'
import { t } from '@creatorweave/i18n'
import { useI18nStore } from '@/i18n/store'
import {
  getAgentModeForWorkspace,
  setAgentModeForWorkspace,
} from '@/store/workspace-preferences.store'
import { usePageActionSessionStore } from '@/store/page-action-session.store'
import { useYoloModeStore, syncLegacyPageActionYolo } from '@/store/yolo-mode.store'

export const switchAgentModeDefinition: ToolDefinition = {
  type: 'function',
  function: {
    name: 'switch_agent_mode',
    description: [
      'Switch the agent execution mode between Plan (read-only) and Act (full access).',
      'Use this tool when you determine that the current mode is not appropriate for the task at hand.',
      'For example, switch to Act mode when analysis is complete and you need to make file changes,',
      'or switch to Plan mode when you want to do a read-only review before making further changes.',
      '',
      'IMPORTANT: Calling this tool ALREADY asks the user to approve the switch, in the conversation flow, showing the `reason` you passed. Do not ask for the same permission twice with ask_user_question.',
      'Approving the PLAN itself (which files, which approach) is a different question and still belongs in ask_user_question before you call this tool — the switch card only grants the mode change.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['plan', 'act'],
          description: 'The target mode to switch to.',
        },
        reason: {
          type: 'string',
          description:
            'Brief explanation of why the mode switch is needed. This will be shown to the user.',
        },
      },
      required: ['mode', 'reason'],
    },
  },
}

/**
 * Callback type for mode switch events.
 * Called when the agent successfully switches its own mode.
 */
export type OnModeSwitched = (payload: {
  newMode: AgentMode
  previousMode: AgentMode
  reason: string
}) => void

/**
 * Create an executor for switch_agent_mode.
 *
 * The executor reads/writes the mode of the conversation that ISSUED the call
 * (`context.workspaceId`), not whichever conversation is on screen. A loop keeps
 * running while the user browses other conversations, so resolving through the
 * active workspace let an agent switch somebody else's mode.
 */
export function createSwitchModeExecutor(opts?: {
  /** Optional callback when mode is switched */
  onModeSwitched?: OnModeSwitched
}): ToolExecutor {
  return async (args: Record<string, unknown>, context) => {
    const { mode, reason } = args as { mode: AgentMode; reason: string }
    const workspaceId = context?.workspaceId

    // No conversation context: refuse. Falling back to the open tab here would
    // reintroduce exactly the leak this tool now avoids — a run without a
    // workspace (script agent, nested invocation) silently rewriting whichever
    // conversation the user happens to be looking at.
    if (!workspaceId) {
      console.warn('[switch_agent_mode] refused: no conversation context in the tool call')
      return JSON.stringify({
        success: false,
        error: 'switch_agent_mode needs a conversation context; no mode was changed.',
      })
    }

    const currentMode = getAgentModeForWorkspace(workspaceId)

    // Delegated subagents inherit the mode they were spawned with and must
    // never change it. The executor resolves the mode through
    // `context.workspaceId`, which for a subagent is the PARENT conversation —
    // so without this guard a delegated agent could silently widen (or narrow)
    // the boundary of the conversation that spawned it.
    if (context.isSubagent) {
      return JSON.stringify({
        success: false,
        error:
          'switch_agent_mode is not available to delegated subagents. A subagent inherits the mode it was spawned with; only the main agent can switch modes.',
        current_mode: currentMode,
      })
    }

    if (mode === currentMode) {
      return JSON.stringify({
        success: false,
        message: `Already in ${mode} mode. No switch needed.`,
        current_mode: mode,
      })
    }

    // Always ask — in the CONVERSATION FLOW, not in the tool-authorization
    // modal. This is a plan-level decision ("I need write access to do what you
    // asked"), so the user needs the reason and the consequence in the
    // transcript, next to the work it belongs to. Same card as
    // ask_user_question, and it lands inside this tool call's own row because we
    // pass the current toolCallId.
    //
    // No handler (script agent, nested invocation) → treat as declined. Never
    // assume consent the user never gave.
    const question = t(useI18nStore.getState().locale, mode === 'act' ? 'agent.mode.switchQuestionAct' : 'agent.mode.switchQuestionPlan', { reason: reason ?? '' })
    // Bounded wait, same as ask_user_question's clamp: tool-invocation.ts exempts
    // prompt-level tools from the execution timeout, so without this a user who
    // walks away leaves the run blocked forever. A timeout is a decline, never
    // consent.
    const askTimeoutMs = 300_000
    let timeoutId: ReturnType<typeof setTimeout> | undefined
    const timeoutPromise = new Promise<{ answer: string; confirmed: boolean; timed_out: boolean }>((resolve) => {
      timeoutId = setTimeout(
        () => resolve({ answer: 'no', confirmed: false, timed_out: true }),
        askTimeoutMs
      )
    })
    let answer: { answer: string; confirmed: boolean; timed_out: boolean } = {
      answer: 'no',
      confirmed: false,
      timed_out: false,
    }
    try {
      answer = context.askUserQuestion
        ? await Promise.race([
            context.askUserQuestion({
              question,
              type: 'yes_no',
              // Highlight "No": widening the boundary is opt-in, never the default.
              defaultAnswer: 'no',
              signal: context.abortSignal,
              toolCallId: context.currentToolCallId,
            }),
            timeoutPromise,
          ])
        : answer
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId)
      // A timeout settles the race without ever resolving the handler's
      // promise, so the pending registration (and its transcript card) would
      // linger for the rest of the session. Every other exit — answered,
      // skipped, aborted — clears it in its own path.
      if (answer.timed_out && context.currentToolCallId) {
        const { removePendingQuestion } = await import('@/store/pending-question.store')
        removePendingQuestion(workspaceId, context.currentToolCallId)
      }
    }

    // `confirmed` is what separates "the user said no" from "nobody answered"
    // (skip / timeout / abort). Only an explicit yes switches the mode.
    const approved = answer.confirmed && answer.answer.trim().toLowerCase() === 'yes'
    if (!approved) {
      return JSON.stringify({
        success: false,
        error: answer.confirmed
          ? 'The user declined the mode switch; the mode was not changed.'
          : 'Nobody answered the mode-switch request; the mode was not changed.',
        current_mode: currentMode,
        timed_out: answer.timed_out,
        hint: 'Do not retry the same switch. Continue with what the current mode allows, or explain what you would need Act mode for.',
      })
    }

    // YOLO is an explicit user choice. An LLM-initiated mode switch may
    // disable it, but must never preserve or enable it implicitly.
    // PR-4: clears the conversation-scoped yolo across ALL conversations
    // (the safety valve is global — the LLM must never be able to leave any
    // conversation in auto-approve), plus the legacy shim.
    useYoloModeStore.getState().clearAll()
    syncLegacyPageActionYolo(false)
    usePageActionSessionStore.getState().setPageActionYolo(false)

    const previousMode = currentMode

    // Perform the switch for THIS conversation
    setAgentModeForWorkspace(mode, workspaceId)

    // Notify callback (for AgentLoop to update its internal state)
    opts?.onModeSwitched?.({ newMode: mode, previousMode, reason })

    return JSON.stringify({
      success: true,
      message: `Switched from ${previousMode} to ${mode} mode.`,
      reason,
      previous_mode: previousMode,
      current_mode: mode,
      hint:
        mode === 'act'
          ? 'Write tools (write, edit, delete) are now available for use.'
          : 'Only read-only tools are available. Write operations are disabled.',
    })
  }
}

export const switchModePromptDoc: ToolPromptDoc = {
  category: 'meta',
  section: '### Agent Mode Switching',
  lines: [
    '- `switch_agent_mode(mode, reason)` - Switch between Plan (read-only) and Act (full access) modes',
  ],
}
