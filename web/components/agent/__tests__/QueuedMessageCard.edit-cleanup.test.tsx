/**
 * QueuedMessageCard — edit-path asset cleanup.
 *
 * Regression (Sourcery finding on PR #402): submitting an edit while the
 * attachment upload is in flight can race the queue entry's removal. The
 * files were already written to OPFS by writePendingAssetsToOPFS; if the
 * entry is gone (resolveQueueIndex() === null) they must be removed again,
 * otherwise they linger as orphans nothing references.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { AssetMeta } from '@/types/asset'
import { QueuedMessageCard } from '../QueuedMessageCard'

const writePendingAssetsToOPFS = vi.fn<(files: unknown) => Promise<AssetMeta[]>>(async () => [])
const removeAssetsFromOPFS = vi.fn<(assets: unknown, conversationId?: string) => Promise<void>>(
  async () => undefined
)

// The queue contents the component reads through resolveQueueIndex();
// each test seeds it before rendering.
let queueEntries: { enqueuedAt: number }[] = []

vi.mock('@/i18n', () => ({ useT: () => (key: string) => key }))

vi.mock('../asset-utils', () => ({
  readAssetBlob: vi.fn(async () => new Blob(['fake-image'], { type: 'image/png' })),
  downloadAssetBlob: vi.fn(async () => undefined),
}))

// Editor stubbed to a button that submits with one new file — the real
// editor's rich-input internals are out of scope here.
vi.mock('../InlineMessageEditor', () => ({
  InlineMessageEditor: ({
    onSubmit,
    submitLabel,
  }: {
    onSubmit: (text: string, files: File[]) => Promise<boolean>
    submitLabel: string
  }) => (
    <button
      type="button"
      onClick={() => void onSubmit('edited text', [new File(['x'], 'new.png')])}
    >
      {submitLabel}
    </button>
  ),
}))

vi.mock('@/services/asset.service', () => ({
  writePendingAssetsToOPFS: (...args: unknown[]) =>
    writePendingAssetsToOPFS(...(args as Parameters<typeof writePendingAssetsToOPFS>)),
  removeAssetsFromOPFS: (...args: unknown[]) =>
    removeAssetsFromOPFS(...(args as Parameters<typeof removeAssetsFromOPFS>)),
}))

vi.mock('@/store/workspace.store', () => ({
  useWorkspaceStore: {
    getState: () => ({
      activeWorkspaceId: 'conv-1',
      switchWorkspace: vi.fn(async () => undefined),
    }),
  },
}))

vi.mock('@/store/conversation-runtime.store', () => ({
  useConversationRuntimeStore: {
    getState: () => ({
      pendingMessageQueues: new Map([['conv-1', queueEntries]]),
    }),
  },
}))

const noop = () => undefined

function makeAsset(overrides: Partial<AssetMeta> = {}): AssetMeta {
  return {
    id: 'a1',
    name: 'photo.png',
    size: 2048,
    mimeType: 'image/png',
    direction: 'upload',
    createdAt: 1700000000000,
    ...overrides,
  }
}

async function submitEdit() {
  const user = userEvent.setup()
  const editBtn = screen.getByTitle('conversation.queue.edit')
  await user.click(editBtn)
  await user.click(await screen.findByRole('button', { name: 'conversation.queue.save' }))
}

describe('QueuedMessageCard edit-path asset cleanup', () => {
  beforeEach(() => {
    writePendingAssetsToOPFS.mockReset()
    writePendingAssetsToOPFS.mockResolvedValue([])
    removeAssetsFromOPFS.mockClear()
    queueEntries = []
  })

  it('removes newly written OPFS assets when the queue entry vanished during upload', async () => {
    const added: AssetMeta[] = [makeAsset({ id: 'new1', name: 'new.png' })]
    writePendingAssetsToOPFS.mockResolvedValue(added)
    const onUpdate = vi.fn()

    render(
      <QueuedMessageCard
        conversationId="conv-1"
        index={0}
        total={1}
        text="original"
        assets={[makeAsset()]}
        mentionAgents={[]}
        enqueuedAt={123}
        onUpdate={onUpdate}
        onRemove={noop}
        onMoveUp={noop}
        onMoveDown={noop}
      />
    )

    await submitEdit()

    await waitFor(() => expect(removeAssetsFromOPFS).toHaveBeenCalledTimes(1))
    expect(removeAssetsFromOPFS.mock.calls[0]?.[0]).toBe(added)
    expect(removeAssetsFromOPFS.mock.calls[0]?.[1]).toBe('conv-1')
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('still applies the edit when the entry remains queued (no cleanup)', async () => {
    queueEntries = [{ enqueuedAt: 123 }]
    const added: AssetMeta[] = [makeAsset({ id: 'new1', name: 'new.png' })]
    writePendingAssetsToOPFS.mockResolvedValue(added)
    const onUpdate = vi.fn()

    render(
      <QueuedMessageCard
        conversationId="conv-1"
        index={0}
        total={1}
        text="original"
        assets={[makeAsset()]}
        mentionAgents={[]}
        enqueuedAt={123}
        onUpdate={onUpdate}
        onRemove={noop}
        onMoveUp={noop}
        onMoveDown={noop}
      />
    )

    await submitEdit()

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1))
    expect(onUpdate.mock.calls[0]?.[1]?.assets).toEqual([makeAsset(), added[0]])
    expect(removeAssetsFromOPFS).not.toHaveBeenCalled()
  })
})
