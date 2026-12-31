import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Schedule } from '@/services/schedule-storage'

const mocks = vi.hoisted(() => ({
  loadSchedule: vi.fn<() => Promise<Schedule>>(),
  saveSchedule: vi.fn<(s: Schedule) => Promise<void>>(),
  notify: vi.fn<() => Promise<void>>(),
  writeRunLog: vi.fn(),
  runLoop: vi.fn<() => Promise<unknown[]>>(),
  loopConfigs: [] as Array<Record<string, unknown>>,
}))

vi.mock('@/agent/agent-loop', () => ({
  AgentLoop: class {
    config: Record<string, unknown>
    constructor(config: Record<string, unknown>) {
      this.config = config
      mocks.loopConfigs.push(config)
    }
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
vi.mock('@/services/schedule-run-logger', () => ({
  writeRunLog: mocks.writeRunLog,
  truncateForLog: (text: string) => text,
}))
vi.mock('@/store/folder-access.store', () => ({
  useFolderAccessStore: { getState: () => ({ records: {} }) },
}))
vi.mock('@/opfs', () => ({ getWorkspaceManager: async () => ({ getWorkspace: async () => null }) }))
vi.mock('@/store/conversation.store.sqlite', () => ({ isDirectConversation: () => false }))
vi.mock('@/sqlite/repositories/conversation.repository', () => ({
  getConversationRepository: () => ({ findById: async () => ({ id: 'chat-1' }) }),
}))
vi.mock('@/store/conversation.store', () => ({
  useConversationStore: {
    getState: () => ({ conversations: [{ id: 'chat-1' }], addMessage: vi.fn() }),
  },
}))
vi.mock('@/store/settings.store', () => ({
  useSettingsStore: {
    getState: () => ({
      providerType: 'opencode-go',
      maxIterations: 30,
      customProviders: [],
      getEffectiveProviderConfig: () => ({
        apiKeyProviderKey: 'opencode-go',
        baseUrl: 'https://opencode.ai/inference/go/openai/v1',
        modelName: 'glm-5.3',
      }),
    }),
  },
}))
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
    name: 'BitCraft patrol',
    prompt: 'Check the market and report',
    schedule: { type: 'cron', expression: '*/30 8-23 * * *' },
    enabled: true,
    error: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    lastRunAt: null,
    lastRunNumber: 0,
    notification: { onSuccess: false, onFailure: true },
    ...overrides,
  }
}

/** Schedule runs do not await real timers: drive the retry backoff manually. */
async function runWithVirtualTimers(scheduleId: string, force = true): Promise<void> {
  const pending = runSchedule(scheduleId, { force })
  await vi.advanceTimersByTimeAsync(60_000)
  await pending
}

function lastSaved(): Schedule {
  return mocks.saveSchedule.mock.calls.at(-1)![0]
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.loopConfigs.length = 0
  mocks.loadSchedule.mockResolvedValue(makeSchedule())
  mocks.saveSchedule.mockResolvedValue(undefined)
  mocks.notify.mockResolvedValue(undefined)
  mocks.writeRunLog.mockResolvedValue('schedule-runs/schedule-1/run.log')
  mocks.runLoop.mockResolvedValue([])
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('scheduled run session routing', () => {
  it('gives the headless loop the bound conversation id as its session', async () => {
    await runWithVirtualTimers('schedule-1')

    // OpenCode Go rejects any request without `x-opencode-session`; the loop
    // session is what pi-core-runner turns into that header.
    expect(mocks.loopConfigs[0].sessionId).toBe('chat-1')
  })
})

describe('scheduled run retry', () => {
  it('retries a failure that happened before any tool executed', async () => {
    mocks.runLoop.mockRejectedValueOnce(new Error('HTTP 400: MissingSessionID'))

    await runWithVirtualTimers('schedule-1')

    expect(mocks.runLoop).toHaveBeenCalledTimes(2)
    expect(lastSaved().error).toBeNull()
    expect(lastSaved().lastRunNumber).toBe(1)
  })

  it('gives up after three attempts and reports the last error', async () => {
    mocks.runLoop.mockRejectedValue(new Error('HTTP 400: MissingSessionID'))

    await runWithVirtualTimers('schedule-1')

    expect(mocks.runLoop).toHaveBeenCalledTimes(3)
    expect(lastSaved().error).toBe('HTTP 400: MissingSessionID')
    expect(mocks.writeRunLog).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'FAILED', error: 'HTTP 400: MissingSessionID' })
    )
  })

  it('never replays a run that already executed a tool', async () => {
    mocks.runLoop.mockImplementation(async () => {
      const config = mocks.loopConfigs.at(-1)!
      ;(config.beforeToolCall as (ctx: unknown) => void)({ toolName: 'bash', args: {} })
      throw new Error('HTTP 400: MissingSessionID')
    })

    await runWithVirtualTimers('schedule-1')

    expect(mocks.runLoop).toHaveBeenCalledTimes(1)
    expect(lastSaved().error).toBe('HTTP 400: MissingSessionID')
  })
})

describe('scheduled failure notice dedup', () => {
  it('notifies on the first failure of a streak', async () => {
    mocks.runLoop.mockRejectedValue(new Error('HTTP 400: MissingSessionID'))

    await runWithVirtualTimers('schedule-1')

    expect(mocks.notify).toHaveBeenCalledTimes(1)
    expect(lastSaved().consecutiveFailures).toBe(1)
  })

  it('stays quiet when the previous run already failed', async () => {
    mocks.loadSchedule.mockResolvedValue(makeSchedule({ consecutiveFailures: 1 }))
    mocks.runLoop.mockRejectedValue(new Error('HTTP 400: MissingSessionID'))

    await runWithVirtualTimers('schedule-1')

    expect(mocks.notify).not.toHaveBeenCalled()
    expect(lastSaved().consecutiveFailures).toBe(2)
  })

  it('resets the streak after a successful run', async () => {
    mocks.loadSchedule.mockResolvedValue(makeSchedule({ consecutiveFailures: 3 }))

    await runWithVirtualTimers('schedule-1')

    expect(lastSaved().consecutiveFailures).toBe(0)
  })
})
