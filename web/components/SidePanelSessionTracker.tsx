/**
 * Reports `eo2weave_sidebar_open` — the side panel started a new session, i.e.
 * the user launched 怡氧®AI from a page they were browsing.
 *
 * Note the deliberate vocabulary split: this component and the rest of the
 * codebase say "side panel" (matching `chrome.sidePanel` and the launch URL's
 * `?source=side_panel`), while the event name says "sidebar" because that is
 * what product chose for the analytics contract. See the comment on the event
 * in lib/analytics/events.ts before renaming either side.
 *
 * Why the web app and not the extension:
 *
 * The launch is triggered from three places, all in the extension (floating
 * button, popup CTA, `a[data-creatorweave-open]` site link). Reporting from
 * there would fork the event dictionary, the property sanitiser and the region
 * gate into a second runtime — three things that only mean something if they
 * live in one place. The panel's own web app already knows everything needed
 * (`isSidePanelMode()`, the binding, the upstream hostname), so it reports.
 *
 * ── Why there is no entry-point dimension ──────────────────────────────
 *
 * All three launch paths build a byte-identical URL:
 * `?source=side_panel&binding=<uuid>&origin=<url>`. The floating button and a
 * site link clicked while the panel is closed even share the same
 * `openSidePanelForTab` implementation. So the web app genuinely cannot tell
 * which entry point fired; guessing one would be worse than omitting the
 * dimension. Adding it needs the extension to pass one extra query parameter.
 *
 * The extension now does exactly that (`entry`), so the event carries
 * `entry_type`. An extension older than that change sends no parameter and the
 * property is simply absent.
 *
 * ── Why dedupe on the binding ─────────────────────────────────────────
 *
 * A panel session can boot more than once: the Edge settle protocol re-registers
 * the panel path via setOptions, which reloads the document. That reload must
 * not produce a second "opened" event. The binding id is stable across a settle
 * reload (it is recovered from the extension's session state) but fresh for
 * every real launch (`crypto.randomUUID()`), so it is exactly the right key.
 */

'use client'

import { useEffect, useRef } from 'react'
import {
  getSidePanelBindingId,
  getSidePanelEntry,
  getSidePanelHostname,
  isSidePanelMode,
} from '@/agent/workspace-assistant-context'
import { toReportableDomain, track } from '@/lib/analytics'
import { getAnalyticsConfig } from '@/lib/analytics/config'

const REPORTED_BINDING_KEY = 'cw-analytics-sidepanel-reported'

/**
 * True when this binding has not been reported yet, and records it.
 *
 * Storage can throw (private mode, disabled storage). On failure we report
 * anyway: a duplicate "opened" event is a smaller error than losing every
 * launch from that browser profile.
 */
function consumeBinding(bindingId: string): boolean {
  try {
    if (window.sessionStorage.getItem(REPORTED_BINDING_KEY) === bindingId) return false
    window.sessionStorage.setItem(REPORTED_BINDING_KEY, bindingId)
    return true
  } catch {
    return true
  }
}

export function SidePanelSessionTracker(): null {
  const reported = useRef(false)

  useEffect(() => {
    if (reported.current) return
    reported.current = true

    // Ordinary tab / PWA use is not a side-panel launch.
    if (!isSidePanelMode()) return
    if (!getAnalyticsConfig().enabled) return

    const bindingId = getSidePanelBindingId()
    if (!bindingId) return
    if (!consumeBinding(bindingId)) return

    // The launch is real even when its origin cannot be normalised, so the
    // event is still reported — just without the dimension.
    track('eo2weave_sidebar_open', {
      website_domain: toReportableDomain(getSidePanelHostname()) ?? undefined,
      // Null when the extension that launched the panel predates the `entry`
      // parameter, or sent a value this build does not know.
      entry_type: getSidePanelEntry() ?? undefined,
    })
  }, [])

  return null
}
