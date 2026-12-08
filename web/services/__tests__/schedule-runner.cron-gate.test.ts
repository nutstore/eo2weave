import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Schedule } from '@/services/schedule-storage'

const mocks = vi.hoisted(() => ({
  loadSchedule: vi.fn<() => Promise<Schedule>>(),
  saveSchedule: vi.fn<(s: Schedule) => Promise<void>>(),
  notify: vi.fn<() => Promise<void>>(),
  findConv: vi.fn<() => Promise<{ id: string } | null>>(),
}))

vi.mock('@/agent/agent-loop', () => ({ AgentLoop: class { run = vi.fn() } }))
vi.mock('@/agent/context-manager', () => ({ ContextManager: vi.fn() }))
vi.mock('@/agent/llm/provider-factory', () => ({ createLLMProvider: vi.fn() }))
vi.mock('@/agent/tool-registry', () => ({ getToolRegistry: vi.fn() }))
vi.mock('@/services/schedule-storage', () => ({
  loadSchedule: mocks.loadSchedule,
  saveSchedule: mocks.saveSchedule,
  showScheduleNotification: mocks.notify,
}))
vi.mock('@/services/schedule-run-logger', () => ({ writeRunLog: vi.fn(), truncateForLog: vi.fn() }))
vi.mock('@/store/folder-access.store', () => ({ useFolderAccessStore: { getState: () => ({ records: {} }) } }))
vi.mock('@/opfs', () => ({ getWorkspaceManager: async () => ({ getWorkspace: async () => null }) }))
vi.mock('@/store/conversation.store.sqlite', () => ({ isDirectConversation: () => false }))
vi.mock('@/sqlite/repositories/conversation.repository', () => ({
  getConversationRepository: () => ({ findById: mocks.findConv }),
}))
vi.mock('@/store/conversation.store', () => ({ useConversationStore: { getState: () => ({ conversations: [] }) } }))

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
  it('marks a legacy schedule whose expression no longer parses and skips the run', async () => {
    mocks.loadSchedule.mockResolvedValue(makeSchedule({ schedule: { type: 'cron', expression: '*/15/30' } }))

    await runSchedule('schedule-1')

    expect(mocks.saveSchedule).toHaveBeenCalledTimes(1)
    const saved = mocks.saveSchedule.mock.calls[0][0]
    expect(saved.enabled).toBe(false)
    expect(saved.error).toBe('INVALID_CRON')
  })

  it('lets a schedule with a valid expression proceed past the gate', async () => {
    mocks.loadSchedule.mockResolvedValue(makeSchedule())

    await expect(runSchedule('schedule-1')).resolves.toBeUndefined()
    // Passed the gate: reached the orphan check. Any later write (e.g. an
    // LLM_NOT_AVAILABLE run error from this mock-light environment) is fine,
    // but the gate must never stamp INVALID_CRON.
    expect(mocks.findConv).toHaveBeenCalledWith('chat-1')
    const writtenErrors = mocks.saveSchedule.mock.calls.map(c => c[0].error)
    expect(writtenErrors).not.toContain('INVALID_CRON')
  })

  it('skips the gate on force runs (Run Now after editing)', async () => {
    mocks.loadSchedule.mockResolvedValue(makeSchedule({ schedule: { type: 'cron', expression: '*/15/30' } }))

    // Force runs bypass the gate AND the orphan check, going straight into
    // provider building — resolution with no INVALID_CRON write proves it.
    await expect(runSchedule('schedule-1', { force: true })).resolves.toBeUndefined()
    expect(mocks.findConv).not.toHaveBeenCalled()
    const writtenErrors = mocks.saveSchedule.mock.calls.map(c => c[0].error)
    expect(writtenErrors).not.toContain('INVALID_CRON')
  })
})
