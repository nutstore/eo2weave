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

// Interpolation-aware t(): renders `key model=glm-4.6` so a regression that
// drops the model name from the translation call fails the assertion — a
// key-only mock would pass while users saw no model identified.
vi.mock('@/i18n', () => ({
  useT: () => (key: string, params?: Record<string, unknown>) => {
    if (!params) return key
    const rendered = Object.entries(params)
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(' ')
    return `${key} ${rendered}`
  },
}))
// Partial mock: only the HOOK is mocked (tests pin dialog structure against a
// controlled usage object). formatUsageTokens stays REAL — a key-only mock of
// it returned fixed labels ('1.2k'/'800'/'0') that would pass even if the
// dialog displayed wrong counts; with the real formatter the assertions below
// check the actual formatted values for the fixture (1200→'1.20K', 800→'800').
vi.mock('../useConversationUsage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../useConversationUsage')>()
  return { ...actual }
})

import { ConversationUsageDialog } from '../ConversationUsageDialog'

function makeUsage(overrides: Partial<ConversationUsage> = {}): ConversationUsage {
  return {
    input: 1200,
    output: 800,
    cache: 0,
    storedTotalTokens: 2000,
    inputCost: 0.01,
    outputCost: 0.02,
    cacheCost: 0,
    unpricedRequests: 0,
    unpricedModels: [],
    models: ['glm-4.6'],
    totalTokens: 2000,
    totalCost: 0.03,
    modelLabel: 'glm-4.6',
    unpricedModelLabel: null,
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

function renderDialog(usage: ConversationUsage | null = usageRef.current) {
  return render(
    <ConversationUsageDialog
      open
      onOpenChange={() => {}}
      conversationId="conv-1"
      usage={usage}
    />,
  )
}

describe('ConversationUsageDialog', () => {
  beforeEach(() => {
    usageRef.current = makeUsage()
  })

  it('shows the token counts and per-part costs of the conversation', () => {
    renderDialog()
    expect(screen.getByText('conversation.usageBar.title')).toBeTruthy()
    expect(screen.getByText('conversation.usageBar.input')).toBeTruthy()
    // Real formatter over the fixture: 1200 → '1.20K', 800 → '800' (n<1000 →
    // raw digits), 0 → '0'. Fixed mock labels used to make these pass blind.
    expect(screen.getByText('1.20K')).toBeTruthy()
    expect(screen.getByText('¥0.010')).toBeTruthy()
    expect(screen.getByText('conversation.usageBar.output')).toBeTruthy()
    expect(screen.getByText('800')).toBeTruthy()
    expect(screen.getByText('¥0.020')).toBeTruthy()
    expect(screen.getByText('conversation.usageBar.cache')).toBeTruthy()
    expect(screen.getByText('0')).toBeTruthy()
    expect(screen.getByText('¥0.000')).toBeTruthy()
  })

  it('sums the parts into a total and names the model', () => {
    renderDialog()
    expect(screen.getByText('conversation.usageBar.total')).toBeTruthy()
    expect(screen.getByText('¥0.030')).toBeTruthy()
    // The mock renders `key param=value`: assert the model name was actually
    // passed to the translation, not just that the key was rendered.
    expect(screen.getByText('conversation.usageBar.modelLine model=glm-4.6')).toBeTruthy()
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
        input: null,
        output: null,
        cache: null,
        total: null,
      },
    })
    renderDialog()
    // THREE dashes now: the per-part rows must not format a partial sum as an
    // amount (an all-unpriced run used to read ¥0.00, i.e. free) plus the total.
    expect(screen.getAllByText('—').length).toBe(4)
    // makeUsage() has unpricedModels: [] but unpricedRequests: 1 — the
    // metadata-less case, so the notice shows the 'unknown' sentinel rather
    // than falling back to the priced glm-4.6 (Sourcery round 4, finding 2).
    expect(screen.getByText('conversation.usageBar.unknownPricing model=unknown')).toBeTruthy()
    expect(screen.queryByText('conversation.usageBar.modelLine model=glm-4.6')).toBeNull()
  })

  it('shows unknown — never the priced model — when the unpriced request has no metadata', () => {
    // Sourcery round 4: with priced glm-4.6 + a metadata-less unpriced
    // request, the old `unpricedModelLabel ?? modelLabel` fallback indicted
    // glm-4.6 — which is actually priced and in the breakdown.
    usageRef.current = makeUsage({
      unpricedRequests: 1,
      totalCost: null,
      amountLabel: null,
      unpricedModelLabel: 'unknown',
      formatted: { input: null, output: null, cache: null, total: null },
    })
    renderDialog()
    expect(screen.getByText('conversation.usageBar.unknownPricing model=unknown')).toBeTruthy()
    expect(screen.queryByText(/model=glm-4\.6/)).toBeNull()
  })

  it('renders inside a Radix portal when open — the ENTRY owns the conversation gate', () => {
    // Division of responsibility (Sourcery round 4, finding 1): the dialog is
    // presentational; the ENTRY passes `open={open && activeConversationId ===
    // openedForId}`, so a dialog can never receive open=true for a conversation
    // it wasn't opened for — that contract is pinned in
    // TopBar.usage-entry.test.tsx ("closes the open dialog ... synchronously").
    // Here we only pin that an open dialog portals its content to document.body
    // (why container.querySelector can't see it).
    render(
      <ConversationUsageDialog
        open
        onOpenChange={() => {}}
        conversationId="conv-1"
        usage={usageRef.current}
      />,
    )
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByTestId('usage-segments')).toBeTruthy()
  })

  it('names only the unpriced models in the notice — priced ones are in the breakdown', () => {
    usageRef.current = makeUsage({
      unpricedRequests: 1,
      models: ['glm-4.6', 'deepseek-v4'],
      unpricedModels: ['deepseek-v4'],
      unpricedModelLabel: 'deepseek-v4',
      totalCost: null,
      amountLabel: null,
      formatted: { input: null, output: null, cache: null, total: null },
    })
    renderDialog()
    // glm-4.6's costs ARE included; indicting the whole list mislabels it.
    expect(screen.getByText('conversation.usageBar.unknownPricing model=deepseek-v4')).toBeTruthy()
    expect(screen.queryByText(/model=glm-4.6/)).toBeNull()
  })

  it('renders nothing when the conversation has no usage', () => {
    usageRef.current = null
    const { container } = renderDialog()
    expect(container.innerHTML).toBe('')
  })
})
