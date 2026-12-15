/**
 * Reports `app_open` — the workspace shell became interactive.
 *
 * Mounted from the (app) route-group layout, so it fires only on pages that
 * actually run the app shell and never on marketing/legal/docs pages.
 * `AnalyticsBootstrap` (root layout) owns `init`; `track()` initialises on
 * demand, so mount order between the two does not matter.
 *
 * `is_first_visit` uses a localStorage flag rather than the SDK's own
 * first-visit marker: the SDK's marker is per-app_id and would reset if the
 * app_id ever changed, silently re-labelling every existing user as new.
 */

'use client'

import { useEffect, useRef } from 'react'
import { detectSurface, track } from '@/lib/analytics'
import { getAnalyticsConfig } from '@/lib/analytics/config'

const FIRST_VISIT_KEY = 'cw-analytics-first-visit-seen'

/**
 * Read-and-set the first-visit flag.
 *
 * Returns true exactly once per browser profile. Storage can throw (Safari
 * private mode, disabled storage), in which case we report `false` — a false
 * negative is harmless, a false positive would corrupt the new-user cohort.
 */
function consumeFirstVisitFlag(): boolean {
  try {
    if (window.localStorage.getItem(FIRST_VISIT_KEY)) return false
    window.localStorage.setItem(FIRST_VISIT_KEY, '1')
    return true
  } catch {
    return false
  }
}

/** Whether the extension bridge is present. Read lazily to avoid a cycle. */
function extensionPresent(): boolean {
  try {
    return Boolean((window as { __agentWeb?: unknown }).__agentWeb)
  } catch {
    return false
  }
}

export function AppOpenTracker(): null {
  const reported = useRef(false)

  useEffect(() => {
    if (reported.current) return
    reported.current = true

    if (!getAnalyticsConfig().enabled) return

    track('app_open', {
      surface: detectSurface(),
      has_extension: extensionPresent(),
      is_first_visit: consumeFirstVisitFlag(),
    })
  }, [])

  return null
}
