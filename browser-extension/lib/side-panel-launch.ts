import { isCwWebappOrigin } from './webapp-origins'

/** Handle opted-in site links in ISOLATED world to retain the click gesture. */
export function registerSidePanelLaunch(): () => void {
  const launch = (event: MouseEvent) => {
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    if (!(event.target instanceof Element)) return
    const link = event.target.closest<HTMLAnchorElement>('a[data-creatorweave-open]')
    if (!link || !isCwWebappOrigin(new URL(link.href).origin)) return

    // Follow the link destination. Only reachable after the launch message was
    // accepted synchronously (see below): either the launch failed, or the
    // reply never arrived (the message channel closed before sendResponse ran
    // — e.g. an older background without the reply). Navigation is suppressed
    // only while the launch is still pending, so a failure always degrades to
    // the link working like a normal anchor instead of a dead click (#487).
    const followLink = () => {
      window.location.href = link.href
    }

    try {
      // Call synchronously: a postMessage or awaited detection loses activation.
      const pending = chrome.runtime.sendMessage({
        type: 'cw_side_panel_open',
        url: window.location.href,
      }) as Promise<{ ok?: boolean } | undefined> | undefined
      if (!pending || typeof pending.then !== 'function') {
        // Non-promise legacy return values cannot report failure; without a
        // reply to wait for, suppressing the navigation would risk a dead
        // click — follow the link instead.
        followLink()
        return
      }
      event.preventDefault()
      pending
        .then((response) => {
          if (response?.ok === true) return // side panel is open: stay on the page
          followLink()
        })
        .catch((error: unknown) => {
          console.warn('[CreatorWeave] Site launch failed; following the link:', error)
          followLink()
        })
    } catch {
      // An invalidated extension context leaves the normal new-tab link intact.
    }
  }
  document.addEventListener('click', launch, true)
  return () => document.removeEventListener('click', launch, true)
}
