import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getAgentModeForWorkspace,
  getCurrentWorkspaceAgentMode,
  getDiskWritePolicy,
  isConfirmWritePolicy,
  setAgentModeForWorkspace,
  useWorkspacePreferencesStore,
} from '../workspace-preferences.store'
import { useWorkspaceStore } from '../workspace.store'

describe('workspace-preferences.store agent mode isolation', () => {
  beforeEach(() => {
    localStorage.clear()
    useWorkspaceStore.setState({ activeWorkspaceId: null })
    useWorkspacePreferencesStore.setState({
      agentMode: 'act',
      agentModeByWorkspace: {},
      diskWritePolicy: 'confirm',
      diskWritePolicyByWorkspace: {},
    })
  })

  it('isolates agent mode by workspace when switching active workspace', () => {
    useWorkspaceStore.setState({ activeWorkspaceId: 'ws-a' })
    useWorkspacePreferencesStore.getState().setAgentMode('plan')

    expect(getCurrentWorkspaceAgentMode()).toBe('plan')

    useWorkspaceStore.setState({ activeWorkspaceId: 'ws-b' })
    expect(getCurrentWorkspaceAgentMode()).toBe('act')

    useWorkspacePreferencesStore.getState().setAgentMode('act')

    useWorkspaceStore.setState({ activeWorkspaceId: 'ws-a' })
    expect(getCurrentWorkspaceAgentMode()).toBe('plan')
  })

  it('persists independent Agent identities across rehydration', async () => {
    const store = useWorkspacePreferencesStore.getState()
    store.setWorkspaceAgentId('chat-a', 'resource-loop')
    store.setWorkspaceAgentId('chat-b', 'default')
    const persisted = localStorage.getItem('bfosa-workspace-preferences')!
    expect(JSON.parse(persisted).state.agentIdByWorkspace).toMatchObject({
      'chat-a': 'resource-loop',
      'chat-b': 'default',
    })
    useWorkspacePreferencesStore.setState({ agentIdByWorkspace: {} })
    localStorage.setItem('bfosa-workspace-preferences', persisted)
    await useWorkspacePreferencesStore.persist.rehydrate()
    expect(useWorkspacePreferencesStore.getState().agentIdByWorkspace).toMatchObject({
      'chat-a': 'resource-loop',
      'chat-b': 'default',
    })
  })

  it('resolves the mode of a named conversation regardless of the open one', () => {
    useWorkspacePreferencesStore.setState({
      agentMode: 'act',
      agentModeByWorkspace: { 'conv-a': 'plan', 'conv-b': 'act' },
    })

    // The user is looking at conv-b…
    useWorkspaceStore.setState({ activeWorkspaceId: 'conv-b' })
    expect(getCurrentWorkspaceAgentMode()).toBe('act')
    // …but conv-a's run must still resolve conv-a's own mode.
    expect(getAgentModeForWorkspace('conv-a')).toBe('plan')
    expect(getAgentModeForWorkspace('conv-b')).toBe('act')

    // Switching the open conversation must not move either answer.
    useWorkspaceStore.setState({ activeWorkspaceId: 'conv-a' })
    expect(getAgentModeForWorkspace('conv-b')).toBe('act')
    expect(getAgentModeForWorkspace('conv-a')).toBe('plan')

    // No entry / no conversation → the default the UI would show.
    expect(getAgentModeForWorkspace('conv-untouched')).toBe('act')
    expect(getAgentModeForWorkspace(null)).toBe('act')
  })

  it('writes a named conversation without relabelling the open one', () => {
    useWorkspacePreferencesStore.setState({
      agentMode: 'act',
      agentModeByWorkspace: { 'conv-a': 'act', 'conv-b': 'act' },
    })
    useWorkspaceStore.setState({ activeWorkspaceId: 'conv-b' })

    // A run in conv-a switches itself to Plan.
    setAgentModeForWorkspace('plan', 'conv-a')

    expect(getAgentModeForWorkspace('conv-a')).toBe('plan')
    // The open conversation (conv-b) keeps its own mode and its UI mirror.
    expect(getAgentModeForWorkspace('conv-b')).toBe('act')
    expect(useWorkspacePreferencesStore.getState().agentMode).toBe('act')

    // Writing the open conversation does update the mirror.
    setAgentModeForWorkspace('plan', 'conv-b')
    expect(useWorkspacePreferencesStore.getState().agentMode).toBe('plan')
  })

  it('isolates the disk-write policy by workspace', () => {
    useWorkspaceStore.setState({ activeWorkspaceId: 'ws-a' })
    useWorkspacePreferencesStore.getState().setDiskWritePolicy('direct')

    expect(useWorkspacePreferencesStore.getState().diskWritePolicy).toBe('direct')
    expect(useWorkspacePreferencesStore.getState().diskWritePolicyByWorkspace['ws-a']).toBe(
      'direct'
    )

    // A workspace that never chose anything reads as 'confirm' — it must not
    // inherit ws-a's choice.
    useWorkspaceStore.setState({ activeWorkspaceId: 'ws-b' })
    expect(useWorkspacePreferencesStore.getState().diskWritePolicy).toBe('confirm')
    expect(getDiskWritePolicy('ws-b')).toBe('confirm')

    useWorkspacePreferencesStore.getState().setDiskWritePolicy('direct')
    useWorkspaceStore.setState({ activeWorkspaceId: 'ws-a' })

    expect(useWorkspacePreferencesStore.getState().diskWritePolicy).toBe('direct')
    expect(useWorkspacePreferencesStore.getState().diskWritePolicyByWorkspace).toEqual({
      'ws-a': 'direct',
      'ws-b': 'direct',
    })
  })

  it('writes another workspace without relabelling the open one', () => {
    useWorkspaceStore.setState({ activeWorkspaceId: 'ws-a' })
    useWorkspacePreferencesStore.getState().setDiskWritePolicy('confirm')

    useWorkspacePreferencesStore.getState().setDiskWritePolicyForWorkspace('direct', 'ws-b')

    // ws-b is not the open workspace: the mirror (what the composer shows) keeps
    // showing ws-a's answer.
    expect(useWorkspacePreferencesStore.getState().diskWritePolicy).toBe('confirm')
    expect(getDiskWritePolicy('ws-b')).toBe('direct')
    expect(getDiskWritePolicy('ws-a')).toBe('confirm')
  })

  it('treats a missing policy entry as confirm (strict reading)', () => {
    expect(isConfirmWritePolicy('ws-a')).toBe(true)
    expect(getDiskWritePolicy('ws-a')).toBe('confirm')

    useWorkspacePreferencesStore.setState({
      diskWritePolicyByWorkspace: { 'ws-a': 'direct' },
    })
    expect(isConfirmWritePolicy('ws-a')).toBe(false)
    expect(isConfirmWritePolicy('ws-b')).toBe(true)

    // No workspace id = no policy entry to read: strict, regardless of the
    // global mirror — "nobody chose" must never mean "write without asking".
    useWorkspacePreferencesStore.setState({ diskWritePolicy: 'direct' })
    expect(isConfirmWritePolicy(null)).toBe(true)
    expect(isConfirmWritePolicy(undefined)).toBe(true)
    expect(getDiskWritePolicy(null)).toBe('confirm')
  })

  it('migrates the pre-rename boolean into a policy instead of dropping the choice', async () => {
    // v7 stored "autoApplyOnRunComplete" (true = the agent writes without
    // asking). A user who picked "直接写入" before the rename must not silently
    // land back on "每次确认".
    localStorage.setItem(
      'bfosa-workspace-preferences',
      JSON.stringify({
        state: {
          agentMode: 'act',
          agentModeByWorkspace: {},
          autoApplyOnRunComplete: true,
          autoApplyOnRunCompleteByWorkspace: { 'ws-a': true, 'ws-b': false },
        },
        version: 7,
      })
    )

    await useWorkspacePreferencesStore.persist.rehydrate()

    const state = useWorkspacePreferencesStore.getState()
    expect(state.diskWritePolicy).toBe('direct')
    expect(state.diskWritePolicyByWorkspace['ws-a']).toBe('direct')
    expect(state.diskWritePolicyByWorkspace['ws-b']).toBe('confirm')
  })
})

describe('workspace-preferences.store panel sizes rounding', () => {
  beforeEach(() => {
    localStorage.clear()
    useWorkspacePreferencesStore.setState({
      panelSizes: { sidebarWidth: 260, conversationRatio: 50, previewRatio: 38 },
    })
  })

  it('rounds conversation ratio to integer when drag commits a float', () => {
    useWorkspacePreferencesStore.getState().setConversationRatio(52.71828)
    expect(useWorkspacePreferencesStore.getState().panelSizes.conversationRatio).toBe(53)
  })

  it('rounds preview ratio to integer when drag commits a float', () => {
    useWorkspacePreferencesStore.getState().setPreviewRatio(41.3)
    expect(useWorkspacePreferencesStore.getState().panelSizes.previewRatio).toBe(41)
  })

  it('rounds sidebar width to integer and clamps to bounds', () => {
    useWorkspacePreferencesStore.getState().setSidebarWidth(313.6)
    expect(useWorkspacePreferencesStore.getState().panelSizes.sidebarWidth).toBe(314)

    useWorkspacePreferencesStore.getState().setSidebarWidth(999.9)
    expect(useWorkspacePreferencesStore.getState().panelSizes.sidebarWidth).toBe(400)
  })

  it('rounds fractional panel sizes persisted by legacy versions on rehydrate', async () => {
    localStorage.setItem(
      'bfosa-workspace-preferences',
      JSON.stringify({
        state: {
          panelSizes: { sidebarWidth: 277.4, conversationRatio: 51.6, previewRatio: 39.5 },
        },
        version: 6,
      })
    )
    // Re-import a fresh module instance to trigger persist rehydration + migrate
    vi.resetModules()
    const { useWorkspacePreferencesStore: fresh } = await import('../workspace-preferences.store')
    const { panelSizes } = fresh.getState()
    expect(panelSizes.sidebarWidth).toBe(277)
    expect(panelSizes.conversationRatio).toBe(52)
    expect(panelSizes.previewRatio).toBe(40)
  })
})

describe('workspace-preferences.store one-shot open requests', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('does not persist a pending settings open request', () => {
    useWorkspacePreferencesStore.getState().setSettingsOpenRequest(true)
    expect(useWorkspacePreferencesStore.getState().panelState.settingsOpenRequest).toBe(true)

    const persisted = JSON.parse(localStorage.getItem('bfosa-workspace-preferences')!)
    expect(persisted.state.panelState.settingsOpenRequest).toBe(false)
  })

  it('drops a pending settings open request persisted by an older build', async () => {
    localStorage.setItem(
      'bfosa-workspace-preferences',
      JSON.stringify({
        state: { panelState: { settingsOpenRequest: true, sidebarCollapsed: false } },
        version: 6,
      })
    )
    vi.resetModules()
    const { useWorkspacePreferencesStore: fresh } = await import('../workspace-preferences.store')
    expect(fresh.getState().panelState.settingsOpenRequest).toBe(false)
    expect(fresh.getState().panelState.sidebarCollapsed).toBe(false)
  })
})
