import { describe, expect, it, vi } from 'vitest'
import {
  SubagentError,
  SubagentErrorCode,
  type SubagentRuntime,
  type ToolContext,
} from '../tool-types'
import {
  getSubagentStatusDefinition,
  getSubagentStatusExecutor,
  getSubagentTraceDefinition,
  getSubagentTraceExecutor,
  sendMessageToSubagentDefinition,
  spawnSubagentDefinition,
  spawnSubagentExecutor,
} from '../subagent.tool'

function parseJson(result: string): Record<string, unknown> {
  return JSON.parse(result) as Record<string, unknown>
}

function createMockRuntime(): SubagentRuntime {
  return {
    acknowledge: vi.fn().mockResolvedValue(undefined),
    start: vi
      .fn()
      .mockResolvedValue({ agentId: 'subagent_1', status: 'pending', description: 'task' }),
    spawn: vi.fn().mockResolvedValue({
      status: 'completed',
      agentId: 'subagent_1',
      content: 'task done',
    }),
    sendMessage: vi.fn().mockResolvedValue({
      success: true,
      message: 'queued',
      queue_position: 1,
    }),
    stop: vi.fn().mockResolvedValue({
      success: true,
    }),
    stopAll: vi.fn().mockResolvedValue({ stopped: [] }),
    resume: vi.fn().mockResolvedValue({
      status: 'resumed',
      agentId: 'subagent_1',
      resumed_from: null,
      transcript_entries_recovered: 1,
    }),
    getStatus: vi.fn().mockResolvedValue({
      agentId: 'subagent_1',
      status: 'running',
      description: 'task',
      created_at: 1,
      updated_at: 2,
      last_activity_at: 2,
      queue_depth: 0,
    }),
    list: vi.fn().mockResolvedValue({
      agents: [],
      total: 0,
    }),
    getTrace: vi.fn().mockResolvedValue({
      agentId: 'subagent_1',
      executionId: 'attempt-1',
      status: 'failed',
      description: 'task',
      total: 2,
      offset: 0,
      truncated: false,
      messages: [
        { role: 'tool', content: 'src', tool_name: 'ls', tool_call_id: 'call-1' },
        { role: 'assistant', content: null },
      ],
    }),
    shutdown: vi.fn(),
  }
}

describe('subagent tools', () => {
  it('exposes expected tool names', () => {
    expect(spawnSubagentDefinition.function.name).toBe('spawn_subagent')
    expect(sendMessageToSubagentDefinition.function.name).toBe('send_message_to_subagent')
    expect(getSubagentStatusDefinition.function.name).toBe('get_subagent_status')
    expect(getSubagentTraceDefinition.function.name).toBe('get_subagent_trace')
  })

  it('returns runtime unavailable when runtime is missing', async () => {
    const result = await spawnSubagentExecutor({ description: 'task', prompt: 'do it' }, {
      directoryHandle: null,
    } as ToolContext)
    const parsed = parseJson(result)
    expect(parsed.ok).toBe(false)
    expect((parsed.error as { code: string }).code).toBe('SUBAGENT_RUNTIME_UNAVAILABLE')
  })

  it('spawns subagent with runtime', async () => {
    const runtime = createMockRuntime()
    const result = await spawnSubagentExecutor({ description: 'task', prompt: 'do it' }, {
      directoryHandle: null,
      subagentRuntime: runtime,
      currentToolCallId: 'spawn-call-a',
    } as ToolContext)
    const parsed = parseJson(result)
    expect(parsed.ok).toBe(true)
    expect((runtime.start as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1)
    expect((runtime.start as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({
      parentToolCallId: 'spawn-call-a',
    })
  })

  it('exposes an optional timeout_ms in the spawn schema', () => {
    const properties = spawnSubagentDefinition.function.parameters.properties as Record<
      string,
      { type: string }
    >
    expect(properties.timeout_ms).toMatchObject({ type: 'number' })
  })

  it('forwards a valid timeout_ms to runtime.start', async () => {
    const runtime = createMockRuntime()
    await spawnSubagentExecutor({ description: 'task', prompt: 'work', timeout_ms: 3_600_000 }, {
      directoryHandle: null,
      subagentRuntime: runtime,
    } as ToolContext)
    expect((runtime.start as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({
      timeout_ms: 3_600_000,
    })
  })

  it('leaves timeout_ms undefined when omitted', async () => {
    const runtime = createMockRuntime()
    await spawnSubagentExecutor({ description: 'task', prompt: 'work' }, {
      directoryHandle: null,
      subagentRuntime: runtime,
    } as ToolContext)
    expect((runtime.start as ReturnType<typeof vi.fn>).mock.calls[0][0].timeout_ms).toBeUndefined()
  })

  it('rejects a timeout_ms beyond the 1h cap with TIMEOUT_EXCEEDS_MAX', async () => {
    const runtime = createMockRuntime()
    const result = await spawnSubagentExecutor(
      { description: 'task', prompt: 'work', timeout_ms: 3_600_001 },
      { directoryHandle: null, subagentRuntime: runtime } as ToolContext
    )
    const parsed = parseJson(result)
    expect(parsed.ok).toBe(false)
    expect((parsed.error as { code: string }).code).toBe('TIMEOUT_EXCEEDS_MAX')
    expect(runtime.start).not.toHaveBeenCalled()
  })

  it('rejects timeout_ms: 0 with INVALID_INPUT (tool layer never promises an unbounded run)', async () => {
    const runtime = createMockRuntime()
    const result = await spawnSubagentExecutor(
      { description: 'task', prompt: 'work', timeout_ms: 0 },
      { directoryHandle: null, subagentRuntime: runtime } as ToolContext
    )
    const parsed = parseJson(result)
    expect(parsed.ok).toBe(false)
    expect((parsed.error as { code: string }).code).toBe('INVALID_INPUT')
    expect(runtime.start).not.toHaveBeenCalled()
  })

  it('returns an accepted receipt without applying completed-output health detection', async () => {
    const runtime = createMockRuntime()
    const result = parseJson(
      await spawnSubagentExecutor(
        { description: 'task', prompt: 'work' },
        { directoryHandle: null, subagentRuntime: runtime }
      )
    )
    expect(result).toMatchObject({ ok: true, data: { status: 'pending', agentId: 'subagent_1' } })
    expect(result.health).toBeUndefined()
    expect(runtime.spawn).not.toHaveBeenCalled()
  })

  it('maps status query error to TASK_NOT_FOUND', async () => {
    const runtime = createMockRuntime()
    ;(runtime.getStatus as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new SubagentError(SubagentErrorCode.TASK_NOT_FOUND, 'not found')
    )
    const result = await getSubagentStatusExecutor({ agentId: 'missing' }, {
      directoryHandle: null,
      subagentRuntime: runtime,
    } as ToolContext)
    const parsed = parseJson(result)
    expect(parsed.ok).toBe(false)
    expect((parsed.error as { code: string }).code).toBe('TASK_NOT_FOUND')
  })

  it('reads a child trace through the runtime and returns it', async () => {
    const runtime = createMockRuntime()
    const result = await getSubagentTraceExecutor({ agentId: 'subagent_1', limit: 2 }, {
      directoryHandle: null,
      subagentRuntime: runtime,
    } as ToolContext)
    const parsed = parseJson(result)
    expect(parsed.ok).toBe(true)
    expect((runtime.getTrace as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({
      agentId: 'subagent_1',
      limit: 2,
    })
    const data = parsed.data as { messages: Array<{ tool_name?: string }>; status: string }
    expect(data.status).toBe('failed')
    expect(data.messages[0].tool_name).toBe('ls')
  })

  it('returns runtime unavailable for trace reads without a runtime', async () => {
    const result = await getSubagentTraceExecutor({ agentId: 'subagent_1' }, {
      directoryHandle: null,
    } as ToolContext)
    const parsed = parseJson(result)
    expect(parsed.ok).toBe(false)
    expect((parsed.error as { code: string }).code).toBe('SUBAGENT_RUNTIME_UNAVAILABLE')
  })
})
