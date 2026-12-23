'use client'

import { useEffect, useRef, type ReactNode } from 'react'
import { SiteFooter, type FooterCopy } from './chrome/SiteFooter'
import { SiteHeader, type HeaderCopy, type MarketingPageKey } from './chrome/SiteHeader'
import { chromeCopy } from './chrome/copy'
import { useExtensionStatus, type ExtensionStatus } from './chrome/useExtensionStatus'
import { track } from '@/lib/analytics'
import './chrome/site-header.css'

export type MarketingRegion = 'cn' | 'global'

/**
 * Report the landing page view for `page`.
 *
 * The plan names each landing page separately (rather than one generic
 * `page_view`), so this is a switch rather than a lookup table — the event
 * names are frozen once data lands and a typo here would silently split a
 * funnel.
 *
 * `experience` additionally carries the `from` query parameter, which records
 * how the visitor got there: the store listing, the manual-install
 * instructions, or the 在线演示 link on the WebMCP page. Anything other than
 * those three documented values is dropped rather than reported as-is, because
 * the event has no meaning without it.
 *
 * `home` is reported from the component instead of here, because it needs the
 * extension status — see the page-view effect below.
 */
function reportPageView(page: MarketingPageKey): void {
  switch (page) {
    case 'download':
      track('weblp_eo2weave_download')
      return
    case 'webmcp':
      track('weblp_eo2weave_webmcp')
      return
    case 'experience': {
      const from = new URLSearchParams(window.location.search).get('from')
      if (from === 'store' || from === 'manual' || from === 'webmcp') {
        track('weblp_eo2weave_experience', { from })
      }
      return
    }
  }
}

function isMobileUserAgent(ua: string): boolean {
  return (
    /Android|iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)
  )
}

/**
 * Shared marketing chrome.
 *
 * Every marketing route renders through this so the header/footer exist once
 * in the tree instead of being re-injected per page, and the mobile-mode class
 * is owned by React rather than a script.
 */
export function MarketingLayout({
  page,
  region,
  children,
  headerCopy,
  footerCopy,
}: {
  page: MarketingPageKey
  region: MarketingRegion
  children: ReactNode
  headerCopy?: HeaderCopy
  footerCopy?: FooterCopy
}) {
  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('marketing-mobile', isMobileUserAgent(navigator.userAgent))
    return () => root.classList.remove('marketing-mobile')
  }, [])

  // One page-view event per mount. The marketing routes are separate App
  // Router pages, so a client-side navigation between them unmounts and
  // remounts this component — each visit is reported exactly once.
  //
  // The home page view carries `extension_status`, so it reads the same
  // `useExtensionStatus` source the header uses to choose between "install" and
  // "open". Two details are load-bearing:
  //
  //   1. Wait for the hook to leave `checking`. That value is the module-level
  //      initial state, so reporting on the first effect run would label every
  //      visitor `not_installed`. It settles on the next render (the hook's own
  //      effect publishes synchronously), so this costs no measurable delay.
  //   2. Do NOT wait for detection to fully settle beyond that. Page views are
  //      the denominator for every landing funnel, and deferring would drop
  //      visitors who bounce inside the detection window. The cost is that a
  //      bridge which had not injected yet reads as `not_installed` — the
  //      property means "bridge present at page-view time".
  //
  // `reportedPage` keeps the effect from firing again when `extensionStatus`
  // changes after the report: without it a late `connected` would double-count
  // the page view.
  const extensionStatus: ExtensionStatus = useExtensionStatus()
  const reportedPage = useRef<MarketingPageKey | null>(null)
  useEffect(() => {
    if (reportedPage.current === page) return
    if (page === 'home' && extensionStatus === 'checking') return
    reportedPage.current = page

    if (page !== 'home') {
      reportPageView(page)
      return
    }
    track('weblp_eo2weave', {
      extension_status: extensionStatus === 'connected' ? 'installed' : 'not_installed',
    })
  }, [page, extensionStatus])

  const copy = chromeCopy[region]

  return (
    <div className={`marketing-page-${page}`}>
      {/* Icon font for the .hgi-stroke glyphs in the ported markup. The static
          pages loaded it in <head>; React pages need it here. */}
      <link
        rel="stylesheet"
        href="https://use.hugeicons.com/font/icons.css"
        crossOrigin="anonymous"
      />
      <SiteHeader page={page} region={region} copy={headerCopy ?? copy.header} />
      {children}
      <SiteFooter copy={footerCopy ?? copy.footer} />
    </div>
  )
}
