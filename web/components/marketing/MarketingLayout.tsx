'use client'

import { useEffect, type ReactNode } from 'react'
import { SiteFooter, type FooterCopy } from './chrome/SiteFooter'
import { SiteHeader, type HeaderCopy, type MarketingPageKey } from './chrome/SiteHeader'
import { chromeCopy } from './chrome/copy'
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
 * whether the visit came from the store listing or the manual-install
 * instructions. Anything other than the two documented values is dropped
 * rather than reported as-is, because the event has no meaning without it.
 */
function reportPageView(page: MarketingPageKey): void {
  switch (page) {
    case 'home':
      track('weblp_eo2weave')
      return
    case 'download':
      track('weblp_eo2weave_download')
      return
    case 'webmcp':
      track('weblp_eo2weave_webmcp')
      return
    case 'experience': {
      const from = new URLSearchParams(window.location.search).get('from')
      if (from === 'store' || from === 'manual') {
        track('weblp_eo2weave_experience', { from })
      }
      return
    }
  }
}

function isMobileUserAgent(ua: string): boolean {
  return /Android|iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)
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
  useEffect(() => {
    reportPageView(page)
  }, [page])

  const copy = chromeCopy[region]

  return (
    <div className={`marketing-page-${page}`}>
      {/* Icon font for the .hgi-stroke glyphs in the ported markup. The static
          pages loaded it in <head>; React pages need it here. */}
      <link rel="stylesheet" href="https://use.hugeicons.com/font/icons.css" crossOrigin="anonymous" />
      <SiteHeader page={page} region={region} copy={headerCopy ?? copy.header} />
      {children}
      <SiteFooter copy={footerCopy ?? copy.footer} />
    </div>
  )
}
