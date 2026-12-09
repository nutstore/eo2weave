/**
 * useUsdToCnyRate build gating — USD builds must not start the FX fetch.
 *
 * The international build displays USD and never converts, so the hook has no
 * reason to fire the FX network request (or re-render when a rate lands).
 * These tests pin the gate from the hook consumer's side: with DISPLAY_CURRENCY
 * mocked to USD, mounting the hook issues no fetch; with CNY, it does.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

// `currency.ts` reads NEXT_PUBLIC_USD_TO_CNY_RATE once at module load into the
// FX_RATE_FIXED constant — a per-test vi.stubEnv would land after that and have
// no effect. vi.hoisted runs BEFORE any static import is evaluated, so the
// variable is gone by the time currency.ts computes FX_RATE_FIXED; without
// this, a fixed-rate build environment short-circuits ensureFxRate and
// 'fetches the live rate on a CNY build' fails even though fixed-rate mode is
// working as configured.
vi.hoisted(() => {
  delete process.env.NEXT_PUBLIC_USD_TO_CNY_RATE
})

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
import { createFxRateController, useUsdToCnyRate } from '../fx-rate'

/** In-memory Storage stub so the default controller's localStorage cache can never satisfy these tests. */
function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  }
}

/** Swap the module's default controller for one backed by `storage`, restore afterwards. */
async function withDefaultController<T>(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  run: () => Promise<T> | T,
): Promise<T> {
  const fx = await import('../fx-rate')
  const original = fx.__getDefaultControllerForTests()
  fx.__setDefaultControllerForTests(createFxRateController(storage))
  try {
    return await run()
  } finally {
    fx.__setDefaultControllerForTests(original)
  }
}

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
    await withDefaultController(memoryStorage(), async () => {
      displayCurrencyRef.current = 'CNY'
      const fetchSpy = vi.fn(async () =>
        ({ ok: true, json: async () => ({ rates: { CNY: 6.73 } }) }) as Response,
      )
      vi.stubGlobal('fetch', fetchSpy)

      const { result } = renderHook(() => useUsdToCnyRate())
      // First render shows the static rate; the live fetch lands asynchronously.
      expect(result.current).toBe(getActiveUsdToCnyRate())
      await vi.waitFor(() => {
        expect(getActiveUsdToCnyRate()).toBeCloseTo(6.73, 10)
      })
      expect(result.current).toBeCloseTo(6.73, 10)
      // The point of this test: the hook actually CALLED the network, not just
      // ended up at 6.73 (a fresh cache would satisfy that without a fetch).
      expect(fetchSpy).toHaveBeenCalledTimes(1)
    })
  })

  it('a fresh cache satisfies useUsdToCnyRate without any network', async () => {
    displayCurrencyRef.current = 'CNY'
    const store = new Map<string, string>()
    store.set(
      'cw.fx.usd-cny.v1',
      JSON.stringify({ rate: 6.73, fetchedAt: Date.now(), source: 'test' }),
    )
    await withDefaultController(
      {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => void store.set(k, v),
        removeItem: (k) => void store.delete(k),
      },
      async () => {
        const fetchSpy = vi.fn()
        vi.stubGlobal('fetch', fetchSpy)

        const { result } = renderHook(() => useUsdToCnyRate())
        await vi.waitFor(() => {
          expect(result.current).toBeCloseTo(6.73, 10)
        })
        expect(fetchSpy).not.toHaveBeenCalled()
      },
    )
  })
})
