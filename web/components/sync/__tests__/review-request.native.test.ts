import { beforeEach, expect, it, vi } from 'vitest'
import type { FileChange } from '@/opfs/types/opfs-types'

const mocks = vi.hoisted(() => ({
  diff: vi.fn(async (_inputs: unknown, _options: unknown) => ['diff']),
  readFile: vi.fn(async () => ({ source: 'native', content: 'disk-v1' })),
  readOPFS: vi.fn(async () => 'opfs-v2'),
  updateMessages: vi.fn(),
  runAgent: vi.fn(async () => {}),
}))

vi.mock('@/agent/providers/credential-state', () => ({ isCredentialPending: () => false }))
vi.mock('@/agent/message-types', () => ({
  createUserMessage: (content: string) => ({ role: 'user', content }),
}))
vi.mock('@/store/agent.store', () => ({
  useAgentStore: { getState: () => ({ directoryHandle: null }) },
}))
vi.mock('@/store/settings.store', () => ({
  useSettingsStore: {
    getState: () => ({
      hasApiKeyLoaded: true,
      hasApiKey: true,
      providerType: 'openai',
      modelName: 'test',
      maxTokens: 100,
    }),
  },
}))
vi.mock('@/store/conversation.store', () => ({
  useConversationStore: {
    getState: () => ({
      activeConversationId: 'workspace',
      conversations: [{ id: 'workspace', messages: [] }],
      isConversationRunning: () => false,
      updateMessages: mocks.updateMessages,
      runAgent: mocks.runAgent,
    }),
  },
}))
vi.mock('@/store/conversation-context.store', () => ({
  getActiveConversation: async () => ({
    conversationId: 'workspace',
    conversation: {
      getNativeDirectoryHandle: async () => null,
      readFile: mocks.readFile,
    },
  }),
}))
vi.mock('@/opfs', () => ({ isImageFile: () => false, readFileFromOPFS: mocks.readOPFS }))
vi.mock('@/workers/commit-summary-worker-manager', () => ({
  buildCommitSummaryDiffSections: mocks.diff,
}))

import { sendChangeReviewToConversation } from '../review-request'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.readFile.mockResolvedValue({ source: 'native', content: 'disk-v1' })
})

it.each(['modify', 'delete', 'add'] as const)(
  'Native Host %s review uses disk before and OPFS after',
  async (type) => {
    const change: FileChange = { path: 'repo/main.ts', type }
    await sendChangeReviewToConversation([change])
    expect(mocks.diff).toHaveBeenCalledWith(
      [
        {
          path: change.path,
          beforeText: type === 'add' ? '' : 'disk-v1',
          afterText: type === 'delete' ? '' : 'opfs-v2',
        },
      ],
      expect.any(Object)
    )
    if (type === 'add') {
      expect(mocks.readFile).not.toHaveBeenCalled()
    } else {
      expect(mocks.readFile).toHaveBeenCalledWith(change.path, undefined, {
        policy: 'prefer_native',
      })
    }
    if (type === 'delete') {
      expect(mocks.readOPFS).not.toHaveBeenCalled()
    } else {
      expect(mocks.readOPFS).toHaveBeenCalledWith('workspace', change.path)
    }
  }
)

it('does not mistake a fallback OPFS read for the native baseline', async () => {
  mocks.readFile.mockResolvedValue({ source: 'opfs', content: 'opfs-v2' })
  await sendChangeReviewToConversation([{ path: 'repo/main.ts', type: 'modify' }])
  expect(mocks.diff).toHaveBeenCalledWith(
    [{ path: 'repo/main.ts', beforeText: '', afterText: 'opfs-v2' }],
    expect.any(Object)
  )
})

it('continues review without a baseline when the native read fails', async () => {
  mocks.readFile.mockRejectedValue(new Error('Native file unavailable'))
  await sendChangeReviewToConversation([{ path: 'repo/main.ts', type: 'modify' }])
  expect(mocks.diff).toHaveBeenCalledWith(
    [{ path: 'repo/main.ts', beforeText: '', afterText: 'opfs-v2' }],
    expect.any(Object)
  )
})
