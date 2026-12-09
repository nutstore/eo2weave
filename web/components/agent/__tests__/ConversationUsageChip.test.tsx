/**
 * ConversationUsageChip — the wide-viewport cost shortcut over the message
 * area's top-right corner.
 *
 * Scope: PR #458 replaced this chip with a top-bar entry at EVERY width. The
 * overlap it fixed only ever happened in the side panel (< 1024px), so wide
 * viewports lost a placement that still worked. These tests pin the chip's
 * behaviour so the split stays honest: ConversationView mounts it when
 * !isMobile, TopBar's narrow branch mounts the header entry otherwise
 * (asserted in components/layout/__tests__/TopBar.usage-entry.test.tsx).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const usageRef: {
  current: { amountLabel: string | null; formatted: { total: string | null } } | null
} = { current: null }

vi.mock('@/i18n', () => ({
  useT: () => (key: string) => key,
  useLocale: () => ['zh-CN', () => {}],
  LOCALE_LABELS: {},
}))
vi.mock('../useConversationUsage', () => ({
  useConversationUsage: () => usageRef.current,
  formatUsageTokens: () => ({ input: '1.2k', output: '800', cache: '0' }),
}))

/** Shared fake store state (name must start with `mock` for vi.mock hoisting). */
const mockStoreState = { activeConversationId: 'conv-1', conversations: [] as unknown[] }
vi.mock('@/store/conversation.store', () => {
  const hook = (selector: (s: typeof mockStoreState) => unknown) => selector(mockStoreState)
  ;(hook as unknown as { getState: () => typeof mockStoreState }).getState = () => mockStoreState
  return { useConversationStore: hook }
})

/** Captured dialog props from the stub below (name must start with `mock` for vi.mock hoisting). */
const mockDialogCaptured: { current: { open: boolean; conversationId: string | null } | null } = {
  current: null,
}
vi.mock('../ConversationUsageDialog', () => ({
  ConversationUsageDialog: (props: { open: boolean; conversationId: string | null }) => {
    mockDialogCaptured.current = props
    return <div data-testid="usage-dialog" data-open={String(props.open)} />
  },
}))

import { act, fireEvent, render } from '@testing-library/react'
import { ConversationUsageChip } from '../ConversationUsageChip'

function renderChip() {
  return render(<ConversationUsageChip />)
}

const chipButton = (container: HTMLElement) => container.querySelector('[aria-haspopup="dialog"]')

describe('ConversationUsageChip', () => {
  beforeEach(() => {
    usageRef.current = { amountLabel: '~¥0.161', formatted: { total: '¥0.161' } }
    mockDialogCaptured.current = null
    mockStoreState.activeConversationId = 'conv-1'
  })

  it('renders the estimated amount, with no icon', () => {
    const { container } = renderChip()
    const chip = chipButton(container)
    expect(chip).toBeTruthy()
    // The leading "~" is load-bearing: the figure comes from published model
    // pricing, never from a billed amount.
    expect(chip?.textContent).toBe('~¥0.161')
    expect(chip?.querySelector('svg')).toBeNull()
  })

  it('renders nothing while the conversation has no usage', () => {
    usageRef.current = null
    const { container } = renderChip()
    expect(chipButton(container)).toBeNull()
    expect(container.textContent).toBe('')
  })

  it('opens the breakdown for the active conversation', () => {
    const { container } = renderChip()
    fireEvent.click(chipButton(container)!)
    const dialog = container.querySelector('[data-testid="usage-dialog"]')
    expect(dialog?.getAttribute('data-open')).toBe('true')
    expect(mockDialogCaptured.current?.conversationId).toBe('conv-1')
  })

  it('closes when the active conversation switches', () => {
    const view = renderChip()
    fireEvent.click(chipButton(view.container)!)
    expect(mockDialogCaptured.current?.open).toBe(true)

    act(() => {
      mockStoreState.activeConversationId = 'conv-2'
    })
    // The mock store has no pub/sub, so push the new id through a re-render.
    view.rerender(<ConversationUsageChip />)
    // Gated during render, so the very pass that sees the new id already refuses.
    expect(view.container.querySelector('[data-testid="usage-dialog"]')?.getAttribute('data-open')).toBe(
      'false',
    )
  })
})
