import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarketingPageKey } from '../chrome/SiteHeader'
import { chromeCopy } from '../chrome/copy'

/**
 * Landing-page analytics wiring.
 *
 * These assertions pin the event NAMES and enum values to the product tracking
 * plan. A rename here is a silent data break in DataFinder — the history of
 * the old name cannot be joined to the new one — so the tests spell the names
 * out rather than importing constants from the implementation.
 */

const mocks = vi.hoisted(() => ({
  track: vi.fn(),
  status: 'not_detected' as 'not_detected' | 'connected' | 'checking',
}))

vi.mock('@/lib/analytics', () => ({ track: mocks.track }))
vi.mock('../chrome/useExtensionStatus', () => ({ useExtensionStatus: () => mocks.status }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

const { MarketingLayout } = await import('../MarketingLayout')
const { ExtensionMenu } = await import('../chrome/ExtensionMenu')

const CHROME_UA = 'Mozilla/5.0 (Macintosh) Chrome/130.0.0.0 Safari/537.36'
const EDGE_UA = 'Mozilla/5.0 (Macintosh) Edg/130.0.0.0 Chrome/130.0.0.0 Safari/537.36'

function setUrl(path: string): void {
  window.history.replaceState({}, '', path)
}

function renderLayout(page: MarketingPageKey): void {
  render(
    <MarketingLayout page={page} region="cn">
      <div />
    </MarketingLayout>,
  )
}

/**
 * The event names the plan assigns to each landing route.
 *
 * `home` is deliberately absent: it carries `extension_status`, so it has its
 * own cases below rather than a bare-name assertion here.
 */
const PAGE_VIEW: Partial<Record<MarketingPageKey, string>> = {
  download: 'weblp_eo2weave_download',
  webmcp: 'weblp_eo2weave_webmcp',
}

beforeEach(() => {
  mocks.track.mockReset()
  mocks.status = 'not_detected'
  setUrl('/')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('landing page views', () => {
  it.each(Object.entries(PAGE_VIEW))('reports %s as %s', (page, event) => {
    renderLayout(page as MarketingPageKey)
    expect(mocks.track).toHaveBeenCalledWith(event)
  })

  it('reports the home page view as installed when the bridge is live', () => {
    mocks.status = 'connected'
    renderLayout('home')

    expect(mocks.track).toHaveBeenCalledWith('weblp_eo2weave', {
      extension_status: 'installed',
    })
  })

  it('reports the home page view as not_installed when no bridge is present', () => {
    mocks.status = 'not_detected'
    renderLayout('home')

    expect(mocks.track).toHaveBeenCalledWith('weblp_eo2weave', {
      extension_status: 'not_installed',
    })
  })

  it('holds the home page view until detection leaves checking', () => {
    // `checking` is the module-level initial state. Reporting on it would label
    // every visitor not_installed, so the effect must wait one render.
    mocks.status = 'checking'
    renderLayout('home')

    expect(mocks.track).not.toHaveBeenCalled()
  })

  it('does not double-count the home page view when detection settles later', () => {
    mocks.status = 'not_detected'
    const { rerender } = render(
      <MarketingLayout page="home" region="cn">
        <div />
      </MarketingLayout>,
    )
    expect(mocks.track).toHaveBeenCalledTimes(1)

    // A late `connected` must not produce a second page view: the funnel
    // denominator would inflate by one per returning visitor.
    mocks.status = 'connected'
    rerender(
      <MarketingLayout page="home" region="cn">
        <div />
      </MarketingLayout>,
    )
    expect(mocks.track).toHaveBeenCalledTimes(1)
  })

  it('reports the guided tour with from=store', () => {
    setUrl('/experience?from=store')
    renderLayout('experience')
    expect(mocks.track).toHaveBeenCalledWith('weblp_eo2weave_experience', { from: 'store' })
  })

  it('reports the guided tour with from=manual', () => {
    setUrl('/experience?from=manual')
    renderLayout('experience')
    expect(mocks.track).toHaveBeenCalledWith('weblp_eo2weave_experience', { from: 'manual' })
  })

  it('reports the guided tour with from=webmcp', () => {
    // The 在线演示 link on the WebMCP page is the third (and only other) way in.
    // It used to land on a bare /experience and report nothing.
    setUrl('/experience?from=webmcp')
    renderLayout('experience')
    expect(mocks.track).toHaveBeenCalledWith('weblp_eo2weave_experience', { from: 'webmcp' })
  })

  it('drops the guided tour view when from is missing or unrecognised', () => {
    setUrl('/experience')
    renderLayout('experience')
    cleanup()

    setUrl('/experience?from=newsletter')
    renderLayout('experience')

    // The event is meaningless without a documented `from`, and reporting the
    // raw value would put arbitrary query strings into the warehouse.
    expect(mocks.track).not.toHaveBeenCalled()
  })
})

describe('install / use buttons', () => {
  const cn = chromeCopy.cn.header

  it('reports the Chrome Web Store choice with the page it happened on', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(CHROME_UA)
    render(<ExtensionMenu variant="install" copy={cn} analyticsPage="download" />)

    fireEvent.click(screen.getByText(cn.installChrome))
    fireEvent.click(screen.getByText('Chrome 应用商店'))

    expect(mocks.track).toHaveBeenCalledWith('weblp_eo2weave_install_btn', {
      button_type: 'chrome_store',
      page: 'download',
    })
  })

  it('reports the offline archive choice', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(CHROME_UA)
    render(<ExtensionMenu variant="hero" copy={cn} analyticsPage="home" />)

    fireEvent.click(screen.getByText(cn.installChrome))
    fireEvent.click(screen.getByText(cn.offline))

    expect(mocks.track).toHaveBeenCalledWith('weblp_eo2weave_install_btn', {
      button_type: 'chrome_offline',
      page: 'home',
    })
  })

  it('reports the Edge store entry, which has no menu in front of it', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(EDGE_UA)
    render(<ExtensionMenu variant="hero" copy={cn} analyticsPage="home" />)

    fireEvent.click(screen.getByText(cn.installEdge))

    expect(mocks.track).toHaveBeenCalledWith('weblp_eo2weave_install_btn', {
      button_type: 'edge_install',
      page: 'home',
    })
  })

  it('reports use_now once the extension is detected', () => {
    mocks.status = 'connected'
    render(<ExtensionMenu variant="hero" copy={cn} />)

    fireEvent.click(screen.getByText(cn.useNow))

    expect(mocks.track).toHaveBeenCalledWith('weblp_eo2weave_use_btn', {
      button_type: 'use_now',
    })
  })

  it('does not report an install choice on routes the plan does not cover', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(CHROME_UA)
    // The header renders on every marketing route; only home/download pass
    // `analyticsPage`, so the rest stay silent.
    render(<ExtensionMenu variant="header" copy={cn} />)

    fireEvent.click(screen.getByText(cn.installChrome))
    fireEvent.click(screen.getByText('Chrome 应用商店'))

    // `page` is a documented enum of home|download; anything else would be an
    // invalid value in the warehouse.
    expect(mocks.track).not.toHaveBeenCalled()
  })
})
