/**
 * Reports `eo2weave_floating_btn` — the floating "怡氧®AI" button was clicked on
 * a third-party page and the side panel opened.
 *
 * Why this lives in the web app rather than the extension:
 *
 * The click happens in `side-panel-button.content.ts` (ISOLATED world, on the
 * third-party page). That context has no access to the analytics module, and
 * giving it one would fork the event dictionary, the property sanitiser and
 * the region gate into a second runtime — three things that must stay in one
 * place for the privacy contract to mean anything. So the extension only
 * RECORDS the click and this component pulls it on boot.
 *
 * Pull, not push, because the click is what OPENS the panel: at click time
 * there is no panel document to push to. The read also consumes the record,
 * which makes the hand-off exactly-once without any dedupe bookkeeping.
 *
 * A click that CLOSES an already-open panel is not recorded by the extension
 * and therefore never reaches here — the panel is torn down before it could
 * report, and counting a close as a launch would make the metric mean
 * "clicks" while its dimension reads like "sessions".
 */

'use client'

import { useEffect, useRef } from 'react'
import { takeSidePanelFloatingButtonClick } from '@/agent/workspace-assistant-context'
import { toReportableDomain, track } from '@/lib/analytics'
import { getAnalyticsConfig } from '@/lib/analytics/config'

export function SidePanelFloatingButtonTracker(): null {
  const reported = useRef(false)

  useEffect(() => {
    if (reported.current) return
    reported.current = true

    // Skip the bridge round-trip entirely when reporting is off. The pull
    // consumes the extension's record, so doing it while disabled would throw
    // the click away and lose it for the whole session.
    if (!getAnalyticsConfig().enabled) return

    let cancelled = false
    void (async () => {
      const click = await takeSidePanelFloatingButtonClick()
      if (cancelled || !click) return
      // The click is real even when its origin cannot be normalised, so the
      // event is still reported — just without the dimension.
      track('eo2weave_floating_btn', {
        website_domain: toReportableDomain(click.hostname) ?? undefined,
      })
    })()

    return () => {
      cancelled = true
    }
  }, [])

  return null
}
