/**
 * ConversationUsageDialog — the breakdown behind the top bar's usage entry.
 *
 * The dialog replaced a floating corner chip. That chip was
 * `position:absolute; right:16px; top:8px` over the message area and only had
 * room because the centered message column (`mx-auto max-w-3xl`) left a
 * right-hand gutter — in the side panel the column fills the container, so the
 * chip covered the transcript while the scroller ran underneath it.
 *
 * These tests pin what the dialog shows once it is open (the numbers, the
 * unknown-pricing fallback). Placement is the top bar's responsibility now, so
 * there is no placement contract left to assert here.
 */
import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationUsage } from '../useConversationUsage'

const usageRef: { current: ConversationUsage | null } = { current: null }

vi.mock('@/i18n', () => ({ useT: () => (key: string) => key }))
vi.mock('../useConversationUsage', () => ({
  useConversationUsage: () => usageRef.current,
  formatUsageTokens: () => ({ input: '1.2k', output: '800', cache: '0' }),
}))

import { ConversationUsageDialog } from '../ConversationUsageDialog'

function makeUsage(overrides: Partial<ConversationUsage> = {}): ConversationUsage {
  return {
    input: 1200,
    output: 800,
    cache: 0,
    inputCost: 0.01,
    outputCost: 0.02,
    cacheCost: 0,
    unpricedRequests: 0,
    models: ['glm-4.6'],
    totalTokens: 2000,
    totalCost: 0.03,
    modelLabel: 'glm-4.6',
    amountLabel: '¥0.030',
    formatted: {
      input: '¥0.010',
      output: '¥0.020',
      cache: '¥0.000',
      total: '¥0.030',
    },
    ...overrides,
  }
}

function renderDialog() {
  return render(<ConversationUsageDialog open onOpenChange={() => {}} />)
}

describe('ConversationUsageDialog', () => {
  beforeEach(() => {
    usageRef.current = makeUsage()
  })

  it('shows the token counts and per-part costs of the conversation', () => {
    renderDialog()
    expect(screen.getByText('conversation.usageBar.title')).toBeTruthy()
    expect(screen.getByText('conversation.usageBar.input')).toBeTruthy()
    expect(screen.getByText('1.2k')).toBeTruthy()
    expect(screen.getByText('¥0.010')).toBeTruthy()
    expect(screen.getByText('conversation.usageBar.output')).toBeTruthy()
    expect(screen.getByText('¥0.020')).toBeTruthy()
    expect(screen.getByText('conversation.usageBar.cache')).toBeTruthy()
    expect(screen.getByText('¥0.000')).toBeTruthy()
  })

  it('sums the parts into a total and names the model', () => {
    renderDialog()
    expect(screen.getByText('conversation.usageBar.total')).toBeTruthy()
    expect(screen.getByText('¥0.030')).toBeTruthy()
    expect(screen.getByText('conversation.usageBar.modelLine')).toBeTruthy()
    // The numbers come from published pricing, not a bill — the dialog says so.
    expect(screen.getByText('conversation.usageBar.estimateNote')).toBeTruthy()
  })

  it('draws the three-segment stacked bar in token proportions', () => {
    // 1200 input + 800 output + 0 cache over a 2000-token total → 60% / 40%.
    renderDialog()
    expect(screen.getByTestId('usage-segment-input').style.width).toBe('60%')
    expect(screen.getByTestId('usage-segment-output').style.width).toBe('40%')
    // A zero-token part renders no segment at all rather than a 0%-wide sliver.
    expect(screen.queryByTestId('usage-segment-cache')).toBeNull()
  })

  it('adds a cache segment once cached prompt tokens exist', () => {
    usageRef.current = makeUsage({ cache: 2000, totalTokens: 4000 })
    renderDialog()
    expect(screen.getByTestId('usage-segment-input').style.width).toBe('30%')
    expect(screen.getByTestId('usage-segment-output').style.width).toBe('20%')
    expect(screen.getByTestId('usage-segment-cache').style.width).toBe('50%')
  })

  it('renders an em-dash and the no-pricing notice instead of claiming the run was free', () => {
    usageRef.current = makeUsage({
      unpricedRequests: 1,
      totalCost: null,
      amountLabel: null,
      formatted: {
        input: '¥0.010',
        output: '¥0.020',
        cache: '¥0.000',
        total: null,
      },
    })
    renderDialog()
    expect(screen.getByText('—')).toBeTruthy()
    expect(screen.getByText('conversation.usageBar.unknownPricing')).toBeTruthy()
    expect(screen.queryByText('conversation.usageBar.modelLine')).toBeNull()
  })

  it('renders nothing when the conversation has no usage', () => {
    usageRef.current = null
    const { container } = renderDialog()
    expect(container.innerHTML).toBe('')
  })
})
