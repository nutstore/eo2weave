/**
 * Analytics bootstrap — initialises the DataFinder SDK once per page load.
 *
 * Mounted from the ROOT layout so every route gets it, including the marketing
 * pages (`/`, `/download`, `/webmcp`, `/experience`). Those pages report their
 * own landing events, so they need `init` + `start` just as much as the app
 * shell does.
 *
 * This component deliberately does NOT report `app_open`: that event means
 * "the workspace shell became interactive", which is false on a marketing
 * page. `AppOpenTracker` owns it and is mounted from the (app) layout.
 *
 * When analytics is disabled (no app_id / international build) this renders
 * nothing and `initAnalytics()` returns immediately — no script, no request.
 */

'use client'

import { useEffect } from 'react'
import { initAnalytics } from '@/lib/analytics'
import { getAnalyticsConfig } from '@/lib/analytics/config'

export function AnalyticsBootstrap(): null {
  useEffect(() => {
    if (!getAnalyticsConfig().enabled) return
    initAnalytics()
  }, [])

  return null
}
