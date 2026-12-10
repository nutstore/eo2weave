import { isCwWebappOrigin } from './webapp-origins'

/** Handle opted-in site links in ISOLATED world to retain the click gesture. */
export function registerSidePanelLaunch(): () => void {
  const launch = (event: MouseEvent) => {
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    if (!(event.target instanceof Element)) return
    const link = event.target.closest<HTMLAnchorElement>('a[data-creatorweave-open]')
    if (!link || !isCwWebappOrigin(new URL(link.href).origin)) return

    try {
      // Call synchronously: a postMessage or awaited detection loses activation.
      const pending = chrome.runtime.sendMessage({
        type: 'cw_side_panel_open',
        url: window.location.href,
      })
      event.preventDefault()
      pending.catch((error: unknown) => {
        console.warn('[CreatorWeave] Site launch failed; use the web app link:', error)
      })
    } catch {
      // An invalidated extension context leaves the normal new-tab link intact.
    }
  }
  document.addEventListener('click', launch, true)
  return () => document.removeEventListener('click', launch, true)
}
