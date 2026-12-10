/**
 * ContextUsageBar popover mounting + context-budget control.
 *
 * Regression: the detail card was an `absolute` child of the ring, so it was
 * clipped by the composer's `overflow-hidden rounded-2xl` container — the card
 * rendered but was invisible below the composer's edge.
 *
 * Contract under test: the popover is portal-rendered to document.body, so it
 * is NOT a descendant of the composer subtree. That is what makes it immune to
 * ancestor overflow clipping, and it is the same approach every other composer
 * dropdown uses (AgentModeSelect, DiskWritePolicySelect, AgentDropdown).
 *
 * The popover is a `dialog`, not a `tooltip`: it hosts the context-budget
 * slider, so it must accept pointer events.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ContextUsageBar } from '../ContextUsageBar'
import { useSettingsStore } from '@/store/settings.store'

vi.mock('@/i18n', () => ({
  useT: () => (key: string) => key,
}))

const largeWindowUsage = {
  usedTokens: 100_200,
  maxTokens: 1_000_000,
  reserveTokens: 2_000,
  usagePercent: 10,
  modelMaxTokens: 1_000_000,
}

const smallWindowUsage = {
  usedTokens: 40_000,
  maxTokens: 128_000,
  reserveTokens: 2_000,
  usagePercent: 31,
  modelMaxTokens: 128_000,
}

describe('ContextUsageBar popover mounting', () => {
  beforeEach(() => {
    useSettingsStore.setState({ contextBudgetRatio: null })
  })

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
        <ContextUsageBar contextWindowUsage={largeWindowUsage} isProcessing={false} />
      </div>,
    )

    fireEvent.click(screen.getByRole('button', { name: /contextUsage/ }))

    const popover = screen.getByRole('dialog')
    const composer = screen.getByTestId('composer')

    // The whole point: an in-tree popover would be clipped by the composer.
    expect(composer.contains(popover)).toBe(false)
    expect(popover.parentElement).toBe(document.body)
    // Fixed positioning is what lets it escape the composer's coordinate space.
    expect(popover.className).toContain('fixed')
    // The slider lives inside, so the card must accept pointer events.
    expect(popover.className).toContain('pointer-events-auto')
  })

  it('measures usage against the selected budget, not the raw window', () => {
    render(<ContextUsageBar contextWindowUsage={largeWindowUsage} isProcessing={false} />)

    fireEvent.click(screen.getByRole('button', { name: /contextUsage/ }))

    // Default tier on a 1M window is 300K, so the denominator is 300K.
    const popover = screen.getByRole('dialog')
    expect(popover.textContent).toContain('100.2K / 300.0K')
    expect(popover.textContent).toContain('conversation.usage.contextUsage')
  })

  it('offers the tier slider for large windows', () => {
    render(<ContextUsageBar contextWindowUsage={largeWindowUsage} isProcessing={false} />)
    fireEvent.click(screen.getByRole('button', { name: /contextUsage/ }))

    const popover = screen.getByRole('dialog')
    expect(popover.querySelector('[role="slider"]')).toBeTruthy()
    expect(popover.textContent).toContain('conversation.usage.contextBudget')
    expect(popover.textContent).toContain('conversation.usage.contextBudgetDefault')
  })

  it('hides the slider for small windows', () => {
    render(<ContextUsageBar contextWindowUsage={smallWindowUsage} isProcessing={false} />)
    fireEvent.click(screen.getByRole('button', { name: /contextUsage/ }))

    const popover = screen.getByRole('dialog')
    expect(popover.querySelector('[role="slider"]')).toBeNull()
    expect(popover.textContent).toContain('conversation.usage.contextBudgetSmallModel')
    // No tiers: the whole window is the budget.
    expect(popover.textContent).toContain('40.0K / 128.0K')
  })

  it('toggles on click and closes on Escape', () => {
    render(<ContextUsageBar contextWindowUsage={largeWindowUsage} isProcessing={false} />)
    const trigger = screen.getByRole('button', { name: /contextUsage/ })

    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(trigger)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(trigger)
    fireEvent.click(trigger)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes on an outside click', () => {
    render(<ContextUsageBar contextWindowUsage={largeWindowUsage} isProcessing={false} />)
    fireEvent.click(screen.getByRole('button', { name: /contextUsage/ }))
    expect(screen.getByRole('dialog')).toBeTruthy()

    fireEvent.mouseDown(document.body)

    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
