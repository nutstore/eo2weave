/**
 * Tests for CreditShortageBanner — the proactive "即将用尽" card (product
 * prototype 付费 - 购买积分入口) shown while 0 < available_credit <=
 * threshold. The exhausted (0 credit) case is deliberately NOT covered
 * here: the post-failure GATEWAY_INSUFFICIENT_CREDIT card in
 * ConversationView owns it (its copy says the request did not complete).
 */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const settingsState = vi.hoisted(() => ({
  modelCredentialStatus: 'valid' as 'unknown' | 'valid' | 'expired' | 'missing',
}))

vi.mock('@/store/settings.store', () => ({
  useSettingsStore: (selector?: (state: typeof settingsState) => unknown) =>
    selector ? selector(settingsState) : settingsState,
}))

const prefsState = vi.hoisted(() => ({
  settingsOpenRequest: false,
  setSettingsOpenRequest: vi.fn((open: boolean) => {
    prefsState.settingsOpenRequest = open
  }),
}))

vi.mock('@/store/workspace-preferences.store', () => ({
  useWorkspacePreferencesStore: Object.assign(
    (selector?: (state: typeof prefsState) => unknown) =>
      selector ? selector(prefsState) : prefsState,
    { getState: () => prefsState },
  ),
}))

const gatewayMock = vi.hoisted(() => ({
  fetchGatewayRateLimits: vi.fn(),
  isLLMGatewayConfigured: vi.fn(() => true),
  hasStoredTokens: vi.fn(() => true),
}))

vi.mock('@/agent/providers/llm-gateway-provider', () => gatewayMock)

import { CreditShortageBanner } from '../CreditShortageBanner'

const t = (key: string, params?: Record<string, string | number>) => {
  const table: Record<string, string> = {
    'conversation.creditShortage.title': 'Nutstore AI credits are running low',
    'conversation.creditShortage.desc': 'Your remaining credits are low. Check your credit balance soon to avoid interruptions.',
    'conversation.creditShortage.cta': 'View details',
    'conversation.creditShortage.reopen': 'Credit notice',
    'conversation.creditShortage.dismiss': 'Dismiss the notice',
  }
  let out = table[key] ?? key
  if (params) {
    for (const [k, v] of Object.entries(params)) out = out.replace(`{${k}}`, String(v))
  }
  return out
}

async function renderBanner() {
  render(<CreditShortageBanner t={t} dismissed={false} onDismiss={vi.fn()} onReopen={vi.fn()} />)
  // Wait for the async balance query to settle into either state.
  await waitFor(() => {
    const hasCard = screen.queryByText('Nutstore AI credits are running low') !== null
    const hasReopen = screen.queryByText('Credit notice') !== null
    expect(hasCard || hasReopen).toBe(true)
  })
}

describe('CreditShortageBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    gatewayMock.isLLMGatewayConfigured.mockReturnValue(true)
    gatewayMock.hasStoredTokens.mockReturnValue(true)
    settingsState.modelCredentialStatus = 'valid'
    prefsState.settingsOpenRequest = false
  })

  it('shows the card when the balance is positive but at/below the threshold', async () => {
    gatewayMock.fetchGatewayRateLimits.mockResolvedValue({ available_credit: 12 })
    await renderBanner()

    expect(screen.getByText('Nutstore AI credits are running low')).toBeTruthy()
    expect(screen.getByText('View details')).toBeTruthy()
  })

  it('stays hidden above the threshold', async () => {
    gatewayMock.fetchGatewayRateLimits.mockResolvedValue({ available_credit: 450 })
    render(<CreditShortageBanner t={t} dismissed={false} onDismiss={vi.fn()} onReopen={vi.fn()} />)
    await waitFor(() => {
      expect(gatewayMock.fetchGatewayRateLimits).toHaveBeenCalled()
    })
    // Balance healthy → neither card nor reopen button.
    expect(screen.queryByText('Nutstore AI credits are running low')).toBeNull()
  })

  it('stays hidden at zero credit (post-failure card owns the exhausted case)', async () => {
    gatewayMock.fetchGatewayRateLimits.mockResolvedValue({ available_credit: 0 })
    render(<CreditShortageBanner t={t} dismissed={false} onDismiss={vi.fn()} onReopen={vi.fn()} />)
    await waitFor(() => {
      expect(gatewayMock.fetchGatewayRateLimits).toHaveBeenCalled()
    })
    expect(screen.queryByText('Nutstore AI credits are running low')).toBeNull()
  })

  it('stays silent when the query fails', async () => {
    gatewayMock.fetchGatewayRateLimits.mockRejectedValue(new Error('boom'))
    render(<CreditShortageBanner t={t} dismissed={false} onDismiss={vi.fn()} onReopen={vi.fn()} />)
    await waitFor(() => {
      expect(gatewayMock.fetchGatewayRateLimits).toHaveBeenCalled()
    })
    expect(screen.queryByText('Nutstore AI credits are running low')).toBeNull()
    expect(screen.queryByText('Credit notice')).toBeNull()
  })

  it('does not query without a stored gateway session', async () => {
    gatewayMock.hasStoredTokens.mockReturnValue(false)
    render(<CreditShortageBanner t={t} dismissed={false} onDismiss={vi.fn()} onReopen={vi.fn()} />)
    await waitFor(() => {
      expect(gatewayMock.hasStoredTokens).toHaveBeenCalled()
    })
    expect(gatewayMock.fetchGatewayRateLimits).not.toHaveBeenCalled()
    expect(screen.queryByText('Nutstore AI credits are running low')).toBeNull()
  })

  it('opens settings via the one-shot request and dismisses', async () => {
    const user = userEvent.setup()
    const onDismiss = vi.fn()
    gatewayMock.fetchGatewayRateLimits.mockResolvedValue({ available_credit: 12 })
    render(<CreditShortageBanner t={t} dismissed={false} onDismiss={onDismiss} onReopen={vi.fn()} />)
    await screen.findByText('Nutstore AI credits are running low')

    await user.click(screen.getByText('View details'))
    expect(prefsState.setSettingsOpenRequest).toHaveBeenCalledWith(true)
    expect(onDismiss).toHaveBeenCalled()
  })
})
