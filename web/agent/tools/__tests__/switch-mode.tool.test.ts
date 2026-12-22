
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
  getAgentModeForWorkspace: (workspaceId: string) =>
    modeState.byWorkspace[workspaceId] ?? 'act',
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

vi.mock('@/store/yolo-mode.store', () => ({
  useYoloModeStore: {
    getState: () => ({
      pageActionYolo: pageActionState.pageActionYolo,
      setPageActionYolo: pageActionState.setPageActionYolo,
    }),
  },
}))

vi.mock('@/agent/tools/ask-user.tool', () => ({
  askUser: vi.fn(async () => {
    askState.calls++
    return askState.handler
  }),
}))

import { switchModeTool } from '../switch-mode.tool'

describe('switchModeTool', () => {
  beforeEach(() => {
    modeState.value = 'act'
    modeState.byWorkspace = {}
    pageActionState.pageActionYolo = true
    askState.handler = null
    askState.calls = 0
  })

  it('switches to plan mode', async () => {
    await switchModeTool.execute({ mode: 'plan' })
    expect(modeState.value).toBe('plan')
  })

  it('switches to act mode', async () => {
    modeState.value = 'plan'
    await switchModeTool.execute({ mode: 'act' })
    expect(modeState.value).toBe('act')
  })

  it('switches mode for a specific workspace', async () => {
    await switchModeTool.execute({ mode: 'plan', workspaceId: 'workspace-1' })
    expect(modeState.byWorkspace['workspace-1']).toBe('plan')
  })
})
