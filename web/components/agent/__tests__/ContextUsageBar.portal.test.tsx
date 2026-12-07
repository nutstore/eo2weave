/**
 * ContextUsageBar popover mounting.
 *
 * Regression: the detail card was an `absolute` child of the ring, so it was
 * clipped by the composer's `overflow-hidden rounded-2xl` container — the card
 * rendered but was invisible below the composer's edge.
 *
 * Contract under test: the popover is portal-rendered to document.body, so it
 * is NOT a descendant of the composer subtree. That is what makes it immune to
 * ancestor overflow clipping, and it is the same approach every other composer
 * dropdown uses (AgentModeSelect, DiskWritePolicySelect, AgentDropdown).
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ContextUsageBar } from '../ContextUsageBar'

vi.mock('@/i18n', () => ({
  useT: () => (key: string) => key,
}))

const usage = {
  usedTokens: 100_200,
  maxTokens: 1_000_000,
  reserveTokens: 2_000,
  usagePercent: 10,
  modelMaxTokens: 1_000_000,
}

describe('ContextUsageBar popover mounting', () => {
  it('renders nothing without usage data', () => {
    const { container } = render(
      <ContextUsageBar contextWindowUsage={null} isProcessing={false} />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('portals the popover to document.body instead of nesting it in the composer', () => {
    // Simulate the real composer: an ancestor that clips overflow.
    render(
      <div data-testid="composer" style={{ overflow: 'hidden' }}>
        <ContextUsageBar contextWindowUsage={usage} isProcessing={false} />
      </div>,
    )

    fireEvent.click(screen.getByRole('button', { name: /contextUsage/ }))

    const popover = screen.getByRole('tooltip')
    const composer = screen.getByTestId('composer')

    // The whole point: an in-tree popover would be clipped by the composer.
    expect(composer.contains(popover)).toBe(false)
    expect(popover.parentElement).toBe(document.body)
    // Fixed positioning is what lets it escape the composer's coordinate space.
    expect(popover.className).toContain('fixed')
  })

  it('shows the percentage and token counts in the popover', () => {
    render(<ContextUsageBar contextWindowUsage={usage} isProcessing={false} />)

    fireEvent.click(screen.getByRole('button', { name: /contextUsage/ }))

    const popover = screen.getByRole('tooltip')
    expect(popover.textContent).toContain('100.2K')
    expect(popover.textContent).toContain('1.0M')
    expect(popover.textContent).toContain('conversation.usage.contextUsage')
  })

  it('toggles on click and closes on Escape', () => {
    render(<ContextUsageBar contextWindowUsage={usage} isProcessing={false} />)
    const trigger = screen.getByRole('button', { name: /contextUsage/ })

    expect(screen.queryByRole('tooltip')).toBeNull()

    fireEvent.click(trigger)
    expect(screen.getByRole('tooltip')).toBeTruthy()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()

    fireEvent.click(trigger)
    fireEvent.click(trigger)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('closes on an outside click', () => {
    render(<ContextUsageBar contextWindowUsage={usage} isProcessing={false} />)
    fireEvent.click(screen.getByRole('button', { name: /contextUsage/ }))
    expect(screen.getByRole('tooltip')).toBeTruthy()

    fireEvent.mouseDown(document.body)

    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})
