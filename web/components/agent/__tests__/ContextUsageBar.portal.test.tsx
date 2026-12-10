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

  it('renders nothing when neither usage nor a model window is known', () => {
    useSettingsStore.setState({ providerType: '' as never, modelName: '' })
    const { container } = render(
      <ContextUsageBar contextWindowUsage={null} isProcessing={false} />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('shows the budget control before the first message', () => {
    // A new conversation has no usage snapshot; the ring must still appear so
    // the budget can be set before sending.
    useSettingsStore.setState({ providerType: 'google' as never, modelName: 'gemini-2.5-pro' })
    render(<ContextUsageBar contextWindowUsage={null} isProcessing={false} />)

    const trigger = screen.getByRole('button', { name: /contextUsage/ })
    expect(trigger.getAttribute('aria-label')).toContain('0%')

    fireEvent.click(trigger)
    const popover = screen.getByRole('dialog')
    expect(popover.querySelector('[role="slider"]')).toBeTruthy()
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
    // (The mocked t() drops interpolated values, so the numbers are asserted on
    // the ring's aria-label, which is built from the same two figures.)
    const popover = screen.getByRole('dialog')
    expect(popover.textContent).toContain('conversation.usage.usedOfBudget')
    expect(popover.textContent).toContain('conversation.usage.contextUsage')
    // The gate is named once, as a value — not as a budget equation.
    expect(popover.textContent).toContain('conversation.usage.triggersAtBudget')
    expect(
      screen.getByRole('button', { name: /contextUsage/ }).getAttribute('aria-label'),
    ).toContain('100.2K / 300K')
  })

  it('offers the tier slider for large windows', () => {
    render(<ContextUsageBar contextWindowUsage={largeWindowUsage} isProcessing={false} />)
    fireEvent.click(screen.getByRole('button', { name: /contextUsage/ }))

    const popover = screen.getByRole('dialog')
    expect(popover.querySelector('[role="slider"]')).toBeTruthy()
    expect(popover.textContent).toContain('conversation.usage.contextBudgetValue')
    expect(popover.textContent).toContain('conversation.usage.contextBudgetDefault')
  })

  it('hides the slider for small windows', () => {
    render(<ContextUsageBar contextWindowUsage={smallWindowUsage} isProcessing={false} />)
    fireEvent.click(screen.getByRole('button', { name: /contextUsage/ }))

    const popover = screen.getByRole('dialog')
    expect(popover.querySelector('[role="slider"]')).toBeNull()
    expect(popover.textContent).toContain('conversation.usage.triggersAtWindow')
    // No tiers: the whole window is the budget.
    expect(
      screen.getByRole('button', { name: /contextUsage/ }).getAttribute('aria-label'),
    ).toContain('40K / 128K')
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
