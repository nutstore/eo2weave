import { beforeEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  agent: {
    id: 'default',
    name: 'default',
    soul: 'SOUL BODY',
    identity: '',
    agents: '',
    user: '',
    memory: '',
  },
  todayLog: null as string | null,
}))

vi.mock('@/opfs', () => ({
  ProjectManager: {
    create: async () => ({
      getProject: async () => ({
        agentManager: {
          getAgent: async (id: string) => (id === 'default' ? fixture.agent : null),
          readTodayLog: async () => fixture.todayLog,
        },
      }),
    }),
  },
}))

import { createRuntimeContextSources } from '@/agent/context/sources'
import { collectContextSources } from '@/agent/context/journal'

function source(id: string, toolContext: Record<string, unknown>) {
  const input = {
    baseSystemPrompt: 'base',
    messages: [],
    mode: 'act' as const,
    toolContext: { directoryHandle: null, projectId: 'proj-1', ...toolContext },
  }
  return createRuntimeContextSources(() => input).find((item) => item.id === id)!
}

async function entriesOf(id: string, toolContext: Record<string, unknown>) {
  const observations = await collectContextSources([source(id, toolContext)])
  return Object.assign({}, ...observations.map((item) => item.entries)) as { value?: string }
}

function todayPath() {
  const today = new Date()
  const logName = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}.md`
  return `vfs://agents/default/memory/${logName}`
}

beforeEach(() => {
  fixture.agent.memory = ''
  fixture.todayLog = null
})

describe('agent memory reminder', () => {
  it("names today's diary and says it is still unwritten", async () => {
    // The gap must be stated: an absent diary used to publish `{}`, which reads
    // the same as "nothing to say" and never asked for a write.
    const text = (await entriesOf('agent-memory', {})).value!
    expect(text).toContain(todayPath())
    expect(text).toContain('nothing written yet')
    expect(text).toContain('vfs://agents/default/')
    expect(text).toContain('Write at the end of any turn')
  })

  it('reports a diary that already exists instead of asking for it again', async () => {
    fixture.todayLog = '# 2026-12-29\n\n- wrote it\n'
    const text = (await entriesOf('agent-memory', {})).value!
    expect(text).toContain('written (')
    expect(text).not.toContain('nothing written yet')
  })

  it('tells the model to curate MEMORY.md once it has content', async () => {
    // MEMORY.md is re-sent in full on every turn, so appending is not free.
    fixture.agent.memory = 'a'.repeat(12000)
    expect((await entriesOf('agent-memory', {})).value!).toContain('12,000 chars')
  })

  it('offers to start MEMORY.md when it is still empty', async () => {
    expect((await entriesOf('agent-memory', {})).value!).toContain('MEMORY.md is empty')
  })

  it('stays out of the way of delegated members', async () => {
    // A member reports through its final message; the lead owns the diary.
    expect(await collectContextSources([source('agent-memory', { isSubagent: true })])).toEqual([])
  })

  it.each([
    ['a direct chat', { directMode: true }],
    ['a read-only execution', { capabilityClasses: ['read'] }],
    ['an anonymous actor', { currentAgentId: null }],
    ['a vanished actor', { currentAgentId: 'ghost-agent' }],
  ])('publishes nothing in %s', async (_label, toolContext) => {
    // Naming a write the execution cannot perform is how the model burns turns
    // discovering the wall.
    expect(await entriesOf('agent-memory', toolContext)).toEqual({})
  })
})
