/**
 * Shared cache for `GET /v1/rate-limits`.
 *
 * WHY THIS EXISTS
 * ---------------
 * Two composer banners (`CreditShortageBanner`, `MonthlyClaimBanner`) both read
 * the same gateway response, and neither had any cache: `fetchGatewayRateLimits`
 * goes straight to the network on every call. That produced a request storm —
 * every composer mount fired two identical requests, and `CreditShortageBanner`
 * adds four more trigger edges (mount, credential change, tab-visible, any agent
 * run finishing). Switching conversations remounts the composer, so the storm
 * repeated per switch.
 *
 * WHAT IT GUARANTEES
 * ------------------
 *  - Single-flight: concurrent readers share one in-flight request. N banners
 *    mounting together cost one network call, not N.
 *  - Freshness window: a successful reading is reused for `TTL_MS`. The gateway
 *    marks the response `no-store`, so this is deliberately a SHORT in-memory
 *    window, not persistence — it exists to collapse a burst, not to cache
 *    across sessions.
 *  - Force bypass: `refresh: true` skips the freshness window (the settings
 *    panel's explicit "Refresh" and the post-claim re-read both need real data).
 *  - Failure is not cached: a rejected request clears the in-flight slot so the
 *    next trigger retries instead of pinning an error for a whole TTL.
 *  - Session fencing: the cache is dropped when the gateway session generation
 *    changes (login/logout/account swap), so one account's balance can never be
 *    served to another.
 *  - Subscribers are notified on every committed reading, so a banner that
 *    triggered the query and a banner that merely joined it both re-render.
 */

import {
  getGatewayAuthSessionGeneration,
  onGatewayTokensPurged,
} from '@/agent/providers/llm-gateway-auth'
import {
  fetchGatewayRateLimits,
  type RateLimitsResponse,
} from '@/agent/providers/llm-gateway-provider'

/**
 * How long a successful reading is reused. Short on purpose: credits can be
 * spent by an agent turn at any moment, and the banners exist to warn about
 * exactly that. Long enough to collapse a mount burst (two banners + React
 * strict-mode double effects), short enough that a user who just spent credits
 * sees the new number on the next edge.
 */
const TTL_MS = 5_000

interface CacheEntry {
  value: RateLimitsResponse
  /** `Date.now()` when the response landed. */
  at: number
  /** Auth session generation the reading belongs to. */
  generation: number
}

let entry: CacheEntry | null = null
let inFlight: Promise<RateLimitsResponse> | null = null
let inFlightGeneration = 0
/**
 * Bumped by `invalidateGatewayRateLimits()`. A request captures the epoch it
 * started in and may only commit while that epoch is still current, so a
 * response that was already in flight when the balance changed cannot write the
 * stale value back into the cache.
 */
let epoch = 0

const listeners = new Set<(value: RateLimitsResponse) => void>()
/**
 * Notified when the cached reading is dropped WITHOUT a replacement value.
 *
 * `listeners` fires on a committed reading; this fires on invalidation, where
 * there is no new value to hand out. A mounted consumer that only listens to
 * `listeners` would keep rendering its own copy of the old balance — e.g. the
 * credit banner staying visible after a claim raised the balance above the
 * warning threshold. These subscribers are expected to re-read.
 */
const invalidationListeners = new Set<() => void>()

function notify(value: RateLimitsResponse): void {
  for (const listener of listeners) {
    try {
      listener(value)
    } catch {
      // A broken subscriber must not break the others or the commit.
    }
  }
}

function isFresh(current: CacheEntry): boolean {
  if (current.generation !== getGatewayAuthSessionGeneration()) return false
  return Date.now() - current.at < TTL_MS
}

/**
 * Read the gateway's rate-limits / credit state, sharing one request across all
 * callers.
 *
 * @param options.refresh Skip the freshness window and hit the gateway.
 */
export async function getGatewayRateLimits(
  options: { refresh?: boolean } = {}
): Promise<RateLimitsResponse> {
  const generation = getGatewayAuthSessionGeneration()

  if (!options.refresh && entry && isFresh(entry)) {
    return entry.value
  }

  // Single-flight, but only within one auth session: a request started before a
  // logout must not be handed to a reader from the new session.
  //
  // A `refresh: true` caller does NOT join an in-flight request. It is asking
  // for a fresh read precisely because it suspects the current data is stale
  // (the expired-claim recovery path re-reads the claim month), and the request
  // already in flight may have been started before the state it cares about
  // changed. Joining it would hand back the very answer it is trying to
  // escape. The cost is one extra request on an explicit refresh, which is
  // rare and user-initiated.
  if (!options.refresh && inFlight && inFlightGeneration === generation) {
    return inFlight
  }

  // A forced read supersedes everything already in flight. Bumping the epoch
  // makes any older request's commit a no-op, so a slow normal read that lands
  // AFTER this refresh cannot write its stale value back over the fresh one.
  //
  // Without this, `refresh: true` only guaranteed "my request is new"; it did
  // not guarantee "my answer is what the cache keeps". The two are different:
  // the older request was started before the state the caller is trying to
  // escape, and it is exactly as likely to land last.
  if (options.refresh) {
    epoch++
  }

  inFlightGeneration = generation
  const requestEpoch = epoch
  const request = fetchGatewayRateLimits()
    .then((value) => {
      // Fence the commit twice over: a response landing after a login/logout
      // belongs to the previous account, and a response landing after an
      // invalidation belongs to a balance that has since changed.
      if (generation === getGatewayAuthSessionGeneration() && requestEpoch === epoch) {
        entry = { value, at: Date.now(), generation }
        notify(value)
      }
      return value
    })
    .finally(() => {
      // Clear only if this is still the active request — a newer one may have
      // replaced it after a session change.
      if (inFlight === request) {
        inFlight = null
      }
    })

  inFlight = request
  return request
}

/** Subscribe to committed readings. Returns an unsubscribe function. */
export function subscribeGatewayRateLimits(
  listener: (value: RateLimitsResponse) => void
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Subscribe to cache invalidation. The callback receives no value — there is
 * none — and is expected to re-read via `getGatewayRateLimits()`.
 * Returns an unsubscribe function.
 */
export function onGatewayRateLimitsInvalidated(listener: () => void): () => void {
  invalidationListeners.add(listener)
  return () => {
    invalidationListeners.delete(listener)
  }
}

/** Drop the cached reading (e.g. after a claim changes the balance). */
export function invalidateGatewayRateLimits(): void {
  entry = null
  // Also drop the in-flight slot AND bump the epoch. Clearing the slot alone is
  // not enough: the request that is already in flight still resolves, and its
  // `.then` would happily repopulate `entry` with the pre-change balance, so
  // the next reader would be served the stale number for a full TTL. The epoch
  // makes that commit a no-op. The stale request still resolves for whoever was
  // already awaiting it, which is correct — that caller asked before the change.
  inFlight = null
  epoch++
  // Tell mounted consumers to re-read. Without this, a banner that already
  // holds a pre-claim balance keeps rendering it: dropping the cache only
  // affects the NEXT reader, and that banner is not going to read again until
  // some unrelated edge fires.
  for (const listener of invalidationListeners) {
    try {
      listener()
    } catch {
      // A broken subscriber must not break the others or the invalidation.
    }
  }
}

// A logout / expired credential makes the cached balance meaningless.
onGatewayTokensPurged(() => {
  entry = null
  inFlight = null
  // Same reasoning as `invalidateGatewayRateLimits`: the session generation
  // check already rejects the commit, but bumping the epoch keeps the two
  // fences consistent for any future caller that relies on either one.
  epoch++
})

/** Test-only: reset module state between cases. */
export function __resetGatewayRateLimitsCacheForTests(): void {
  entry = null
  inFlight = null
  inFlightGeneration = 0
  epoch = 0
  listeners.clear()
  invalidationListeners.clear()
}
