/**
 * Shared rate-limits cache.
 *
 * Regression: two composer banners (`CreditShortageBanner`,
 * `MonthlyClaimBanner`) each called `fetchGatewayRateLimits()` directly, and
 * that function has no cache — it goes straight to the network. Every composer
 * mount therefore fired two identical `GET /v1/rate-limits`, and the credit
 * banner adds four more trigger edges (mount, credential change, tab-visible,
 * any agent run finishing). Switching conversations remounts the composer, so
 * the storm repeated per switch.
 *
 * Contract under test: concurrent readers share ONE request, a fresh reading is
 * reused inside the TTL, `refresh` bypasses it, failures are not cached, and a
 * session change drops the cache.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const fetchGatewayRateLimits = vi.fn()
let sessionGeneration = 1
const purgeListeners: Array<() => void> = []

vi.mock('@/agent/providers/llm-gateway-auth', () => ({
  getGatewayAuthSessionGeneration: () => sessionGeneration,
  onGatewayTokensPurged: (listener: () => void) => {
    purgeListeners.push(listener)
  },
}))

vi.mock('@/agent/providers/llm-gateway-provider', () => ({
  fetchGatewayRateLimits: (...args: unknown[]) => fetchGatewayRateLimits(...args),
}))

const limits = (available: number) => ({
  available_credit: available,
  monthly_claim: { status: 'not_claimed', claim_month: '2026-12' },
})

async function load() {
  vi.resetModules()
  return import('../gateway-rate-limits-cache')
}

describe('gateway rate-limits cache', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionGeneration = 1
    purgeListeners.length = 0
    fetchGatewayRateLimits.mockResolvedValue(limits(128))
  })

  it('collapses concurrent readers into a single request', async () => {
    const cache = await load()

    const [a, b, c] = await Promise.all([
      cache.getGatewayRateLimits(),
      cache.getGatewayRateLimits(),
      cache.getGatewayRateLimits(),
    ])

    // The whole point: two banners mounting together cost one network call.
    expect(fetchGatewayRateLimits).toHaveBeenCalledTimes(1)
    expect(a).toBe(b)
    expect(b).toBe(c)
  })

  it('reuses a fresh reading for later readers', async () => {
    const cache = await load()

    await cache.getGatewayRateLimits()
    await cache.getGatewayRateLimits()

    expect(fetchGatewayRateLimits).toHaveBeenCalledTimes(1)
  })

  it('bypasses the freshness window when refresh is requested', async () => {
    const cache = await load()

    await cache.getGatewayRateLimits()
    fetchGatewayRateLimits.mockResolvedValue(limits(500))
    const fresh = await cache.getGatewayRateLimits({ refresh: true })

    expect(fetchGatewayRateLimits).toHaveBeenCalledTimes(2)
    expect(fresh.available_credit).toBe(500)
  })

  it('does not cache a failure, so the next trigger retries', async () => {
    const cache = await load()
    fetchGatewayRateLimits.mockRejectedValueOnce(new Error('network down'))

    await expect(cache.getGatewayRateLimits()).rejects.toThrow('network down')

    fetchGatewayRateLimits.mockResolvedValue(limits(42))
    const value = await cache.getGatewayRateLimits()

    expect(fetchGatewayRateLimits).toHaveBeenCalledTimes(2)
    expect(value.available_credit).toBe(42)
  })

  it('drops the cache when the gateway session changes', async () => {
    const cache = await load()

    await cache.getGatewayRateLimits()
    expect(fetchGatewayRateLimits).toHaveBeenCalledTimes(1)

    // Logout / account swap: the previous account's balance must not be served.
    sessionGeneration = 2
    fetchGatewayRateLimits.mockResolvedValue(limits(7))
    const value = await cache.getGatewayRateLimits()

    expect(fetchGatewayRateLimits).toHaveBeenCalledTimes(2)
    expect(value.available_credit).toBe(7)
  })

  it('drops the cache when tokens are purged', async () => {
    const cache = await load()

    await cache.getGatewayRateLimits()
    expect(fetchGatewayRateLimits).toHaveBeenCalledTimes(1)

    for (const listener of purgeListeners) listener()

    await cache.getGatewayRateLimits()
    expect(fetchGatewayRateLimits).toHaveBeenCalledTimes(2)
  })

  it('notifies subscribers on a committed reading', async () => {
    const cache = await load()
    const seen: number[] = []
    cache.subscribeGatewayRateLimits((value: { available_credit: number }) => {
      seen.push(value.available_credit)
    })

    await cache.getGatewayRateLimits()

    expect(seen).toEqual([128])
  })

  it('does not notify subscribers for a reading from a superseded session', async () => {
    const cache = await load()
    const seen: number[] = []
    cache.subscribeGatewayRateLimits((value: { available_credit: number }) => {
      seen.push(value.available_credit)
    })

    // The request starts under generation 1, then the session swaps before the
    // response lands — that answer belongs to the previous account.
    let resolveRequest: (value: unknown) => void = () => {}
    fetchGatewayRateLimits.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRequest = resolve
      }),
    )
    const pending = cache.getGatewayRateLimits()
    sessionGeneration = 2
    resolveRequest(limits(999))

    await pending

    expect(seen).toEqual([])
  })

  it('does not let a request in flight across invalidate() repopulate the cache', async () => {
    const cache = await load()

    // A trigger (e.g. an agent run finishing) starts a request that will return
    // the PRE-claim balance.
    let resolveStale: (value: unknown) => void = () => {}
    fetchGatewayRateLimits.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStale = resolve
      }),
    )
    const stale = cache.getGatewayRateLimits()

    // The claim lands while that request is still in flight.
    cache.invalidateGatewayRateLimits()

    // The stale response arrives AFTER the invalidation. It must not be
    // committed: clearing `entry` alone would let this write the pre-claim
    // balance back and serve it for a full TTL.
    resolveStale(limits(128))
    await stale

    fetchGatewayRateLimits.mockResolvedValue(limits(628))
    const after = await cache.getGatewayRateLimits()

    expect(after.available_credit).toBe(628)
    expect(fetchGatewayRateLimits).toHaveBeenCalledTimes(2)
  })

  it('does not let a slow normal read overwrite a forced refresh', async () => {
    const cache = await load()

    // A banner read starts first and will return the OLD balance.
    let resolveStale: (value: unknown) => void = () => {}
    fetchGatewayRateLimits.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStale = resolve
      }),
    )
    const stale = cache.getGatewayRateLimits()

    // A forced Settings read starts while that is in flight and lands FIRST
    // with the NEW balance. `refresh: true` does not join the in-flight request,
    // so this is a second, genuinely newer request.
    fetchGatewayRateLimits.mockResolvedValueOnce(limits(900))
    const fresh = await cache.getGatewayRateLimits({ refresh: true })
    expect(fresh.available_credit).toBe(900)

    // Now the older request lands. Without the epoch bump on a forced read, it
    // commits under the same epoch and overwrites the fresh value.
    resolveStale(limits(100))
    await stale

    const after = await cache.getGatewayRateLimits()
    expect(after.available_credit).toBe(900)

    // The fresh reading is still inside its TTL, so the read above was served
    // from cache — no third network call.
    expect(fetchGatewayRateLimits).toHaveBeenCalledTimes(2)
  })
})
