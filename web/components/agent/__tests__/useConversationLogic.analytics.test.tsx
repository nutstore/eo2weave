/**
 * Regression tests — `eo2weave_ai_request` / `eo2weave_ai_first_request`
 * reporting lives in `sendMessage`, not in the composer's `handleSend`.
 *
 * It used to sit in handleSend, so every send that called sendMessage directly
 * went uncounted: the WelcomeScreen's first message (the side panel's landing),
 * the 豆瓣 starter questions, 总结网页 and the file-comment send. The reporting
 * moved into sendMessage so a new entry point cannot forget it.
 *
 * Two things must hold:
 *   - a user-initiated send reports, whatever called it;
 *   - an internal resume (iteration-limit continue, error-banner retry) does
 *     NOT — it is not a user request.
 */

import { renderHook, act } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { useConversationLogic } from '@/components/agent/useConversationLogic'
import { useAssetStore } from '@/store/asset.store'
import { useInputDraftStore } from '@/store/input-draft.store'
import { useConversationStore as conversationStoreModule } from '@/store/conversation.store'

const analytics = vi.hoisted(() => ({
  trackOnce: vi.fn(),
  trackOncePerDay: vi.fn(),
}))

vi.mock('@/lib/analytics', () => ({
  track: vi.fn(),
  trackOnce: analytics.trackOnce,
  trackOncePerDay: analytics.trackOncePerDay,
}))

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    loading: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}))

vi.mock('@/i18n', () => ({
  useT: () => (key: string) => key,
}))

vi.mock('@/skills/builtin-slash-exec', () => ({
  assembleBuiltinCommandPrompt: vi.fn(async () => ''),
  matchesBuiltinCommand: vi.fn(() => false),
}))

vi.mock('@/services/asset.service', () => ({
  removeAssetsFromOPFS: vi.fn(async () => undefined),
  writePendingAssetsToOPFS: vi.fn(async () => []),
}))

vi.mock('@/store/workspace.store', () => ({
  useWorkspaceStore: { getState: () => ({ activeWorkspaceId: 'conv-analytics' }) },
}))

vi.mock('@/services/ocr.service', () => ({
  performOcr: vi.fn(async () => ''),
  isOcrCompatibleImage: vi.fn(() => false),
  fileToBase64: vi.fn(async () => 'image-data'),
}))

vi.mock('@/agent/llm/pi-ai-model-resolver', () => ({
  supportsImageInput: vi.fn(() => false),
}))

vi.mock('@/agent/message-types', () => ({
  createUserMessage: vi.fn((content, assets) => ({
    id: 'm',
    role: 'user',
    content,
    assets,
    timestamp: 0,
  })),
}))

vi.mock('@/store/conversation.store', () => {
  const state = {
    activeConversationId: 'conv-analytics' as string | null,
    conversations: [{ id: 'conv-analytics', messages: [], lastContextWindowUsage: null }],
    createNew: vi.fn(),
    setActive: vi.fn(),
    updateMessages: vi.fn(),
    runAgent: vi.fn(async () => undefined),
    deleteAgentLoop: vi.fn(),
    editAndResendUserMessage: vi.fn(),
    regenerateUserMessage: vi.fn(),
    compactConversation: vi.fn(),
    cancelAgent: vi.fn(),
  }
  const useConversationStore = (selector?: (s: typeof state) => unknown) =>
    selector ? selector(state) : state
  ;(useConversationStore as unknown as { getState: () => typeof state }).getState = () => state
  ;(useConversationStore as unknown as { subscribe: ReturnType<typeof vi.fn> }).subscribe = vi.fn()
  return { useConversationStore }
})

vi.mock('@/store/conversation-runtime.store', () => {
  const state = {
    runtimes: new Map(),
    pendingMessageQueues: new Map(),
    suggestedFollowUps: new Map(),
    isConversationRunning: vi.fn(() => false),
    getSuggestedFollowUp: vi.fn(() => ''),
    clearSuggestedFollowUp: vi.fn(),
    mountConversation: vi.fn(),
    unmountConversation: vi.fn(),
    getQueueDepth: vi.fn(() => 0),
    getRunningConversations: vi.fn(() => [] as string[]),
    enqueueMessage: vi.fn(() => ({ enqueued: true })),
  }
  const useConversationRuntimeStore = (selector?: (s: typeof state) => unknown) =>
    selector ? selector(state) : state
  ;(useConversationRuntimeStore as unknown as { getState: () => typeof state }).getState = () =>
    state
  return { useConversationRuntimeStore }
})

const { settingsState } = vi.hoisted(() => ({
  settingsState: {
    hasApiKey: true,
    hasApiKeyLoaded: true,
    enableThinking: false,
    thinkingLevel: 'medium',
    modelName: 'gpt-5.4',
    providerType: 'openai',
    modelCredentialStatus: 'unknown',
    setEnableThinking: vi.fn(),
    setThinkingLevel: vi.fn(),
  },
}))

vi.mock('@/agent/providers/llm-gateway-auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/agent/providers/llm-gateway-auth')>()),
  getGatewayCredentialStatus: () => 'unknown',
}))

vi.mock('@/store/settings.store', () => ({
  useSettingsStore: Object.assign(
    (selector?: (s: typeof settingsState) => unknown) => selector?.(settingsState) ?? {},
    { getState: () => settingsState, subscribe: vi.fn() }
  ),
}))

vi.mock('@/store/workspace-preferences.store', () => ({
  useWorkspacePreferencesStore: Object.assign(
    (selector?: (s: Record<string, unknown>) => unknown) =>
      selector?.({ agentMode: 'act', setAgentMode: vi.fn() }) ?? {},
    { getState: () => ({ agentMode: 'act', setAgentMode: vi.fn() }) }
  ),
}))

vi.mock('@/store/agents.store', () => ({
  useAgentsStore: (selector?: (s: Record<string, unknown>) => unknown) =>
    selector?.({
      agents: [],
      activeAgentId: 'default',
      setActiveAgent: vi.fn(),
      createAgent: vi.fn(),
      deleteAgent: vi.fn(),
    }) ?? {},
}))

vi.mock('@/hooks/useProjectAgentsInit', () => ({
  useProjectAgentsInit: () => undefined,
}))

const CONV_ID = 'conv-analytics'

function seedActiveConversation() {
  const store = conversationStoreModule as unknown as {
    getState: () => {
      activeConversationId: string | null
      conversations: Array<{ id: string; messages: unknown[]; lastContextWindowUsage: null }>
    }
  }
  store.getState().activeConversationId = CONV_ID
  store.getState().conversations = [{ id: CONV_ID, messages: [], lastContextWindowUsage: null }]
}

describe('ai_request reporting from sendMessage', () => {
  beforeEach(() => {
    seedActiveConversation()
    Object.assign(settingsState, {
      hasApiKey: true,
      hasApiKeyLoaded: true,
      modelName: 'gpt-5.4',
      providerType: 'openai',
      modelCredentialStatus: 'unknown',
    })
    analytics.trackOnce.mockClear()
    analytics.trackOncePerDay.mockClear()
    vi.mocked(conversationStoreModule.getState().updateMessages).mockClear()
    useInputDraftStore.setState({ drafts: {} })
    useAssetStore.getState().clearAll()
    useAssetStore.setState({ deferredAssets: {} })
  })

  it('reports both events for a direct sendMessage call (the welcome / starter / summarize path)', async () => {
    const { result } = renderHook(() => useConversationLogic())
    // Bypasses handleSend entirely — exactly what useInitialMessage,
    // handlePickFollowUp and handleSummarizePage do.
    await act(async () => {
      await result.current.sendMessage('hello')
    })
    expect(analytics.trackOnce).toHaveBeenCalledWith('eo2weave_ai_first_request')
    expect(analytics.trackOncePerDay).toHaveBeenCalledWith('eo2weave_ai_request')
  })

  it('reports for the composer path too', async () => {
    const { result } = renderHook(() => useConversationLogic())
    act(() => result.current.setInput('hello'))
    await act(async () => {
      await result.current.handleSend()
    })
    expect(analytics.trackOnce).toHaveBeenCalledWith('eo2weave_ai_first_request')
    expect(analytics.trackOncePerDay).toHaveBeenCalledWith('eo2weave_ai_request')
  })

  it('does NOT report for an internal resume send', async () => {
    const { result } = renderHook(() => useConversationLogic())
    await act(async () => {
      await result.current.sendMessage('继续', { consumePendingAssets: false, isResume: true })
    })
    expect(analytics.trackOnce).not.toHaveBeenCalled()
    expect(analytics.trackOncePerDay).not.toHaveBeenCalled()
  })

  it('does NOT report when the send is rejected (no usable credential)', async () => {
    const { credentialRegistry } = await import('@/agent/providers/credential-state')
    credentialRegistry.commit('openai', { kind: 'missing' })
    Object.assign(settingsState, { hasApiKey: false, modelCredentialStatus: 'unknown' })
    try {
      const { result } = renderHook(() => useConversationLogic())
      await act(async () => {
        await result.current.sendMessage('hello')
      })
      expect(analytics.trackOnce).not.toHaveBeenCalled()
      expect(analytics.trackOncePerDay).not.toHaveBeenCalled()
    } finally {
      credentialRegistry.reset()
    }
  })

  it('reports when the message is queued behind a running conversation', async () => {
    const runtime = await import('@/store/conversation-runtime.store')
    vi.mocked(
      (
        runtime.useConversationRuntimeStore as unknown as {
          getState: () => { isConversationRunning: () => boolean }
        }
      ).getState().isConversationRunning
    ).mockReturnValue(true)
    const { result } = renderHook(() => useConversationLogic())
    await act(async () => {
      await result.current.sendMessage('hello')
    })
    expect(analytics.trackOncePerDay).toHaveBeenCalledWith('eo2weave_ai_request')
  })
})
