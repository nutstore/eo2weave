/**
 * Property sanitisation — the runtime enforcement of the privacy boundary
 * described in `events.ts`.
 *
 * Every payload passes through here before it reaches the SDK. The rules are
 * deliberately blunt: anything not explicitly declared for the event is
 * dropped, and anything that is not a primitive is dropped. There is no
 * "pass through unknown fields" path, because that is exactly how a file path
 * ends up in an analytics warehouse.
 */

import {
  ANALYTICS_EVENTS,
  ANALYTICS_PROPERTY_ALLOW_LIST,
  ANALYTICS_STRING_PROPERTY_MAX_LENGTH,
  type AnalyticsEventName,
} from './events'

export type AnalyticsProps = Record<string, unknown>

/** Union of every allowed property name — used by the SDK-level safety net. */
const ALL_ALLOWED_PROPERTIES: ReadonlySet<string> = new Set(
  Object.values(ANALYTICS_PROPERTY_ALLOW_LIST).flat(),
)

export function isAnalyticsEventName(name: string): name is AnalyticsEventName {
  return (ANALYTICS_EVENTS as ReadonlyArray<string>).includes(name)
}

/**
 * Coerce one property value to something the SDK accepts.
 *
 * The SDK rejects nested objects outright, so `object`/`function`/`symbol`/
 * `undefined` become `undefined` (dropped). Strings are clamped — tool and
 * skill ids come from catalogs we do not fully control.
 */
function coerceValue(value: unknown): string | number | boolean | undefined {
  if (typeof value === 'string') {
    return value.length > ANALYTICS_STRING_PROPERTY_MAX_LENGTH
      ? value.slice(0, ANALYTICS_STRING_PROPERTY_MAX_LENGTH)
      : value
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined
  }
  if (typeof value === 'boolean') {
    return value
  }
  return undefined
}

/**
 * Build the reportable payload for `event`.
 *
 * Returns `null` when the event name is not in the dictionary — an unknown
 * event is a programming error, and reporting it would pollute the schema.
 */
export function sanitizeProps(event: string, props?: AnalyticsProps): AnalyticsProps | null {
  if (!isAnalyticsEventName(event)) return null
  const allowed = ANALYTICS_PROPERTY_ALLOW_LIST[event]
  const out: AnalyticsProps = {}
  if (!props) return out

  for (const key of allowed) {
    const coerced = coerceValue(props[key])
    if (coerced !== undefined) out[key] = coerced
  }
  return out
}

/**
 * SDK-level safety net, installed as the `filterEvent` hook.
 *
 * `track()` already sanitises, but the hook catches anything that reaches the
 * SDK through another path (a direct `window.collectEvent` call in future
 * code, an SDK plugin, a stale bundle). It only touches events this module
 * owns: predefined events (`predefine_pageview`) and SDK-internal events keep
 * their system properties, otherwise auto-PV would lose `url`/`title`.
 *
 * The SDK passes an array of batches shaped `{ events: [{ event, params }],
 * user, header }`; each batch's `events` array is filtered in place.
 */
export function filterAnalyticsBatches(batches: unknown): unknown {
  if (!Array.isArray(batches)) return batches
  for (const batch of batches) {
    if (!batch || typeof batch !== 'object') continue
    const events = (batch as { events?: unknown }).events
    if (!Array.isArray(events)) continue
    for (const entry of events) {
      if (!entry || typeof entry !== 'object') continue
      const record = entry as { event?: unknown; params?: unknown }
      if (typeof record.event !== 'string' || !isAnalyticsEventName(record.event)) continue
      const params = record.params
      if (!params || typeof params !== 'object') continue
      const kept: AnalyticsProps = {}
      for (const [key, value] of Object.entries(params as AnalyticsProps)) {
        if (!ALL_ALLOWED_PROPERTIES.has(key)) continue
        const coerced = coerceValue(value)
        if (coerced !== undefined) kept[key] = coerced
      }
      record.params = kept
    }
  }
  return batches
}
