/**
 * useUsdToCnyRate build gating — USD builds must not start the FX fetch.
 *
 * The international build displays USD and never converts, so the hook has no
 * reason to fire the FX network request (or re-render when a rate lands).
 * These tests pin the gate from the hook consumer's side: with DISPLAY_CURRENCY
 * mocked to USD, mounting the hook issues no fetch; with CNY, it does.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../currency', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../currency')>()
  // Pin the display currency per test via the exported mutable holder below —
  // a plain const can't be reassigned, so the mock re-exports a getter.
  return {
    ...actual,
    get DISPLAY_CURRENCY() {
      return displayCurrencyRef.current
    },
  }
})

const displayCurrencyRef: { current: 'USD' | 'CNY' } = { current: 'USD' }

import { renderHook } from '@testing-library/react'
import { getActiveUsdToCnyRate, setActiveUsdToCnyRate } from '../currency'
import { useUsdToCnyRate } from '../fx-rate'

describe('useUsdToCnyRate build gating', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    setActiveUsdToCnyRate(7.2) // reset the shared active rate
    displayCurrencyRef.current = 'USD'
  })

  it('issues no FX fetch on a USD build', () => {
    displayCurrencyRef.current = 'USD'
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    const { result } = renderHook(() => useUsdToCnyRate())
    // The rate still resolves (static fallback) — it just never goes to network.
    expect(result.current).toBe(getActiveUsdToCnyRate())
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('fetches the live rate on a CNY build', async () => {
    displayCurrencyRef.current = 'CNY'
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        ({ ok: true, json: async () => ({ rates: { CNY: 6.73 } }) }) as Response,
      ),
    )

    const { result } = renderHook(() => useUsdToCnyRate())
    // First render shows the static rate; the live fetch lands asynchronously.
    expect(result.current).toBe(getActiveUsdToCnyRate())
    await vi.waitFor(() => {
      expect(getActiveUsdToCnyRate()).toBeCloseTo(6.73, 10)
    })
    expect(result.current).toBeCloseTo(6.73, 10)
  })
})
