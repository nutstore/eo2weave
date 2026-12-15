/**
 * DataFinder analytics facade.
 *
 * ── What this module is for ───────────────────────────────────────────
 * A thin, safe wrapper around the DataFinder Web/JS SDK. Product code should
 * never touch `window.collectEvent` directly — it should call `track()`.
 *
 * ── Why the wrapper exists ────────────────────────────────────────────
 * The SDK documents one non-obvious constraint: **never cache
 * `window.collectEvent` in a variable.** The loader installs a queue stub
 * first and only later replaces `window.collectEvent` with the real
 * implementation, so a captured reference keeps pointing at the stub and
 * every event is silently lost — no error, no warning, no data. Every call
 * here therefore re-reads `window.collectEvent` at call time.
 *
 * Everything else is about making analytics safe to leave on:
 *   - dark by default (no app_id → no-op, no script, no network)
 *   - dictionary-gated event names and properties (`sanitize.ts`)
 *   - never throws into product code
 *
 * ── What must never be reported ───────────────────────────────────────
 * See the privacy boundary in `events.ts`. In short: no file paths, no
 * conversation content, no code, no credentials. Only enums and booleans.
 */

import { getAnalyticsConfig, type AnalyticsConfig } from './config'
import { filterAnalyticsBatches, sanitizeProps, type AnalyticsProps } from './sanitize'
import {
  ANALYTICS_STRING_PROPERTY_MAX_LENGTH,
  type AnalyticsEventMap,
  type AnalyticsEventName,
  type Surface,
} from './events'

export type { AnalyticsEventMap, AnalyticsEventName, Surface } from './events'
export type { AnalyticsProps } from './sanitize'
export { getAnalyticsConfig } from './config'

/**
 * Shape of the SDK's global. Typed loosely on purpose: the SDK is loaded from
 * a CDN at runtime, so there is no compile-time contract to lean on.
 */
type CollectEventFn = (command: string, ...args: unknown[]) => void

interface AnalyticsWindow extends Window {
  collectEvent?: CollectEventFn
  LogAnalyticsObject?: string
}

let initialized = false
let initAttempted = false

function getCollectEvent(): CollectEventFn | null {
  if (typeof window === 'undefined') return null
  const fn = (window as AnalyticsWindow).collectEvent
  return typeof fn === 'function' ? fn : null
}

/**
 * Detect which product surface this page load belongs to.
 *
 * The extension side panel opens the app with `?source=side_panel` (see
 * lib/legacy-workspace-launch.ts), and installed PWAs report
 * `display-mode: standalone`. Both are read from the environment rather than
 * from app state so this module stays dependency-free and can run before the
 * app shell mounts.
 */
export function detectSurface(): Surface {
  if (typeof window === 'undefined') return 'web'
  try {
    const query = new URLSearchParams(window.location.search)
    const hash = window.location.hash
    const hashIndex = hash.indexOf('?')
    const hashQuery = new URLSearchParams(hashIndex < 0 ? '' : hash.slice(hashIndex + 1))
    if (query.get('source') === 'side_panel' || hashQuery.get('source') === 'side_panel') {
      return 'side_panel'
    }
    if (window.matchMedia?.('(display-mode: standalone)').matches) return 'pwa'
  } catch {
    // Environment probing must never break the app.
  }
  return 'web'
}

/**
 * Initialise the SDK once per page load.
 *
 * Safe to call from any mount path: repeated calls are no-ops, and when
 * analytics is disabled (no app_id / international build) nothing happens at
 * all — no `init`, no `start`, no request.
 *
 * `start` is what actually releases buffered events, so it is called
 * immediately after `init`.
 */
export function initAnalytics(config: AnalyticsConfig = getAnalyticsConfig()): void {
  if (typeof window === 'undefined') return
  if (!config.enabled || config.appId === null) return
  if (initAttempted) return
  initAttempted = true

  const collectEvent = getCollectEvent()
  if (!collectEvent) {
    // The loader stub is missing — the script was blocked (CSP, COEP, ad
    // blocker) or layout.tsx did not render it. Stay inert rather than
    // throwing; a warn is enough to diagnose.
    console.warn('[analytics] collectEvent is unavailable; analytics stays disabled')
    return
  }

  try {
    collectEvent('init', {
      app_id: config.appId,
      // SaaS 非云原生 国内. `channel_domain` is intentionally absent: the two
      // options are mutually exclusive and setting the domain would override
      // the channel.
      channel: config.channel,
      log: config.log,
      // Full auto-tracking harvests DOM text and element attributes, which in
      // this product would sweep up file names and message content. Off.
      autotrack: false,
      // The SDK's automatic page-view reporting is off as well: it would emit a
      // second, differently-shaped page-view event on every route (including
      // in-app URLs that carry project and conversation ids), and the product
      // team wants one controlled definition per metric. Landing-page views come
      // from `weblp_eo2weave`; nothing else reports a page view.
      disable_auto_pv: true,
      // Only meaningful while auto page views are on; kept so re-enabling them
      // does not silently fall back to full-reload-only counting.
      spa: true,
      // The SDK's own monitor events carry no product value here.
      disable_sdk_monitor: true,
      // Failed-event storage: undelivered events are kept locally and replayed
      // on the next page load. The 5.2.6 build already does this
      // unconditionally — the degrade plugin stores on every `http-error`
      // without consulting this key, and `checkStorage()` replays on init —
      // and the docs list `enable_storage` as default-on from 5.2.6. Set it
      // explicitly anyway: it states the intent, and a build that reintroduces
      // the switch will honour it.
      enable_storage: true,
      // `enable_degrade` — the backoff strategy for those replays — is
      // DELIBERATELY left off (product decision). Do not add it without
      // asking: it changes retry timing under a failing endpoint, which is a
      // product call, not a default worth "improving".
    })

    // Safety net: strip anything outside the dictionary from events this
    // module owns, whatever path they arrived by.
    collectEvent('filterEvent', filterAnalyticsBatches)

    collectEvent('start')
    initialized = true
  } catch (error) {
    console.warn('[analytics] initialisation failed:', error)
  }
}

/** Whether `init` completed successfully on this page load. */
export function isAnalyticsReady(): boolean {
  return initialized
}

/**
 * Guarantee the SDK is initialised before a reporting call.
 *
 * React runs child effects before parent effects, so a tracker mounted deeper
 * in the tree fires before the root-layout bootstrap. Rather than making every
 * call site depend on mount order, each reporting entry point initialises
 * first — `initAnalytics` is idempotent and returns immediately once done.
 */
function ensureInitialised(): void {
  if (!initialized) initAnalytics()
}

/**
 * Whether the SDK is actually up, i.e. whether `track()` would report.
 *
 * The once/once-per-day helpers consult this BEFORE consuming their dedupe
 * flag. Otherwise a page load with analytics disabled would burn the flag and
 * the event could never fire after analytics is switched on.
 */
function analyticsActive(): boolean {
  if (typeof window === 'undefined') return false
  ensureInitialised()
  return initialized
}

/** Local (not UTC) calendar day, `YYYY-MM-DD`. */
function localDayKey(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

/**
 * Normalise a value into a reportable hostname, or `null`.
 *
 * `website_domain` is the most privacy-sensitive property in the plan, so it
 * is reduced to a bare hostname: no scheme, no port, no path, no query, no
 * page title. Values that are not plausible hostnames are dropped, and so are
 * ones too long to report without truncation — a truncated hostname is a
 * DIFFERENT hostname, which would silently corrupt the dimension.
 */
export function toReportableDomain(raw: string | null | undefined): string | null {
  if (!raw) return null
  let candidate = raw.trim().toLowerCase()
  if (!candidate) return null
  if (candidate.includes('://')) {
    try {
      candidate = new URL(candidate).hostname
    } catch {
      return null
    }
  }
  // Strip userinfo and port if a bare `host:port` was passed.
  candidate = candidate.split('@').pop()?.split(':')[0] ?? ''
  if (!/^[a-z0-9.-]+$/.test(candidate)) return null
  if (!candidate.includes('.')) return null
  if (candidate.length > ANALYTICS_STRING_PROPERTY_MAX_LENGTH) return null
  return candidate
}

/**
 * Report one event.
 *
 * Unknown event names are dropped (they would pollute the schema) and the
 * payload is reduced to the properties declared for that event. Never throws.
 *
 * Call sites should treat this as fire-and-forget: it is not awaited, it has
 * no return value, and a failure here must never affect the user's action.
 */
export function track<E extends AnalyticsEventName>(
  event: E,
  props?: AnalyticsEventMap[E],
): void {
  if (typeof window === 'undefined') return
  ensureInitialised()
  const collectEvent = getCollectEvent()
  if (!collectEvent) return

  const payload = sanitizeProps(event, props as AnalyticsProps | undefined)
  if (payload === null) {
    console.warn(`[analytics] unknown event "${event}" dropped`)
    return
  }

  try {
    collectEvent(event, payload)
  } catch (error) {
    console.warn(`[analytics] failed to report "${event}":`, error)
  }
}

/**
 * Set properties attached to every subsequent event.
 *
 * `config` merges, so this is additive; a later call with the same key wins.
 * Keep the payload to the same enum/boolean discipline as event properties —
 * this path does NOT go through the per-event allow-list.
 */
export function setCommonProps(props: Record<string, string | number | boolean>): void {
  if (typeof window === 'undefined') return
  ensureInitialised()
  const collectEvent = getCollectEvent()
  if (!collectEvent) return
  try {
    collectEvent('config', props)
  } catch (error) {
    console.warn('[analytics] failed to set common properties:', error)
  }
}

/**
 * Report an event that must survive an immediate navigation.
 *
 * `sendBeacon`-backed, so use it for the last event before a redirect or a
 * full page unload — a queued event would be lost.
 */
export function trackBeforeUnload<E extends AnalyticsEventName>(
  event: E,
  props?: AnalyticsEventMap[E],
): void {
  if (typeof window === 'undefined') return
  ensureInitialised()
  const collectEvent = getCollectEvent()
  if (!collectEvent) return
  const payload = sanitizeProps(event, props as AnalyticsProps | undefined)
  if (payload === null) return
  try {
    collectEvent('beconEvent', event, payload)
  } catch (error) {
    console.warn(`[analytics] failed to beacon "${event}":`, error)
  }
}

/** Test-only reset of module state. */
export function __resetAnalyticsForTests(): void {
  initialized = false
  initAttempted = false
}

/**
 * Report an event at most once per browser profile.
 *
 * The plan marks `eo2weave_extension_first_start` and
 * `eo2weave_ai_first_request` as "首次上报", which the SDK has no notion of.
 *
 * If storage is unavailable the event is NOT reported: without a place to
 * remember the flag, every page load would look like the first one and the
 * metric would be meaningless.
 *
 * ── Release-day spike (product decision) ──────────────────────────────
 * The flag is per browser profile, so on the day this ships every existing
 * user is reported as "first" — the first-day count is a spike, not a cohort
 * of new users. Product accepted that: read these two as "first report since
 * instrumentation", not "first ever". No code workaround (e.g. suppressing
 * the event when an extension is already installed) is wanted.
 */
export function trackOnce<E extends AnalyticsEventName>(
  event: E,
  props?: AnalyticsEventMap[E],
): void {
  if (!analyticsActive()) return
  const key = `cw-analytics-once:${event}`
  try {
    if (window.localStorage.getItem(key)) return
    window.localStorage.setItem(key, '1')
  } catch {
    return
  }
  track(event, props)
}

/**
 * Report an event at most once per local calendar day.
 *
 * Used by `eo2weave_ai_request` ("每天上报1次"). Local day, not UTC: the plan
 * is about a user's day, not a server's.
 */
export function trackOncePerDay<E extends AnalyticsEventName>(
  event: E,
  props?: AnalyticsEventMap[E],
): void {
  if (!analyticsActive()) return
  const key = `cw-analytics-day:${event}`
  const today = localDayKey()
  try {
    if (window.localStorage.getItem(key) === today) return
    window.localStorage.setItem(key, today)
  } catch {
    return
  }
  track(event, props)
}
