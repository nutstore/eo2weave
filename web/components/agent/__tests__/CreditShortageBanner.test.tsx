/**
 * Tests for CreditShortageBanner — the proactive "即将用尽" card (product
 * prototype 付费 - 购买积分入口) shown while 0 < available_credit <=
 * threshold. The exhausted (0 credit) case is deliberately NOT covered
 * here: the post-failure GATEWAY_INSUFFICIENT_CREDIT card in
 * ConversationView owns it (its copy says the request did not complete).
 *
 * Dismissal semantics (PM, 2026-12-03): closing hides the card for the
 * REST OF THE SESSION — across conversation switches (component
 * remounts) — with NO reopen button; the module-level store is memory
 * only (never persisted; no-store contract). The dismissal re-arms
 * automatically when a balance reading leaves the warning band, so a
 * future low episode can warn again.
 */

import { act, render, screen, waitFor } from '@testing-library/react'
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
  getGatewayAuthSessionGeneration: vi.fn(() => 0),
}))

vi.mock('@/agent/providers/llm-gateway-provider', () => gatewayMock)

const runtimeState = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  return {
    /** conversationId → running (mirrors conversation-runtime.store). */
    running: new Map<string, boolean>(),
    getRunningConversations: (): string[] => {
      const out: string[] = []
      runtimeState.running.forEach((isRunning, id) => {
        if (isRunning) out.push(id)
      })
      return out
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    /** Test helper: mutate + notify, like the immer store's set() does. */
    setRunning: (convId: string, isRunning: boolean) => {
      runtimeState.running.set(convId, isRunning)
      listeners.forEach((l) => l())
    },
  }
})

vi.mock('@/store/conversation-runtime.store', () => ({
  useConversationRuntimeStore: Object.assign(
    (selector?: (state: typeof runtimeState) => unknown) =>
      selector ? selector(runtimeState) : runtimeState,
    { getState: () => runtimeState, subscribe: runtimeState.subscribe },
  ),
}))

const registryState = vi.hoisted(() => {
  const listeners = new Set<(state: { kind: string }) => void>()
  let revision = 0
  let kind = 'valid'
  return {
    getState: () => ({ kind }),
    getRevision: () => revision,
    subscribe: (_key: string, listener: (state: { kind: string }) => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    /** Authoritative commit — bumps the revision like the real registry. */
    commit: (nextKind: string) => {
      kind = nextKind
      revision += 1
      listeners.forEach((l) => l({ kind }))
    },
  }
})

vi.mock('@/agent/providers/credential-state', () => ({
  credentialRegistry: registryState,
}))

import {
  CreditShortageBanner,
  resetCreditShortageNotice,
} from '../CreditShortageBanner'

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

/** Fresh module state per test (dismissal is module-level). */
async function renderBanner(props: { isProcessing?: boolean } = {}) {
  const view = render(<CreditShortageBanner t={t} {...props} />)
  await waitFor(() => {
    expect(gatewayMock.fetchGatewayRateLimits).toHaveBeenCalled()
  })
  return view
}

describe('CreditShortageBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    gatewayMock.isLLMGatewayConfigured.mockReturnValue(true)
    gatewayMock.hasStoredTokens.mockReturnValue(true)
    gatewayMock.getGatewayAuthSessionGeneration.mockReturnValue(0)
    settingsState.modelCredentialStatus = 'valid'
    prefsState.settingsOpenRequest = false
    resetCreditShortageNotice()
  })

  it('shows the card when the balance is positive but at/below the threshold', async () => {
    gatewayMock.fetchGatewayRateLimits.mockResolvedValue({ available_credit: 12 })
    await renderBanner()

    expect(screen.getByText('Nutstore AI credits are running low')).toBeTruthy()
    expect(screen.getByText('View details')).toBeTruthy()
  })

  it('stays hidden above the threshold', async () => {
    gatewayMock.fetchGatewayRateLimits.mockResolvedValue({ available_credit: 450 })
    await renderBanner()
    expect(screen.queryByText('Nutstore AI credits are running low')).toBeNull()
  })

  it('stays hidden at zero credit (post-failure card owns the exhausted case)', async () => {
    gatewayMock.fetchGatewayRateLimits.mockResolvedValue({ available_credit: 0 })
    await renderBanner()
    expect(screen.queryByText('Nutstore AI credits are running low')).toBeNull()
  })

  it('stays silent when the query fails', async () => {
    gatewayMock.fetchGatewayRateLimits.mockRejectedValue(new Error('boom'))
    await renderBanner()
    expect(screen.queryByText('Nutstore AI credits are running low')).toBeNull()
    expect(screen.queryByText('Credit notice')).toBeNull()
  })

  it('keeps the last successful balance when a re-query fails (no false recovery)', async () => {
    gatewayMock.fetchGatewayRateLimits.mockResolvedValueOnce({ available_credit: 36 })
    const view = await renderBanner()
    expect(screen.getByText('Nutstore AI credits are running low')).toBeTruthy()

    // Failed refreshes must not hide an already-visible warning.
    gatewayMock.fetchGatewayRateLimits.mockRejectedValueOnce(new Error('boom'))
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => {
      expect(gatewayMock.fetchGatewayRateLimits).toHaveBeenCalledTimes(2)
    })
    expect(screen.getByText('Nutstore AI credits are running low')).toBeTruthy()

    act(() => {
      view.unmount()
    })
  })

  it('does not query without a stored gateway session', async () => {
    gatewayMock.hasStoredTokens.mockReturnValue(false)
    render(<CreditShortageBanner t={t} />)
    await waitFor(() => {
      expect(gatewayMock.hasStoredTokens).toHaveBeenCalled()
    })
    expect(gatewayMock.fetchGatewayRateLimits).not.toHaveBeenCalled()
    expect(screen.queryByText('Nutstore AI credits are running low')).toBeNull()
  })

  it('re-queries when the tab becomes visible again (stale threshold recovery)', async () => {
    gatewayMock.fetchGatewayRateLimits.mockResolvedValueOnce({ available_credit: 450 })
    gatewayMock.fetchGatewayRateLimits.mockResolvedValueOnce({ available_credit: 36 })
    await renderBanner()
    expect(screen.queryByText('Nutstore AI credits are running low')).toBeNull()

    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })

    await waitFor(() => {
      expect(gatewayMock.fetchGatewayRateLimits).toHaveBeenCalledTimes(2)
    })
    expect(await screen.findByText('Nutstore AI credits are running low')).toBeTruthy()
  })

  it('re-queries when the agent turn finishes (running→idle edge)', async () => {
    gatewayMock.fetchGatewayRateLimits.mockResolvedValue({ available_credit: 450 })
    const view = render(<CreditShortageBanner t={t} />)
    await waitFor(() => {
      expect(gatewayMock.fetchGatewayRateLimits).toHaveBeenCalledTimes(1)
    })

    // A run in ANOTHER conversation (this surface never sees its local
    // isProcessing edge) crosses the threshold when it finishes.
    gatewayMock.fetchGatewayRateLimits.mockResolvedValueOnce({ available_credit: 12 })
    await act(async () => {
      runtimeState.setRunning('conv-background', true)
      runtimeState.setRunning('conv-background', false)
    })

    await waitFor(() => {
      expect(gatewayMock.fetchGatewayRateLimits).toHaveBeenCalledTimes(2)
    })
    expect(await screen.findByText('Nutstore AI credits are running low')).toBeTruthy()

    view.unmount()
  })

  it('discards a response that belongs to a replaced credential session', async () => {
    gatewayMock.fetchGatewayRateLimits.mockImplementation(async () => {
      // The credential session is replaced while the request is in flight.
      gatewayMock.getGatewayAuthSessionGeneration.mockReturnValue(1)
      return { available_credit: 36 }
    })
    const view = render(<CreditShortageBanner t={t} />)
    await waitFor(() => {
      expect(gatewayMock.fetchGatewayRateLimits).toHaveBeenCalled()
    })
    // The stale-account response must not commit.
    expect(screen.queryByText('Nutstore AI credits are running low')).toBeNull()

    view.unmount()
  })

  it('queues a follow-up query for an edge that arrives during an in-flight query', async () => {
    let releaseFirst: (() => void) | undefined
    gatewayMock.fetchGatewayRateLimits.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseFirst = () => resolve({ available_credit: 450 })
        }),
    )
    gatewayMock.fetchGatewayRateLimits.mockResolvedValueOnce({ available_credit: 36 })
    const view = render(<CreditShortageBanner t={t} />)

    // The visibility edge lands while the first query is still pending.
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await act(async () => {
      releaseFirst?.()
    })

    // The edge was not dropped: a follow-up query runs and commits.
    await waitFor(() => {
      expect(gatewayMock.fetchGatewayRateLimits).toHaveBeenCalledTimes(2)
    })
    expect(await screen.findByText('Nutstore AI credits are running low')).toBeTruthy()

    view.unmount()
  })

  it('re-queries when the gateway account is replaced while the status stays valid', async () => {
    gatewayMock.fetchGatewayRateLimits.mockResolvedValue({ available_credit: 450 })
    const view = render(<CreditShortageBanner t={t} />)
    await waitFor(() => {
      expect(gatewayMock.fetchGatewayRateLimits).toHaveBeenCalledTimes(1)
    })

    // Gateway account replaced; the verdict kind stays 'valid', so the
    // settings projection (and modelCredentialStatus) is unchanged — only
    // the registry revision moved. The banner must re-query anyway.
    gatewayMock.fetchGatewayRateLimits.mockResolvedValueOnce({ available_credit: 24 })
    await act(async () => {
      registryState.commit('valid')
    })

    await waitFor(() => {
      expect(gatewayMock.fetchGatewayRateLimits).toHaveBeenCalledTimes(2)
    })
    expect(await screen.findByText('Nutstore AI credits are running low')).toBeTruthy()

    view.unmount()
  })

  it('dismissal hides the card and survives component remounts (conversation switch)', async () => {
    gatewayMock.fetchGatewayRateLimits.mockResolvedValue({ available_credit: 36 })
    const first = await renderBanner()
    expect(screen.getByText('Nutstore AI credits are running low')).toBeTruthy()

    // Through the UI: broken × wiring must fail this test.
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss the notice' }))
    expect(screen.queryByText('Nutstore AI credits are running low')).toBeNull()

    act(() => {
      first.unmount()
    })
    // "Switching conversations" = a fresh mount of the same component.
    const second = render(<CreditShortageBanner t={t} />)
    await waitFor(() => {
      expect(gatewayMock.fetchGatewayRateLimits).toHaveBeenCalledTimes(2)
    })
    // Still dismissed — the module store remembers across remounts.
    expect(screen.queryByText('Nutstore AI credits are running low')).toBeNull()
    expect(screen.queryByText('Credit notice')).toBeNull()

    act(() => {
      second.unmount()
    })
  })

  it('re-arms automatically when a balance reading leaves the warning band', async () => {
    gatewayMock.fetchGatewayRateLimits.mockResolvedValueOnce({ available_credit: 36 })
    const first = await renderBanner()
    expect(screen.getByText('Nutstore AI credits are running low')).toBeTruthy()

    // Close for the session via the × button (no reopen button appears).
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss the notice' }))
    expect(screen.queryByText('Nutstore AI credits are running low')).toBeNull()

    // New episode: a visibility re-query reports recovery (450) — the
    // dismissal re-arms; the NEXT low reading warns again.
    gatewayMock.fetchGatewayRateLimits.mockResolvedValueOnce({ available_credit: 450 })
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => {
      expect(gatewayMock.fetchGatewayRateLimits).toHaveBeenCalledTimes(2)
    })

    gatewayMock.fetchGatewayRateLimits.mockResolvedValueOnce({ available_credit: 20 })
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })

    expect(await screen.findByText('Nutstore AI credits are running low')).toBeTruthy()
    act(() => {
      first.unmount()
    })
  })

  it('re-arms on logout so another account in the same session can warn', async () => {
    gatewayMock.fetchGatewayRateLimits.mockResolvedValue({ available_credit: 36 })
    const first = await renderBanner()
    expect(screen.getByText('Nutstore AI credits are running low')).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Dismiss the notice' }))
    expect(screen.queryByText('Nutstore AI credits are running low')).toBeNull()

    // Log out: credentials purged → the effect's no-tokens branch re-arms
    // the stale dismissal.
    gatewayMock.hasStoredTokens.mockReturnValue(false)
    settingsState.modelCredentialStatus = 'missing'
    first.rerender(<CreditShortageBanner t={t} />)

    // Log into another gateway account whose balance is also low: the
    // warning must appear (it was never dismissed by THIS account).
    gatewayMock.hasStoredTokens.mockReturnValue(true)
    settingsState.modelCredentialStatus = 'valid'
    gatewayMock.fetchGatewayRateLimits.mockResolvedValueOnce({ available_credit: 18 })
    first.rerender(<CreditShortageBanner t={t} />)

    expect(await screen.findByText('Nutstore AI credits are running low')).toBeTruthy()
    act(() => {
      first.unmount()
    })
  })

  it('opens settings via the one-shot request and dismisses', async () => {
    const user = userEvent.setup()
    gatewayMock.fetchGatewayRateLimits.mockResolvedValue({ available_credit: 12 })
    await renderBanner()
    await screen.findByText('Nutstore AI credits are running low')

    await user.click(screen.getByText('View details'))
    expect(prefsState.setSettingsOpenRequest).toHaveBeenCalledWith(true)
    expect(screen.queryByText('Nutstore AI credits are running low')).toBeNull()
  })
})
