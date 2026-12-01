// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PendingChangesStrip } from '../PendingChangesStrip'

/**
 * The strip is a single row: it must never grow into a list (that is what the
 * right-hand diff pane is for), it must be invisible when nothing is pending,
 * it must open the pane without writing anything, and apply must stay two-step.
 */

const { getActiveConversation, showDiffPreview, storeState } = vi.hoisted(() => {
  const open = vi.fn()
  return {
    getActiveConversation: vi.fn(),
    showDiffPreview: open,
    storeState: {
      currentPendingCount: 0,
      pendingChanges: null as null | {
        changes: Array<{ path: string; type: string; size?: number }>
        added: number
        modified: number
        deleted: number
      },
      diffPreviewPath: null as string | null,
      refreshPendingChanges: vi.fn(),
      discardPendingPaths: vi.fn(),
      showPreviewPanel: vi.fn(),
      showDiffPreview: open,
      hideDiffPreview: vi.fn(),
    },
  }
})

vi.mock('@/store/conversation-context.store', () => ({
  useConversationContextStore: Object.assign(
    (selector: (s: typeof storeState) => unknown) => selector(storeState),
    { getState: () => storeState },
  ),
  getActiveConversation,
}))

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))

vi.mock('@/i18n', () => ({
  useT: () => (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}))

const changes = {
  changes: [
    { path: 'ui-fold-test/slugify.py', type: 'add', size: 472 },
    { path: 'ui-fold-test/test_slugify.py', type: 'add', size: 594 },
  ],
  added: 2,
  modified: 0,
  deleted: 0,
}

beforeEach(() => {
  getActiveConversation.mockReset()
  showDiffPreview.mockReset()
  storeState.currentPendingCount = 0
  storeState.pendingChanges = null
  storeState.diffPreviewPath = null
})

afterEach(() => cleanup())

describe('PendingChangesStrip', () => {
  it('renders nothing when there are no pending changes', () => {
    const { container } = render(<PendingChangesStrip />)
    expect(container.querySelector('[data-testid="pending-changes-strip"]')).toBeNull()
  })

  it('is a single fixed-height row — it never renders the file list', () => {
    storeState.currentPendingCount = 2
    storeState.pendingChanges = changes
    const { container } = render(<PendingChangesStrip />)

    expect(container.querySelectorAll('li')).toHaveLength(0)
    expect(screen.getByText('conversation.pendingChanges.title:{"count":2}')).toBeTruthy()
    expect(screen.getByText('conversation.pendingChanges.review')).toBeTruthy()
    expect(screen.getByText('conversation.pendingChanges.discard')).toBeTruthy()
    expect(screen.getByText('conversation.pendingChanges.apply')).toBeTruthy()
  })

  it('opens the right-hand diff pane on "view diff" without touching the disk', () => {
    storeState.currentPendingCount = 2
    storeState.pendingChanges = changes
    render(<PendingChangesStrip />)

    fireEvent.click(screen.getByText('conversation.pendingChanges.review'))

    expect(showDiffPreview).toHaveBeenCalledWith('ui-fold-test/slugify.py')
    expect(getActiveConversation).not.toHaveBeenCalled()
  })

  it('closes the pane on a second click (toggle)', () => {
    storeState.currentPendingCount = 2
    storeState.pendingChanges = changes
    storeState.diffPreviewPath = 'ui-fold-test/slugify.py'
    render(<PendingChangesStrip />)

    fireEvent.click(screen.getByText('conversation.pendingChanges.reviewActive'))

    expect(storeState.hideDiffPreview).toHaveBeenCalledTimes(1)
    expect(showDiffPreview).not.toHaveBeenCalled()
  })

  it('arms apply on the first click and writes nothing yet', () => {
    storeState.currentPendingCount = 2
    storeState.pendingChanges = changes
    render(<PendingChangesStrip />)

    fireEvent.click(screen.getByText('conversation.pendingChanges.apply'))

    expect(screen.getByText('conversation.pendingChanges.applyConfirm:{"count":2}')).toBeTruthy()
    expect(getActiveConversation).not.toHaveBeenCalled()
  })
})
