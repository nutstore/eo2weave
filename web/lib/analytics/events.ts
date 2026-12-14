/**
 * Event dictionary — the ONLY events this app may report.
 *
 * ── Adding an event ───────────────────────────────────────────────────
 * Two edits, both in this file:
 *
 *   1. Add the name + its allowed property names to
 *      `ANALYTICS_PROPERTY_ALLOW_LIST`. This is the runtime gate: a property
 *      not listed here is dropped before it reaches the SDK.
 *   2. Add a matching entry to `AnalyticsEventMap` with the property VALUE
 *      types. This is the compile-time gate: `track()` will not accept a
 *      property the allow-list does not declare.
 *
 * The two are cross-checked at compile time (see `_assertEveryEventIsTyped`
 * at the bottom), so they cannot silently drift apart.
 *
 * ── Naming rules (SDK requirements) ───────────────────────────────────
 * Lowercase letters, digits and underscores only. Never reuse an SDK-internal
 * command name (`init`, `start`, `config`, `send`, `beaconEvent`, ...) — the
 * SDK dispatches on the first argument, so a collision breaks reporting.
 *
 * ── Renaming is forbidden ─────────────────────────────────────────────
 * DataFinder aggregates by event name. Renaming splits the history in two
 * with no way to join it back. To retire an event, stop reporting it; to
 * change its meaning, add a new one.
 *
 * ── Privacy boundary ──────────────────────────────────────────────────
 * This product handles the user's local files, conversation content and
 * source code. The following must NEVER be reported, in any property:
 *
 *   - file paths, file names, folder names, project names
 *   - conversation text, prompts, model output, code snippets
 *   - API keys, tokens, account identifiers, email addresses
 *   - anything derived from the above (prompt lengths, path hashes)
 *
 * Only enums, booleans and small bounded numbers are acceptable. When a
 * property would need free-form text, report a fixed enum instead. If a value
 * genuinely must be a string (a tool id, a skill id), it is clamped to
 * ANALYTICS_STRING_PROPERTY_MAX_LENGTH by the sanitiser.
 */

/** Coarse counts. Report a bucket, never an exact user-content-derived number. */
export type Bucket = '0' | '1-2' | '3-5' | '6-10' | '11-20' | '21+'

/** Which product surface a page load belongs to. */
export type Surface = 'web' | 'side_panel' | 'pwa'

/**
 * Runtime allow-list — the single source of truth for event NAMES.
 * `AnalyticsEventName` is derived from these keys.
 */
export const ANALYTICS_PROPERTY_ALLOW_LIST = {
  /**
   * The app shell became interactive for this page load.
   *
   * The activation anchor: every funnel starts here. The only event defined
   * ahead of the product's tracking plan, because it carries no product
   * decision — it just records that the app opened and how.
   */
  app_open: ['surface', 'has_extension', 'is_first_visit'],
} as const

export type AnalyticsEventName = keyof typeof ANALYTICS_PROPERTY_ALLOW_LIST

/**
 * Compile-time property VALUE types, keyed by the same names.
 *
 * Keep this in sync with the allow-list above; the assertion at the bottom of
 * this file fails the build if an event is missing here.
 */
export interface AnalyticsEventMap {
  app_open: {
    surface: Surface
    /** True when the browser-extension bridge was reachable at startup. */
    has_extension: boolean
    /** First page load for this browser profile. */
    is_first_visit: boolean
  }
}

/** Every event name, for runtime membership checks. */
export const ANALYTICS_EVENTS = Object.keys(
  ANALYTICS_PROPERTY_ALLOW_LIST,
) as ReadonlyArray<AnalyticsEventName>

/**
 * String properties are clamped to this length. Prevents a catalog-supplied
 * id from being used to smuggle a payload into the analytics pipeline.
 */
export const ANALYTICS_STRING_PROPERTY_MAX_LENGTH = 64

/* ── Compile-time guards ──────────────────────────────────────────────── */

/**
 * Fails to compile when an event exists in the allow-list but has no entry in
 * `AnalyticsEventMap`. Without this, adding an event to the allow-list alone
 * would type its props as `never` at the call site — a confusing error far
 * from the actual mistake.
 */
type UntypedEvents = Exclude<AnalyticsEventName, keyof AnalyticsEventMap>
const _assertEveryEventIsTyped: UntypedEvents extends never ? true : never = true
void _assertEveryEventIsTyped

/**
 * Fails to compile when `AnalyticsEventMap` declares a property that the
 * allow-list does not — that property would be silently dropped at runtime.
 */
type UndeclaredProps = {
  [K in AnalyticsEventName]: Exclude<keyof AnalyticsEventMap[K], (typeof ANALYTICS_PROPERTY_ALLOW_LIST)[K][number]>
}[AnalyticsEventName]
const _assertNoUndeclaredProps: UndeclaredProps extends never ? true : never = true
void _assertNoUndeclaredProps
