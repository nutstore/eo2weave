import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Schedule } from '@/services/schedule-storage'

const mocks = vi.hoisted(() => ({
  loadSchedule: vi.fn<() => Promise<Schedule>>(),
  saveSchedule: vi.fn<(s: Schedule) => Promise<void>>(),
  notify: vi.fn<() => Promise<void>>(),
  findConv: vi.fn<() => Promise<{ id: string } | null>>(),
  runLoop: vi.fn<() => Promise<unknown[]>>(),
}))

vi.mock('@/agent/agent-loop', () => ({
  AgentLoop: class {
    run = mocks.runLoop
  },
}))
vi.mock('@/agent/context-manager', () => ({ ContextManager: vi.fn() }))
vi.mock('@/agent/llm/provider-factory', () => ({
  createLLMProvider: vi.fn(() => ({ maxContextTokens: 200_000 })),
}))
vi.mock('@/agent/tool-registry', () => ({ getToolRegistry: vi.fn() }))
vi.mock('@/services/schedule-storage', () => ({
  loadSchedule: mocks.loadSchedule,
  saveSchedule: mocks.saveSchedule,
  showScheduleNotification: mocks.notify,
}))
vi.mock('@/services/schedule-run-logger', () => ({ writeRunLog: vi.fn(), truncateForLog: vi.fn() }))
vi.mock('@/store/folder-access.store', () => ({
  useFolderAccessStore: { getState: () => ({ records: {} }) },
}))
vi.mock('@/opfs', () => ({ getWorkspaceManager: async () => ({ getWorkspace: async () => null }) }))
vi.mock('@/store/conversation.store.sqlite', () => ({ isDirectConversation: () => false }))
vi.mock('@/sqlite/repositories/conversation.repository', () => ({
  getConversationRepository: () => ({ findById: mocks.findConv }),
}))
vi.mock('@/store/conversation.store', () => ({
  useConversationStore: { getState: () => ({ conversations: [] }) },
}))
vi.mock('@/store/settings.store', () => ({
  useSettingsStore: {
    getState: () => ({
      providerType: 'anthropic',
      maxIterations: 30,
      customProviders: [],
      getEffectiveProviderConfig: () => ({
        apiKeyProviderKey: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        modelName: 'claude-sonnet-4-5',
      }),
    }),
  },
}))
// Credential resolution must succeed so the force-run path reaches the agent
// loop — the point of the test is to prove dispatch, not to re-test the
// credential layer.
vi.mock('@/sqlite', () => ({ getApiKeyRepository: () => ({ load: async () => 'test-api-key' }) }))
vi.mock('@/agent/providers/gateway-dispatch-key', () => ({
  resolveDispatchApiKey: async () => ({ ok: true, apiKey: 'test-api-key' }) as const,
}))

import { runSchedule } from '@/services/schedule-runner'

function makeSchedule(overrides: Partial<Schedule> = {}): Schedule {
  return {
    id: 'schedule-1',
    projectId: 'project-1',
    workspaceId: 'chat-1',
    name: 'Nightly report',
    prompt: 'Write a report',
    schedule: { type: 'cron', expression: '0 2 * * *' },
    enabled: true,
    error: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    lastRunAt: null,
    lastRunNumber: 0,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.saveSchedule.mockResolvedValue(undefined)
  mocks.notify.mockResolvedValue(undefined)
  // The bound conversation exists — without the gate the run would proceed
  // into provider building, so a failed gate shows up as extra calls/crash.
  mocks.findConv.mockResolvedValue({ id: 'chat-1' })
})

describe('runSchedule cron re-validation gate', () => {
  it.each(['*/15/30', '*/15/30 * * * *', '*/15/30 * * * * *'])(
    'marks a legacy schedule whose expression no longer parses and skips the run (%s)',
    async (expression) => {
      mocks.loadSchedule.mockResolvedValue(makeSchedule({ schedule: { type: 'cron', expression } }))

      await runSchedule('schedule-1')

      expect(mocks.saveSchedule).toHaveBeenCalledTimes(1)
      const saved = mocks.saveSchedule.mock.calls[0][0]
      expect(saved.enabled).toBe(false)
      expect(saved.error).toBe('INVALID_CRON')
    }
  )

  it('lets a schedule with a valid expression proceed past the gate', async () => {
    mocks.loadSchedule.mockResolvedValue(makeSchedule())

    await expect(runSchedule('schedule-1')).resolves.toBeUndefined()
    // Passed the gate: reached the orphan check. Any later write (e.g. an
    // LLM_NOT_AVAILABLE run error from this mock-light environment) is fine,
    // but the gate must never stamp INVALID_CRON.
    expect(mocks.findConv).toHaveBeenCalledWith('chat-1')
    const writtenErrors = mocks.saveSchedule.mock.calls.map((c) => c[0].error)
    expect(writtenErrors).not.toContain('INVALID_CRON')
  })

  it('runs a force past the cron gate (Run Now after editing), orphan check still applied', async () => {
    mocks.loadSchedule.mockResolvedValue(
      makeSchedule({ schedule: { type: 'cron', expression: '*/15/30' } })
    )
    mocks.runLoop.mockResolvedValue([])

    // Force bypasses the cron gate but NOT the orphan check — the bound
    // conversation must still exist before a run executes. The run completes
    // and advances run metadata — resolution alone proves nothing, so assert
    // the metadata write.
    await expect(runSchedule('schedule-1', { force: true })).resolves.toBeUndefined()
    expect(mocks.findConv).toHaveBeenCalledWith('chat-1')
    expect(mocks.runLoop).toHaveBeenCalled()
    const finalWrite = mocks.saveSchedule.mock.calls.at(-1)![0]
    expect(finalWrite.lastRunNumber).toBe(1)
    expect(finalWrite.lastRunAt).toBeGreaterThan(0)
    const writtenErrors = mocks.saveSchedule.mock.calls.map((c) => c[0].error)
    expect(writtenErrors).not.toContain('INVALID_CRON')
  })

  it('keeps the INVALID_CRON marker through a completed run (no washing away)', async () => {
    mocks.loadSchedule.mockResolvedValue(
      makeSchedule({
        error: 'INVALID_CRON',
        enabled: false,
        schedule: { type: 'cron', expression: '*/15/30' },
      })
    )
    // Force a SUCCESS path: runError stays undefined, so Step 5 exercises the
    // preserve branch (`runError ?? keep-INVALID_CRON`).
    mocks.runLoop.mockResolvedValue([])

    await runSchedule('schedule-1', { force: true })

    const finalWrite = mocks.saveSchedule.mock.calls.at(-1)![0]
    expect(finalWrite.error).toBe('INVALID_CRON')
  })

  it('preserves the enabled state through a run (Run Now must not re-activate a paused schedule)', async () => {
    mocks.loadSchedule.mockResolvedValue(makeSchedule({ enabled: false }))
    mocks.runLoop.mockResolvedValue([])

    await runSchedule('schedule-1', { force: true })

    const finalWrite = mocks.saveSchedule.mock.calls.at(-1)![0]
    expect(finalWrite.enabled).toBe(false)
  })

  it('keeps enabled=true after a scheduled run of an enabled schedule', async () => {
    mocks.loadSchedule.mockResolvedValue(makeSchedule({ enabled: true }))
    mocks.runLoop.mockResolvedValue([])

    await runSchedule('schedule-1')

    const finalWrite = mocks.saveSchedule.mock.calls.at(-1)![0]
    expect(finalWrite.enabled).toBe(true)
  })

  it('notifies when the gate marks a schedule invalid before reconciliation', async () => {
    // A stale extension alarm can reach runSchedule before startup
    // reconciliation processes the schedule. The pause must still be visible:
    // the gate itself delivers the notice, so the later reconcile pass (which
    // skips already-errored schedules) cannot leave the user uninformed.
    const schedule = makeSchedule({
      notification: { onSuccess: false, onFailure: true },
      schedule: { type: 'cron', expression: '*/15/30' },
    })
    mocks.loadSchedule.mockResolvedValue(schedule)

    await runSchedule('schedule-1')

    expect(mocks.notify).toHaveBeenCalledTimes(1)
    const saved = mocks.saveSchedule.mock.calls[0][0]
    expect(saved.error).toBe('INVALID_CRON')
  })

  it('does not notify when the schedule was already marked INVALID_CRON (no duplicate pause)', async () => {
    // Reconciliation may have already marked the schedule and sent the pause
    // notice; a stale alarm hitting the gate afterwards must not send a
    // second notice for the same pause.
    mocks.loadSchedule.mockResolvedValue(
      makeSchedule({
        error: 'INVALID_CRON',
        enabled: true,
        schedule: { type: 'cron', expression: '*/15/30' },
      })
    )

    await runSchedule('schedule-1')

    expect(mocks.notify).not.toHaveBeenCalled()
    // Still re-stamps (idempotent write) and skips the run.
    const saved = mocks.saveSchedule.mock.calls[0][0]
    expect(saved.error).toBe('INVALID_CRON')
  })

  it('gates a parser-valid expression with no occurrence at all (e.g. Feb 30)', async () => {
    // "0 0 30 2 *" parses fine but Feb 30 never exists: a stale alarm must not
    // dispatch a schedule that can never run.
    mocks.loadSchedule.mockResolvedValue(
      makeSchedule({ schedule: { type: 'cron', expression: '0 0 30 2 *' } })
    )

    await runSchedule('schedule-1')

    const saved = mocks.saveSchedule.mock.calls[0][0]
    expect(saved.error).toBe('INVALID_CRON')
    expect(saved.enabled).toBe(false)
  })

  it('keeps a schedule enabled when its expression is valid but beyond the horizon (Feb 29)', async () => {
    // Feb 29 just after a leap day: the next occurrence lies beyond the 2-year
    // planning horizon, but the recurrence is feasible — the gate must NOT
    // disable it.
    mocks.loadSchedule.mockResolvedValue(
      makeSchedule({ schedule: { type: 'cron', expression: '0 0 29 2 *' } })
    )

    await runSchedule('schedule-1')

    // Passed the gate: reached the orphan check, no INVALID_CRON stamp.
    expect(mocks.findConv).toHaveBeenCalledWith('chat-1')
    const writtenErrors = mocks.saveSchedule.mock.calls.map((c) => c[0].error)
    expect(writtenErrors).not.toContain('INVALID_CRON')
  })

  it('skips scheduled dispatch of a MISSED_RUNS schedule (overdue runs stay deferred)', async () => {
    // The heartbeat stamps MISSED_RUNS and defers to the user; a stale
    // extension alarm firing before the next heartbeat re-read must not
    // execute the catch-up run the user never approved.
    mocks.loadSchedule.mockResolvedValue(makeSchedule({ error: 'MISSED_RUNS:3' }))

    await runSchedule('schedule-1')

    expect(mocks.runLoop).not.toHaveBeenCalled()
    expect(mocks.saveSchedule).not.toHaveBeenCalled()
  })

  it('lets a forced run through a MISSED_RUNS marker while preserving the marker', async () => {
    // Run Now is the explicit user decision the marker defers to; the run
    // proceeds but the marker survives (a successful run must not bless the
    // missed window as done).
    mocks.loadSchedule.mockResolvedValue(makeSchedule({ error: 'MISSED_RUNS:3' }))
    mocks.runLoop.mockResolvedValue([])

    await runSchedule('schedule-1', { force: true })

    expect(mocks.runLoop).toHaveBeenCalled()
    const finalWrite = mocks.saveSchedule.mock.calls.at(-1)![0]
    expect(finalWrite.error).toBe('MISSED_RUNS:3')
  })

  it('stops a forced run on a CONV_DELETED schedule (Run Now must not revive an orphan)', async () => {
    // Force bypasses the cron gate but NOT the orphan check: editing cannot
    // re-point a schedule's bound conversation, so a forced run against a
    // deleted conversation has nothing legitimate to execute on.
    mocks.loadSchedule.mockResolvedValue(makeSchedule({ error: 'CONV_DELETED' }))
    mocks.findConv.mockResolvedValue(null)

    await runSchedule('schedule-1', { force: true })

    expect(mocks.runLoop).not.toHaveBeenCalled()
    const saved = mocks.saveSchedule.mock.calls.at(-1)![0]
    expect(saved.enabled).toBe(false)
    expect(saved.error).toBe('CONV_DELETED')
  })

  it('does not notify when the gate fires for a schedule without failure notifications', async () => {
    mocks.loadSchedule.mockResolvedValue(
      makeSchedule({ schedule: { type: 'cron', expression: '*/15/30' } })
    )

    await runSchedule('schedule-1')

    expect(mocks.notify).not.toHaveBeenCalled()
  })
})
