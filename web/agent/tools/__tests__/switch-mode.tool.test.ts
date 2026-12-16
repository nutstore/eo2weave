import { beforeEach, describe, expect, it, vi } from 'vitest'

const { modeState, pageActionState, askState } = vi.hoisted(() => ({
  modeState: {
    value: 'act' as 'plan' | 'act',
    byWorkspace: {} as Record<string, 'plan' | 'act'>,
  },
  pageActionState: {
    pageActionYolo: true,
    setPageActionYolo(pageActionYolo: boolean) {
      this.pageActionYolo = pageActionYolo
    },
  },
  askState: {
    /** null = no handler registered (script agent / nested invocation). */
    handler: null as null | 'yes' | 'no' | 'skip',
    calls: 0,
  },
}))

vi.mock('@/store/workspace-preferences.store', () => ({
  getCurrentWorkspaceAgentMode: () => modeState.value,
  setCurrentWorkspaceAgentMode: (mode: 'plan' | 'act') => {
    modeState.value = mode
  },
  getAgentModeForWorkspace: (workspaceId: string) => modeState.byWorkspace[workspaceId] ?? 'act',
  setAgentModeForWorkspace: (mode: 'plan' | 'act', workspaceId?: string | null) => {
    if (workspaceId) modeState.byWorkspace[workspaceId] = mode
    else modeState.value = mode
  },
}))

vi.mock('@/store/page-action-session.store', () => ({
  usePageActionSessionStore: {
    getState: () => pageActionState,
  },
}))

// The question text is localized through the i18n package; the assertions only
// care that a question was asked, not about its wording.
vi.mock('@creatorweave/i18n', () => ({
  t: (_locale: string, key: string) => key,
}))
vi.mock('@/i18n/store', () => ({
  useI18nStore: { getState: () => ({ locale: 'en-US' }) },
}))

import { createSwitchModeExecutor, switchAgentModeDefinition } from '../switch-mode.tool'

/** Build a tool context with (or without) the in-flow question handler. */
function makeContext(overrides: Record<string, unknown> = {}) {
  return {
    workspaceId: 'conv-a',
    currentToolCallId: 'call-1',
    askUserQuestion:
      askState.handler === null
        ? undefined
        : async () => {
            askState.calls += 1
            return askState.handler === 'yes'
              ? { answer: 'yes', confirmed: true }
              : askState.handler === 'no'
                ? { answer: 'no', confirmed: true }
                : { answer: 'no', confirmed: false }
          },
    ...overrides,
  } as never
}

describe('switch_agent_mode', () => {
  it('does not tell the model to ask for the same permission twice', () => {
    // The tool asks the user itself. The old description also told the model to
    // run ask_user_question first, so a Plan → Act switch cost two cards.
    const description = switchAgentModeDefinition.function.description ?? ''
    expect(description).toMatch(/ALREADY asks the user to approve the switch/i)
    expect(description).not.toMatch(/first present your plan/i)
  })
  beforeEach(() => {
    pageActionState.pageActionYolo = true
    modeState.byWorkspace = {}
    askState.handler = 'yes'
    askState.calls = 0
  })

  it.each(['plan', 'act'] as const)('turns off YOLO when switching to %s', async (mode) => {
    // A REAL transition: the conversation starts in the opposite mode.
    modeState.byWorkspace = { 'conv-a': mode === 'plan' ? 'act' : 'plan' }

    const result = JSON.parse(
      await createSwitchModeExecutor()({ mode, reason: 'test mode transition' }, makeContext())
    )

    expect(result.success).toBe(true)
    expect(pageActionState.pageActionYolo).toBe(false)
    expect(askState.calls).toBe(1)
  })

  it('refuses to switch anything without a conversation context', async () => {
    // No workspace: the old fallback wrote the OPEN tab's mode, which is the
    // cross-conversation leak this change exists to remove.
    modeState.value = 'plan'
    modeState.byWorkspace = { 'conv-open': 'plan' }

    const result = JSON.parse(
      await createSwitchModeExecutor()({ mode: 'act', reason: 'let me write' }, { askUserQuestion: undefined } as never)
    )

    expect(result.success).toBe(false)
    expect(modeState.value).toBe('plan')
    expect(modeState.byWorkspace['conv-open']).toBe('plan')
    expect(pageActionState.pageActionYolo).toBe(true)
  })

  it('switches the mode of the conversation that called it, not the open one', async () => {
    // Two conversations: A owns the run, B is what the user is looking at.
    modeState.byWorkspace = { 'conv-a': 'act', 'conv-b': 'act' }
    modeState.value = 'act'

    const result = JSON.parse(
      await createSwitchModeExecutor()(
        { mode: 'plan', reason: 'review the plan first' },
        makeContext()
      )
    )

    expect(result.success).toBe(true)
    expect(modeState.byWorkspace['conv-a']).toBe('plan')
    // Switching in A must not relabel the conversation on screen.
    expect(modeState.byWorkspace['conv-b']).toBe('act')
    expect(modeState.value).toBe('act')
  })

  it('does not switch, and does not ask, when the conversation is already in the target mode', async () => {
    modeState.byWorkspace = { 'conv-a': 'act' }

    const result = JSON.parse(
      await createSwitchModeExecutor()(
        { mode: 'act', reason: 'already there' },
        makeContext()
      )
    )

    expect(result.success).toBe(false)
    expect(modeState.byWorkspace['conv-a']).toBe('act')
    // A no-op must stay a no-op: no question card, no YOLO side effect.
    expect(askState.calls).toBe(0)
    expect(pageActionState.pageActionYolo).toBe(true)
  })

  it('leaves the mode untouched when the user answers "no"', async () => {
    modeState.byWorkspace = { 'conv-a': 'plan' }
    askState.handler = 'no'

    const result = JSON.parse(
      await createSwitchModeExecutor()(
        { mode: 'act', reason: 'need to edit files' },
        makeContext()
      )
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain('declined')
    expect(modeState.byWorkspace['conv-a']).toBe('plan')
    // Denial must not touch the safety valve either.
    expect(pageActionState.pageActionYolo).toBe(true)
  })

  it('treats a skipped question as a decline, not as consent', async () => {
    modeState.byWorkspace = { 'conv-a': 'plan' }
    askState.handler = 'skip'

    const result = JSON.parse(
      await createSwitchModeExecutor()(
        { mode: 'act', reason: 'need to edit files' },
        makeContext()
      )
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain('Nobody answered')
    expect(modeState.byWorkspace['conv-a']).toBe('plan')
  })

  it('waits for the user instead of expiring the question', async () => {
    // A question card has no timeout: the user's decision cannot "expire" into
    // an answer they never gave. Advancing past the old 300s bound must leave
    // the call pending, and the answer still lands when it arrives.
    vi.useFakeTimers()
    try {
      modeState.byWorkspace = { 'conv-a': 'plan' }
      let answerIt: ((r: { answer: string; confirmed: boolean }) => void) | undefined
      const pending = createSwitchModeExecutor()(
        { mode: 'act', reason: 'need to edit files' },
        {
          workspaceId: 'conv-a',
          currentToolCallId: 'call-1',
          askUserQuestion: () => new Promise((resolve) => { answerIt = resolve }),
        } as never
      )

      let settled = false
      void pending.then(() => { settled = true })
      await vi.advanceTimersByTimeAsync(3_600_000)
      expect(settled).toBe(false)

      answerIt?.({ answer: 'yes', confirmed: true })
      const result = JSON.parse(await pending)

      expect(result.success).toBe(true)
      expect(modeState.byWorkspace['conv-a']).toBe('act')
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses when no question handler is registered (script agent, nested call)', async () => {
    modeState.byWorkspace = { 'conv-a': 'plan' }
    askState.handler = null

    const result = JSON.parse(
      await createSwitchModeExecutor()(
        { mode: 'act', reason: 'need to edit files' },
        makeContext()
      )
    )

    // Never assume consent the user never gave.
    expect(result.success).toBe(false)
    expect(modeState.byWorkspace['conv-a']).toBe('plan')
  })

  it('refuses delegated subagents — they inherit the mode they were spawned with', async () => {
    // The executor resolves the mode through context.workspaceId, which for a
    // subagent is the PARENT conversation. Without this guard a delegated agent
    // could silently change the boundary of the conversation that spawned it.
    modeState.byWorkspace = { 'conv-a': 'plan' }

    const result = JSON.parse(
      await createSwitchModeExecutor()(
        { mode: 'act', reason: 'subagent wants write access' },
        makeContext({ isSubagent: true })
      )
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain('delegated subagents')
    expect(modeState.byWorkspace['conv-a']).toBe('plan')
    // Refused before the question card: a subagent must never be able to ask the
    // user to widen the parent's boundary.
    expect(askState.calls).toBe(0)
  })
})
